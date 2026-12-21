import { accountCategory, accountId, entryReceiptPaths, type AccountCategory, type AccountCategoryDigit, type FinancialAccount, type JournalEntry, type OpeningBalances } from './core';

export type LedgerEntryInput = Pick<JournalEntry, 'id' | 'date' | 'monthIndex' | 'description' | 'lines' | 'receiptPath' | 'receiptPaths'> & {
  receiptCount?: number;
};
export type LedgerRow = { date: string; id: string; description: string; debit: number; credit: number; balance: number };
export type Ledger = { beginning: number; ending: number; rows: LedgerRow[] };

/**
 * Default major account categories whose printed Buku Besar pastes transaction receipts under the table:
 * Liabilities (2 / Liabilitas/Utang), Revenue (4 / Pendapatan), and Expenses (5 / Beban/Biaya).
 */
export const LEDGER_RECEIPT_CATEGORY_DIGITS: readonly AccountCategoryDigit[] = ['2', '4', '5'];

/** Whether an account's printed Buku Besar includes transaction receipts under its table. */
export function ledgerIncludesReceipts(
  account: Pick<FinancialAccount, 'code' | 'type'> | null | undefined,
  receiptCategoryDigits: readonly AccountCategoryDigit[] = LEDGER_RECEIPT_CATEGORY_DIGITS,
): boolean {
  const category = accountCategory(account);
  return !!category && receiptCategoryDigits.includes(category.digit);
}

/**
 * One account's Buku Besar: every journal line on the account, in the order the entries are given (by date), with
 * the running balance kept as debit minus credit. A month lists only its own lines and starts from the balance the
 * earlier months left; ANNUAL lists the whole academic year from the opening balance.
 */
export function buildLedger(args: {
  entries: Pick<JournalEntry, 'id' | 'date' | 'monthIndex' | 'description' | 'lines'>[];
  opening: OpeningBalances;
  accountCode: string;
  months: { monthIndex: number; period: number }[];
  month: number | 'ANNUAL';
}): Ledger {
  const rows: LedgerRow[] = [];
  let balance = (args.opening[args.accountCode]?.debit || 0) - (args.opening[args.accountCode]?.credit || 0);
  const targetPeriod = args.month === 'ANNUAL' ? 12 : args.months.find((item) => item.monthIndex === args.month)?.period || 12;
  let beginning = balance;
  for (const entry of args.entries) {
    const period = args.months.find((item) => item.monthIndex === entry.monthIndex)?.period || 0;
    if (period > targetPeriod) continue;
    for (const line of entry.lines.filter((item) => item.accountCode === args.accountCode)) {
      balance += line.debit - line.credit;
      if (args.month === 'ANNUAL' || period === targetPeriod) rows.push({ date: entry.date, id: entry.id, description: line.description || entry.description, debit: line.debit, credit: line.credit, balance });
    }
    if (period < targetPeriod && args.month !== 'ANNUAL') beginning = balance;
  }
  return { beginning, ending: balance, rows };
}

/** A signed (debit minus credit) balance in the account's normal direction, so a liability's balance reads positive. */
export function ledgerDisplayBalance(account: Pick<FinancialAccount, 'normalBalance'> | undefined, signed: number): number {
  return account?.normalBalance === 'CREDIT' && signed ? -signed : signed;
}

export type LedgerReceiptRef = {
  entryId: string;
  date: string;
  description: string;
  /** Total debit posted to this account by this journal entry in the printed period. */
  debit: number;
  /** Total credit posted to this account by this journal entry in the printed period. */
  credit: number;
  /** Place of this receipt within its journal (0-based). */
  index: number;
  /** Total receipts attached to this journal. */
  count: number;
};

/**
 * Receipts belonging to the journal rows shown in an account's ledger table, in the order the journals first appear.
 * A journal that touches the same account on several lines is included once, with its debits and credits summed for
 * this account.
 */
export function ledgerReceiptRefs(
  rows: LedgerRow[],
  entries: Pick<LedgerEntryInput, 'id' | 'date' | 'description' | 'receiptCount' | 'receiptPath' | 'receiptPaths'>[],
): LedgerReceiptRef[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const grouped = new Map<string, { debit: number; credit: number; descriptions: Set<string>; date: string }>();
  const order: string[] = [];
  for (const row of rows) {
    let summary = grouped.get(row.id);
    if (!summary) {
      summary = { debit: 0, credit: 0, descriptions: new Set(), date: row.date };
      grouped.set(row.id, summary);
      order.push(row.id);
    }
    summary.debit += row.debit;
    summary.credit += row.credit;
    if (row.description.trim()) summary.descriptions.add(row.description.trim());
  }
  return order.flatMap((entryId) => {
    const entry = byId.get(entryId);
    if (!entry) return [];
    const count = entry.receiptCount ?? entryReceiptPaths(entry).length;
    if (count <= 0) return [];
    const summary = grouped.get(entryId)!;
    const description = summary.descriptions.size === 1 ? [...summary.descriptions][0] : entry.description;
    return Array.from({ length: count }, (_, index) => ({
      entryId,
      date: entry.date || summary.date,
      description,
      debit: summary.debit,
      credit: summary.credit,
      index,
      count,
    }));
  });
}

export type PrintableLedger = {
  code: string;
  name: string;
  category: AccountCategory | null;
  normalBalance: 'DEBIT' | 'CREDIT';
  /** Balances are in the account's normal direction; minus means the opposite side. */
  beginning: number;
  ending: number;
  rows: LedgerRow[];
  totalDebit: number;
  totalCredit: number;
  /** Transaction receipts attached under this table for categories 2, 4, and 5. */
  receipts?: LedgerReceiptRef[];
};

/**
 * The ledgers a printed Buku Besar contains: each postable account that holds a balance at the start of the period
 * or has a line in it, by account code. An account with neither would print as an empty page of zeros.
 * Accounts in categories 2 (Liabilities), 4 (Revenue), and 5 (Expenses) include references to the transaction
 * receipts for their lines in the printed period.
 */
export function printableLedgers(args: {
  accounts: FinancialAccount[];
  entries: LedgerEntryInput[];
  opening: OpeningBalances;
  months: { monthIndex: number; period: number }[];
  month: number | 'ANNUAL';
  /** Keep accounts with no balance and no line too, for a printout of one account the user picked by hand. */
  includeEmpty?: boolean;
  /** Omit accounts that have no transactions in the printed period, even if they carry an opening balance. */
  requireTransactions?: boolean;
  /** Major account categories (1–5) whose table includes transaction receipts; defaults to 2, 4, and 5. */
  receiptCategoryDigits?: readonly AccountCategoryDigit[];
}): PrintableLedger[] {
  return args.accounts
    .filter((account) => account.postable)
    .sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }))
    .flatMap((account) => {
      const ledger = buildLedger({ ...args, accountCode: accountId(account) });
      if (args.requireTransactions && !ledger.rows.length) return [];
      if (!args.includeEmpty && !ledger.rows.length && !ledger.beginning) return [];
      const show = (signed: number) => ledgerDisplayBalance(account, signed);
      const receipts = ledgerIncludesReceipts(account, args.receiptCategoryDigits) ? ledgerReceiptRefs(ledger.rows, args.entries) : [];
      return [{
        code: account.code, name: account.name, category: accountCategory(account),
        normalBalance: account.normalBalance === 'CREDIT' ? 'CREDIT' as const : 'DEBIT' as const,
        beginning: show(ledger.beginning), ending: show(ledger.ending),
        rows: ledger.rows.map((row) => ({ ...row, balance: show(row.balance) })),
        totalDebit: ledger.rows.reduce((sum, row) => sum + row.debit, 0), totalCredit: ledger.rows.reduce((sum, row) => sum + row.credit, 0),
        ...(receipts.length ? { receipts } : {}),
      }];
    });
}
