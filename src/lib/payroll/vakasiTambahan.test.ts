import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildVakasiPekaryaProjectionInputs,
  isPayableVakasiTambahan,
  vakasiApprovedEarningsForEmployee,
  vakasiEventNamesForEmployee,
  vakasiOwnedEarningPredicate,
  VAKASI_FALLBACK_EARNING_LABEL,
  type VakasiTambahanEventLike,
} from './vakasiTambahan';
import { mergeOwnedFields } from './slipPropagation';

test('Vakasi propagation replaces duplicate stored Lembur rows with one approved total', () => {
  const events = [{
    eventName: 'Lembur', status: 'approved', eventWorkers: { emp1: { payGiven: 40_000 } },
  }];
  const owned = vakasiOwnedEarningPredicate(vakasiEventNamesForEmployee(events, 'emp1'));
  const fresh = vakasiApprovedEarningsForEmployee(events, 'emp1');
  const manual = { label: 'Koreksi manual', amount: 15_000 };

  for (const firstAmount of [0, 40_000]) {
    const stored = [{ label: 'Lembur', amount: firstAmount }, manual, { label: ' lembur ', amount: 40_000 }];
    const { merged, changes } = mergeOwnedFields(stored, fresh, owned, 'earnings');
    assert.deepEqual(merged, [{ label: 'Lembur', amount: 40_000 }, manual]);
    assert.ok(changes.some(change => change.oldValue === 40_000 && change.newValue === null));
    assert.deepEqual(mergeOwnedFields(merged, fresh, owned, 'earnings').changes, []);
  }
});

test('isPayableVakasiTambahan accepts approved and status-less records, rejects sandbox and other statuses', () => {
  assert.equal(isPayableVakasiTambahan({ status: 'approved' }), true);
  assert.equal(isPayableVakasiTambahan({}), true);
  assert.equal(isPayableVakasiTambahan({ status: 'pending_review' }), false);
  assert.equal(isPayableVakasiTambahan({ status: 'declined' }), false);
  assert.equal(
    isPayableVakasiTambahan({ status: 'approved', sourceKind: 'proposal_lpj_report' }),
    false,
  );
});

test('an approved event becomes exactly one earnings row for a worker it lists', () => {
  const events: VakasiTambahanEventLike[] = [
    {
      eventName: 'Peringatan Hari Santri',
      status: 'approved',
      eventWorkers: { emp1: { payGiven: 300_000 }, emp2: { payGiven: 250_000 } },
    },
  ];

  assert.deepEqual(vakasiApprovedEarningsForEmployee(events, 'emp1'), [
    { label: 'Peringatan Hari Santri', amount: 300_000 },
  ]);
  assert.deepEqual(vakasiApprovedEarningsForEmployee(events, 'emp3'), []);
});

test('two approved events sharing a name are summed into one row, not two', () => {
  // mergeOwnedFields keys its fresh rows by normalized label — two separate
  // {label, amount} entries with the same label would silently collapse to
  // whichever this Map saw last, dropping the other event's pay entirely.
  const events: VakasiTambahanEventLike[] = [
    { eventName: 'Piket Ramadhan', status: 'approved', eventWorkers: { emp1: { payGiven: 100_000 } } },
    { eventName: 'Piket Ramadhan', status: 'approved', eventWorkers: { emp1: { payGiven: 50_000 } } },
  ];

  assert.deepEqual(vakasiApprovedEarningsForEmployee(events, 'emp1'), [
    { label: 'Piket Ramadhan', amount: 150_000 },
  ]);
});

test('report names differing only by case keep both payments on the slip', () => {
  const events: VakasiTambahanEventLike[] = [
    { eventName: 'Kegiatan — Honor tim', sourceKind: 'proposal_lpj_payroll', status: 'approved', eventWorkers: { emp1: { payGiven: 100_000 } } },
    { eventName: 'Kegiatan — HONOR TIM', sourceKind: 'proposal_lpj_payroll', status: 'approved', eventWorkers: { emp1: { payGiven: 50_000 } } },
  ];
  assert.deepEqual(vakasiApprovedEarningsForEmployee(events, 'emp1'), [{ label: 'Kegiatan — Honor tim', amount: 150_000 }]);
});

test('a pending, declined, or sandbox event contributes no earnings row', () => {
  const events: VakasiTambahanEventLike[] = [
    { eventName: 'Menunggu', status: 'pending_review', eventWorkers: { emp1: { payGiven: 100_000 } } },
    { eventName: 'Ditolak', status: 'declined', eventWorkers: { emp1: { payGiven: 100_000 } } },
    {
      eventName: 'LPJ Sandbox',
      status: 'approved',
      sourceKind: 'proposal_lpj_report',
      eventWorkers: { emp1: { payGiven: 100_000 } },
    },
  ];

  assert.deepEqual(vakasiApprovedEarningsForEmployee(events, 'emp1'), []);
});

test('event names cover every status a worker was ever listed under, not just approved', () => {
  // This is what lets a merge remove a stale row: the predicate must still
  // recognize the label as Vakasi-owned after the event stops being approved.
  const events: VakasiTambahanEventLike[] = [
    { eventName: 'Kegiatan A', status: 'declined', eventWorkers: { emp1: { payGiven: 100_000 } } },
    { eventName: 'Kegiatan B', status: 'pending_review', eventWorkers: { emp1: { payGiven: 50_000 } } },
  ];

  const names = vakasiEventNamesForEmployee(events, 'emp1');
  assert.equal(names.has('kegiatan a'), true);
  assert.equal(names.has('kegiatan b'), true);
});

test('event names exclude a worker not listed on that event, and exclude sandbox events entirely', () => {
  const events: VakasiTambahanEventLike[] = [
    { eventName: 'Kegiatan A', status: 'approved', eventWorkers: { emp2: { payGiven: 100_000 } } },
    {
      eventName: 'LPJ Sandbox',
      status: 'approved',
      sourceKind: 'proposal_lpj_report',
      eventWorkers: { emp1: { payGiven: 100_000 } },
    },
  ];

  assert.deepEqual(Array.from(vakasiEventNamesForEmployee(events, 'emp1')), []);
});

test('owned-label history removes stale Loyalis rows after a rename or recipient removal', () => {
  const events: VakasiTambahanEventLike[] = [
    {
      eventName: 'Nama Kegiatan Baru',
      status: 'approved',
      eventWorkers: {},
      ownedEarningLabelsByEmployee: {
        emp1: ['Nama Kegiatan Lama', 'Nama Kegiatan Baru'],
      },
    },
  ];

  assert.deepEqual(
    [...vakasiEventNamesForEmployee(events, 'emp1')].sort(),
    ['nama kegiatan baru', 'nama kegiatan lama'],
  );
  assert.deepEqual(vakasiApprovedEarningsForEmployee(events, 'emp1'), []);
});

test('the ownership predicate recognizes past event names case/whitespace-insensitively, plus the fallback label', () => {
  const predicate = vakasiOwnedEarningPredicate(new Set(['peringatan hari santri']));

  assert.equal(predicate(' Peringatan Hari Santri '), true);
  assert.equal(predicate(VAKASI_FALLBACK_EARNING_LABEL), true);
  assert.equal(predicate('Gaji Pokok'), false);
  assert.equal(predicate('Unrelated Event'), false);
});

test('a worker dropped from an event, or an event moved off approved, disappears via the predicate + fresh-list combination', () => {
  // Simulates the merge a propagation route performs: a stored row for an
  // event that is no longer approved (or no longer lists this worker) is
  // recognized as owned (so it is eligible to be removed) but does not
  // appear in the fresh approved list (so it actually gets removed).
  const allEvents: VakasiTambahanEventLike[] = [
    { eventName: 'Kegiatan Lama', status: 'declined', eventWorkers: { emp1: { payGiven: 100_000 } } },
  ];

  const eventNames = vakasiEventNamesForEmployee(allEvents, 'emp1');
  const predicate = vakasiOwnedEarningPredicate(eventNames);
  const fresh = vakasiApprovedEarningsForEmployee(allEvents, 'emp1');

  assert.equal(predicate('Kegiatan Lama'), true);
  assert.deepEqual(fresh, []);
});

test('typed Pekarya recipients never become itemized Vakasi earnings while legacy rows remain Loyalis', () => {
  const events: VakasiTambahanEventLike[] = [
    {
      eventName: 'Acara Campuran',
      status: 'approved',
      eventWorkers: {
        loyalisLegacy: { payGiven: 75_000 },
        pekarya: {
          payGiven: 90_000,
          employeeCollection: 'Employees_BlueCollar',
          jobCategory: 'TEKNISI',
        },
      },
    },
  ];

  assert.deepEqual(vakasiApprovedEarningsForEmployee(events, 'loyalisLegacy'), [
    { label: 'Acara Campuran', amount: 75_000 },
  ]);
  assert.deepEqual(vakasiApprovedEarningsForEmployee(events, 'pekarya'), []);
  assert.deepEqual(Array.from(vakasiEventNamesForEmployee(events, 'pekarya')), []);
});

test('mixed Vakasi recipients create one deterministic Pekarya projection per category', () => {
  const projections = buildVakasiPekaryaProjectionInputs({
    sourceVakasiEventId: 'VAKASI_202608_A',
    eventName: 'Wisuda',
    period: '2026-08',
    workers: [
      {
        employeeId: 'LOY-1',
        employeeName: 'Loyalis Satu',
        employeeCollection: 'Employees_Loyalis',
        payGiven: 100_000,
      },
      {
        employeeId: 'BC-2',
        employeeName: 'Teknisi Dua',
        employeeCollection: 'Employees_BlueCollar',
        jobCategory: 'TEKNISI',
        payGiven: 80_000,
      },
      {
        employeeId: 'BC-1',
        employeeName: 'Teknisi Satu',
        employeeCollection: 'Employees_BlueCollar',
        jobCategory: 'TEKNISI',
        payGiven: 70_000,
      },
      {
        employeeId: 'BC-3',
        employeeName: 'Sopir Satu',
        employeeCollection: 'Employees_BlueCollar',
        jobCategory: 'SOPIR',
        payGiven: 60_000,
      },
    ],
  });

  assert.equal(projections.length, 2);
  assert.deepEqual(
    projections.map((projection) => projection.jobCategory),
    ['SOPIR', 'TEKNISI'],
  );
  const teknisi = projections[1];
  assert.equal(teknisi.variablePay, true);
  assert.equal(teknisi.eventFee, 0);
  assert.equal(teknisi.totalPayout, 150_000);
  assert.deepEqual(Object.keys(teknisi.eventWorkers), ['BC-1', 'BC-2']);
  assert.match(teknisi.id, /^VAKASI_PEKARYA__/);
});
