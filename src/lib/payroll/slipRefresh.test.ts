import assert from 'node:assert/strict';
import test from 'node:test';
import { applySlipRefresh, diffSlipRefresh, refreshFieldKey } from './slipRefresh';
import { splitSocialAllowanceEarnings } from './bpjsEarnings';

test('an overtime base row and identically named events produce one correct, repeatable change', () => {
  const current = { earnings: [{ label: 'Lembur', amount: 0 }, { label: 'Lembur', amount: 10000 }], deductions: [] };
  const fresh = { earnings: [{ label: 'Lembur', amount: 0 }, { label: 'Lembur', amount: 25000 }, { label: 'Lembur', amount: 15000 }], deductions: [] };
  const diffs = diffSlipRefresh(current, fresh);
  assert.deepEqual(diffs, [{ type: 'earnings', label: 'Lembur', oldValue: 10000, newValue: 40000 }]);
  const updated = applySlipRefresh(current, diffs);
  assert.deepEqual(updated.earnings, [{ label: 'Lembur', amount: 40000 }]);
  assert.deepEqual(diffSlipRefresh(updated, fresh), []);
});

test('unchecked fields and manually entered rows remain intact; selected deletions remove all occurrences', () => {
  const current = { earnings: [{ label: 'Gaji Pokok', amount: 100 }, { label: 'Manual', amount: 20 }], deductions: [{ label: 'Potongan', amount: 5 }, { label: 'potongan ', amount: 3 }] };
  const fresh = { earnings: [{ label: 'Gaji Pokok', amount: 150 }], deductions: [] };
  const diffs = diffSlipRefresh(current, fresh);
  const selected = new Set(diffs.filter(d => d.label !== 'Manual').map(refreshFieldKey));
  assert.deepEqual(applySlipRefresh(current, diffs, selected), { earnings: [{ label: 'Gaji Pokok', amount: 150 }, { label: 'Manual', amount: 20 }], deductions: [] });
  assert.equal(current.earnings[0].amount, 100, 'comparison baseline is not mutated');
});

test('employment and health earnings decompose only recorded amounts and refresh as one allowance', () => {
  const details = {
    effectiveFromPeriod: '2026-12',
    employment: { jkk: 7970, jkm: 9962, jht: 189283.9, jp: 99623.1, total: 306839 },
    healthTotal: 166039,
    healthShares: { employer: 132831.2, employee: 33207.8, additionalFamily: 0 },
    jkp: 'unknown' as const,
  };
  const grouped = { earnings: [{ label: 'T. BPJS TK', amount: 207216 }, { label: 'T. BPJS KES', amount: 166038 }], deductions: [] };
  const earnings = splitSocialAllowanceEarnings(grouped.earnings, details);
  assert.deepEqual(earnings.map(({ amount }) => amount), [7970, 9962, 189284, 0, 132830, 33208, 0]);
  assert.deepEqual(splitSocialAllowanceEarnings(earnings, details), earnings);
  const unresolved = [{ label: 'T. BPJS TK', amount: 250000 }];
  assert.deepEqual(splitSocialAllowanceEarnings(unresolved, details), unresolved);
  const expanded = { earnings, deductions: [] };
  const expand = diffSlipRefresh(grouped, expanded);
  assert.equal(expand.length, 1);
  assert.deepEqual(applySlipRefresh(grouped, expand), expanded);
  const changed = { earnings: [{ label: 'T. BPJS TK', amount: 200000 }], deductions: [] };
  const change = diffSlipRefresh(expanded, changed);
  assert.equal(change.length, 1);
  assert.deepEqual(applySlipRefresh(expanded, change, new Set()), expanded);
  assert.deepEqual(applySlipRefresh(expanded, change, new Set(change.map(refreshFieldKey))), changed);
});
