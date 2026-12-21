import assert from 'node:assert/strict';
import test from 'node:test';
import { buildVoucher, DEFAULT_ACCOUNTS, fiscalMonths, type JournalEntry } from './core';
import { buildLedger, ledgerDisplayBalance, ledgerIncludesReceipts, ledgerReceiptRefs, printableLedgers } from './ledger';

const academicYear = '2026-2027';
const months = fiscalMonths(academicYear);
const opening = { '10000': { debit: 100_000, credit: 0 }, '11001': { debit: 900_000, credit: 0 }, '30000': { debit: 0, credit: 1_000_000 } };

function entry(id: string, date: string, raw: Record<string, unknown>): JournalEntry {
  const voucher = buildVoucher({ date, description: `Voucher ${id}`, ...raw }, DEFAULT_ACCOUNTS);
  return { id, satkerId: 'psq', academicYear, monthIndex: Number(date.slice(5, 7)), createdBy: 'test', ...voucher };
}

const entries = [
  entry('sep', '2026-09-10', { kind: 'EXPENSE', accountCode: '52101', paymentAccountCode: '10000', amount: 30_000 }),
  entry('oct1', '2026-10-05', { kind: 'EXPENSE', accountCode: '52101', paymentAccountCode: '10000', amount: 90_000 }),
  entry('oct2', '2026-10-06', { kind: 'TRANSFER', accountCode: '10000', paymentAccountCode: '11001', amount: 500_000 }),
  entry('nov', '2026-11-03', { kind: 'EXPENSE', accountCode: '52101', paymentAccountCode: '10000', amount: 40_000 }),
];

test('a month lists only its own lines and starts from the balance the earlier months left', () => {
  const october = buildLedger({ entries, opening, accountCode: '10000', months, month: 10 });
  assert.equal(october.beginning, 70_000);
  assert.deepEqual(october.rows.map((row) => [row.date, row.debit, row.credit, row.balance]), [['2026-10-05', 0, 90_000, -20_000], ['2026-10-06', 500_000, 0, 480_000]]);
  assert.equal(october.ending, 480_000);
});

test('the academic year lists every line from the opening balance, and the months chain into it', () => {
  const annual = buildLedger({ entries, opening, accountCode: '10000', months, month: 'ANNUAL' });
  assert.equal(annual.beginning, 100_000);
  assert.equal(annual.rows.length, 4);
  assert.equal(annual.ending, 440_000);
  assert.equal(buildLedger({ entries, opening, accountCode: '10000', months, month: 11 }).beginning, 480_000);
  assert.equal(buildLedger({ entries, opening, accountCode: '10000', months, month: 11 }).ending, annual.ending);
});

test('a credit-normal account is shown positive and a debit-normal one keeps its sign', () => {
  const hutang = DEFAULT_ACCOUNTS.find((account) => account.code === '20001');
  const kas = DEFAULT_ACCOUNTS.find((account) => account.code === '10000');
  assert.equal(ledgerDisplayBalance(hutang, -125_450), 125_450);
  assert.equal(ledgerDisplayBalance(kas, -22_000), -22_000);
  assert.equal(Object.is(ledgerDisplayBalance(hutang, 0), 0), true);
});

test('a printed Buku Besar holds each account with an opening balance or a line, by code, in its normal direction', () => {
  const printed = printableLedgers({ accounts: DEFAULT_ACCOUNTS, entries, opening, months, month: 11 });
  assert.deepEqual(printed.map((ledger) => ledger.code), ['10000', '11001', '30000', '52101']);
  const kas = printed[0];
  assert.deepEqual([kas.beginning, kas.totalDebit, kas.totalCredit, kas.ending], [480_000, 0, 40_000, 440_000]);
  // 30000 MODAL has an opening balance but no November line; its credit balance prints positive.
  assert.deepEqual([printed[2].beginning, printed[2].rows.length, printed[2].ending], [1_000_000, 0, 1_000_000]);
  // 52101 is an expense: September-October spending is carried into the November opening.
  assert.equal(printed[3].beginning, 120_000);
});

test('an account picked by hand prints even when it has no balance and no line', () => {
  const idle = DEFAULT_ACCOUNTS.filter((account) => account.code === '41000');
  assert.deepEqual(printableLedgers({ accounts: idle, entries, opening, months, month: 11 }), []);
  const [ledger] = printableLedgers({ accounts: idle, entries, opening, months, month: 11, includeEmpty: true });
  assert.deepEqual([ledger.code, ledger.beginning, ledger.ending, ledger.rows.length], ['41000', 0, 0, 0]);
});

test('requireTransactions omits accounts with a carried balance but no lines in the period', () => {
  const printed = printableLedgers({ accounts: DEFAULT_ACCOUNTS, entries, opening, months, month: 11, requireTransactions: true });
  // 11001 and 30000 carry opening balances but have no November lines; only 10000 and 52101 moved in November.
  assert.deepEqual(printed.map((ledger) => ledger.code), ['10000', '52101']);
  const sepPrinted = printableLedgers({ accounts: DEFAULT_ACCOUNTS, entries, opening, months, month: 9, requireTransactions: true });
  assert.deepEqual(sepPrinted.map((ledger) => ledger.code), ['10000', '52101']);
  const octPrinted = printableLedgers({ accounts: DEFAULT_ACCOUNTS, entries, opening, months, month: 10, requireTransactions: true });
  assert.deepEqual(octPrinted.map((ledger) => ledger.code), ['10000', '11001', '52101']);
});

test('only categories 2, 4, and 5 include transaction receipts in printed Buku Besar', () => {
  assert.equal(ledgerIncludesReceipts({ code: '10000', type: 'AKTIVA' }), false);
  assert.equal(ledgerIncludesReceipts({ code: '20001', type: 'HUTANG' }), true);
  assert.equal(ledgerIncludesReceipts({ code: '20001.1', type: 'HUTANG' }), true);
  assert.equal(ledgerIncludesReceipts({ code: '30000', type: 'MODAL' }), false);
  assert.equal(ledgerIncludesReceipts({ code: '41000', type: 'TERIMA' }), true);
  assert.equal(ledgerIncludesReceipts({ code: '52101', type: 'KELUAR' }), true);
  assert.equal(ledgerIncludesReceipts({ code: '52199.1', type: 'KELUAR' }), true);

  const withReceipts = [
    { ...entry('sep-exp', '2026-09-10', { kind: 'EXPENSE', accountCode: '52101', paymentAccountCode: '10000', amount: 25_000 }), receiptCount: 1 },
    { ...entry('nov-rev', '2026-11-02', { kind: 'INFLOW', accountCode: '41000', paymentAccountCode: '10000', amount: 500_000 }), receiptCount: 2 },
    {
      ...entry('nov-liab', '2026-11-03', {
        kind: 'ADVANCED',
        lines: [
          { accountCode: '52101', description: 'Listrik', debit: 100_000, credit: 0 },
          { accountCode: '52101', description: 'Air', debit: 50_000, credit: 0 },
          { accountCode: '20001', description: 'Utang utilitas', debit: 0, credit: 150_000 },
        ],
      }),
      receiptCount: 1,
    },
    { ...entry('nov-cap', '2026-11-04', { kind: 'INFLOW', accountCode: '30000', paymentAccountCode: '10000', amount: 300_000 }), receiptPaths: ['satker/cap.jpg'] },
    { ...entry('nov-exp-legacy-path', '2026-11-05', { kind: 'EXPENSE', accountCode: '52104', paymentAccountCode: '10000', amount: 80_000 }), receiptPath: 'satker/legacy.jpg' },
  ];

  const november = printableLedgers({ accounts: DEFAULT_ACCOUNTS, entries: withReceipts, opening, months, month: 11 });
  const byCode = new Map(november.map((item) => [item.code, item]));

  assert.equal(byCode.get('10000')?.receipts, undefined);
  assert.equal(byCode.get('30000')?.receipts, undefined);
  assert.equal(byCode.get('20001')?.category?.digit, '2');
  assert.deepEqual(
    byCode.get('20001')?.receipts?.map((ref) => [ref.entryId, ref.debit, ref.credit, ref.index, ref.count, ref.description]),
    [['nov-liab', 0, 150_000, 0, 1, 'Utang utilitas']],
  );
  assert.deepEqual(
    byCode.get('41000')?.receipts?.map((ref) => [ref.entryId, ref.debit, ref.credit, ref.index, ref.count]),
    [
      ['nov-rev', 0, 500_000, 0, 2],
      ['nov-rev', 0, 500_000, 1, 2],
    ],
  );
  // Multi-line journal touching 52101 twice yields one receipt ref with summed debit and the journal description.
  // Prior-month September expense receipt is excluded from November's table.
  assert.deepEqual(
    byCode.get('52101')?.receipts?.map((ref) => [ref.entryId, ref.debit, ref.credit, ref.index, ref.count, ref.description]),
    [['nov-liab', 150_000, 0, 0, 1, 'Voucher nov-liab']],
  );
  // Older receiptPath field is also respected when receiptCount is absent.
  assert.deepEqual(
    byCode.get('52104')?.receipts?.map((ref) => [ref.entryId, ref.debit, ref.credit, ref.index, ref.count]),
    [['nov-exp-legacy-path', 80_000, 0, 0, 1]],
  );

  // ANNUAL includes September's expense receipt too.
  const annual = printableLedgers({ accounts: DEFAULT_ACCOUNTS, entries: withReceipts, opening, months, month: 'ANNUAL' });
  assert.deepEqual(
    annual.find((item) => item.code === '52101')?.receipts?.map((ref) => ref.entryId),
    ['sep-exp', 'nov-liab'],
  );

  // Calling ledgerReceiptRefs directly with an unknown entry id skips cleanly.
  assert.deepEqual(ledgerReceiptRefs([{ date: '2026-11-01', id: 'missing', description: 'x', debit: 1, credit: 0, balance: 1 }], []), []);

  // Custom receiptCategoryDigits (e.g., PMB with ['1', '2', '4', '5']) includes category 1 receipts too.
  const pmb = printableLedgers({
    accounts: DEFAULT_ACCOUNTS,
    entries: withReceipts,
    opening,
    months,
    month: 11,
    receiptCategoryDigits: ['1', '2', '4', '5'],
  });
  const pmbByCode = new Map(pmb.map((item) => [item.code, item]));
  assert.deepEqual(
    pmbByCode.get('10000')?.receipts?.map((ref) => [ref.entryId, ref.index]),
    [
      ['nov-rev', 0],
      ['nov-rev', 1],
      ['nov-cap', 0],
      ['nov-exp-legacy-path', 0],
    ],
  );
  assert.equal(pmbByCode.get('30000')?.receipts, undefined);
  assert.equal(ledgerIncludesReceipts({ code: '10000', type: 'AKTIVA' }, ['1', '2', '4', '5']), true);
  assert.equal(ledgerIncludesReceipts({ code: '10000', type: 'AKTIVA' }, []), false);
});
