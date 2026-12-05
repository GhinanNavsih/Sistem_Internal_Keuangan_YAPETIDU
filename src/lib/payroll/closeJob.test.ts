import assert from 'node:assert/strict';
import test from 'node:test';
import {
  closeJobPercent,
  closeJobStepNumber,
  runCloseJob,
  type CloseJobProgress,
  type CloseServerResult,
} from './closeJob';

class FakeApiError extends Error {
  constructor(message: string, readonly status: number, readonly details?: unknown) {
    super(message);
  }
}

function baseInput(overrides: Partial<Parameters<typeof runCloseJob<string>>[0]> = {}) {
  const calls: string[] = [];
  const seen: CloseJobProgress[] = [];
  const input: Parameters<typeof runCloseJob<string>>[0] = {
    period: '2026-11',
    targetIds: ['a', 'b'],
    readPeriodClosed: async () => {
      calls.push('readPeriodClosed');
      return false;
    },
    loadSavedSlips: async () => {
      calls.push('loadSavedSlips');
      return { a: 'draft', b: 'draft' };
    },
    prepareMissingDrafts: async () => {
      calls.push('prepareMissingDrafts');
      return { failures: [], warnings: [] };
    },
    closePeriod: async (onProgress) => {
      calls.push('closePeriod');
      onProgress({ completed: 0, total: 6, label: 'Memeriksa iuran dan pinjaman Koperasi' });
      return {};
    },
    onProgress: (progress) => seen.push(progress),
    ...overrides,
  };
  return { input, calls, seen };
}

test('a complete roster closes without preparing drafts', async () => {
  const { input, calls, seen } = baseInput();
  const outcome = await runCloseJob(input);
  assert.equal(outcome.status, 'success');
  assert.equal(outcome.periodClosed, true);
  assert.ok(!calls.includes('prepareMissingDrafts'));
  assert.deepEqual(
    seen.map((progress) => progress.phase),
    ['checking', 'closing', 'closing'],
  );
});

test('an already closed period is reported without sending a close', async () => {
  const { input, calls } = baseInput({ readPeriodClosed: async () => true });
  const outcome = await runCloseJob(input);
  assert.equal(outcome.status, 'warning');
  assert.equal(outcome.periodClosed, true);
  assert.ok(!calls.includes('closePeriod'));
});

test('missing drafts are prepared first and their progress is reported', async () => {
  const draftTotals: number[] = [];
  const { input, calls } = baseInput({
    loadSavedSlips: async () => ({ a: 'draft' }),
    prepareMissingDrafts: async (saved, onProgress) => {
      assert.deepEqual(saved, { a: 'draft' });
      onProgress({ completed: 1, total: 1 });
      return { failures: [], warnings: [{ employeeId: 'b', name: 'Budi', message: 'Gaji Pokok 0' }] };
    },
    onProgress: (progress) => {
      if (progress.draftProgress) draftTotals.push(progress.draftProgress.total);
    },
  });
  const outcome = await runCloseJob(input);
  assert.equal(outcome.status, 'warning', 'draft warnings are carried into the result');
  assert.equal(outcome.warnings.length, 1);
  assert.equal(outcome.periodClosed, true);
  assert.deepEqual(draftTotals, [1, 1], 'starts at 0 of 1 missing draft');
  assert.ok(calls.includes('closePeriod'));
});

test('a draft that failed but exists on a reread does not block the close', async () => {
  let reads = 0;
  const { input, calls } = baseInput({
    loadSavedSlips: async (): Promise<Record<string, string>> =>
      reads++ === 0 ? { a: 'draft' } : { a: 'draft', b: 'draft' },
    prepareMissingDrafts: async () => ({
      failures: [{ employeeId: 'b', name: 'Budi', message: 'timeout' }],
      warnings: [],
    }),
  });
  const outcome = await runCloseJob(input);
  assert.equal(outcome.status, 'success');
  assert.ok(calls.includes('closePeriod'));
});

test('a draft that could not be saved stops the run before the close', async () => {
  const { input, calls } = baseInput({
    loadSavedSlips: async () => ({ a: 'draft' }),
    prepareMissingDrafts: async () => ({
      failures: [{ employeeId: 'b', name: 'Budi', message: 'Pratinjau belum tersedia' }],
      warnings: [],
    }),
  });
  const outcome = await runCloseJob(input);
  assert.equal(outcome.status, 'error');
  assert.equal(outcome.periodClosed, false);
  assert.deepEqual(outcome.failures.map((failure) => failure.name), ['Budi']);
  assert.ok(!calls.includes('closePeriod'));
});

test('a server refusal is final and lists the employees it names', async () => {
  let reads = 0;
  const { input } = baseInput({
    readPeriodClosed: async () => {
      reads += 1;
      return false;
    },
    closePeriod: async () => {
      throw new FakeApiError('Validasi rencana Koperasi gagal.', 409, [
        { employeeId: 'a', name: 'Ani', message: 'Rencana berubah.' },
      ]);
    },
  });
  const outcome = await runCloseJob(input);
  assert.equal(outcome.status, 'error');
  assert.equal(outcome.message, 'Validasi rencana Koperasi gagal.');
  assert.deepEqual(outcome.failures, [{ employeeId: 'a', name: 'Ani', message: 'Rencana berubah.' }]);
  assert.equal(reads, 1, 'a 4xx needs no second look at the period');
});

test('a dropped connection after the close was sent rereads the period', async () => {
  let reads = 0;
  const { input } = baseInput({
    readPeriodClosed: async () => reads++ > 0,
    closePeriod: async () => {
      throw new TypeError('Failed to fetch');
    },
  });
  const outcome = await runCloseJob(input);
  assert.equal(outcome.status, 'warning');
  assert.equal(outcome.periodClosed, true);
});

test('an unreadable period after a dropped close is reported as unknown', async () => {
  let reads = 0;
  const { input } = baseInput({
    readPeriodClosed: async () => {
      if (reads++ > 0) throw new Error('offline');
      return false;
    },
    closePeriod: async () => {
      throw new FakeApiError('Koneksi terputus.', 502);
    },
  });
  const outcome = await runCloseJob(input);
  assert.equal(outcome.status, 'error');
  assert.equal(outcome.outcomeUnknown, true);
  assert.equal(outcome.periodClosed, false);
});

test('a 5xx whose period is still open is an ordinary failure', async () => {
  const { input } = baseInput({
    closePeriod: async () => {
      throw new FakeApiError('Validasi Koperasi belum selesai.', 503);
    },
  });
  const outcome = await runCloseJob(input);
  assert.equal(outcome.status, 'error');
  assert.equal(outcome.outcomeUnknown, false);
  assert.equal(outcome.message, 'Validasi Koperasi belum selesai.');
});

test('a failure before the close was sent never rereads the period', async () => {
  let reads = 0;
  const { input } = baseInput({
    readPeriodClosed: async () => {
      reads += 1;
      return false;
    },
    loadSavedSlips: async () => {
      throw new Error('permission-denied');
    },
  });
  const outcome = await runCloseJob(input);
  assert.equal(outcome.status, 'error');
  assert.equal(outcome.message, 'permission-denied');
  assert.equal(reads, 1);
});

for (const [result, expected] of [
  [{ idempotent: true }, 'sudah ditutup sebelumnya'],
  [{ rosterSealRepaired: true }, 'segel roster payroll diperbaiki'],
  [{ warnings: ['Catatan server.'] }, 'Catatan server.'],
] as Array<[CloseServerResult, string]>) {
  test(`server note ${JSON.stringify(result)} turns the result into a warning`, async () => {
    const { input } = baseInput({ closePeriod: async () => result });
    const outcome = await runCloseJob(input);
    assert.equal(outcome.status, 'warning');
    assert.ok(outcome.message.includes(expected));
  });
}

test('percent follows the phase and never reaches 100 mid-run', () => {
  const closing = (stepCompleted?: number, stepTotal?: number, completed = 0): CloseJobProgress => ({
    phase: 'closing',
    message: '',
    draftProgress: null,
    serverProgress: { completed, total: 6, label: 'x', stepCompleted, stepTotal },
  });
  assert.equal(closeJobPercent({ phase: 'checking', message: '', draftProgress: null, serverProgress: null }), 0);
  assert.equal(
    closeJobPercent({ phase: 'preparing', message: '', draftProgress: { completed: 1, total: 4 }, serverProgress: null }),
    25,
  );
  assert.equal(closeJobPercent(closing()), 0);
  assert.equal(closeJobPercent(closing(150, 300)), 8, 'half of step 1 of 6 moves the bar');
  assert.equal(closeJobPercent(closing(0, 0, 3)), 50);
  assert.equal(closeJobPercent(closing(299, 300, 5)), 99);
  assert.equal(closeJobPercent(closing(0, 0, 6)), 99);
});

test('step number stays within 1..total', () => {
  assert.equal(closeJobStepNumber({ completed: 0, total: 6, label: '' }), 1);
  assert.equal(closeJobStepNumber({ completed: 5, total: 6, label: '' }), 6);
  assert.equal(closeJobStepNumber({ completed: 6, total: 6, label: '' }), 6);
});
