/**
 * Adds the Kebersihan Pondok Tinggi slips that the historical payroll import
 * left out (sheet "5. KEBERSIHAN_PONTI", January to April 2026). The sheet
 * splits the money over several people, while PAYROL transfers it to one
 * account, so each month becomes one slip for the owner of that account.
 *
 * Dry run unless --apply. Existing slips are never overwritten.
 *
 *   npx tsx scripts/importPontiHistoricalSlips.ts --employee=<id> <workbook.xlsx>... [--apply]
 */
import './initEnv';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import * as XLSX from 'xlsx';
import { FieldValue } from 'firebase-admin/firestore';
import { adminDb } from '../src/lib/firebase-admin';

const SHEET = '5. KEBERSIHAN_PONTI';
const IMPORTER = 'system:historical-payroll-import';
const MONTHS: Record<string, [number: string, name: string]> = {
  JANUARI: ['01', 'Januari'],
  FEBRUARI: ['02', 'Februari'],
  MARET: ['03', 'Maret'],
  APRIL: ['04', 'April'],
};

type Cell = string | number | null;
const text = (value: unknown) => String(value ?? '').trim();
const digits = (value: unknown) => text(value).replace(/\D/g, '');
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function readWorkbook(path: string, accountNumber: string) {
  const file = readFileSync(path);
  const source = basename(path);
  const workbook = XLSX.read(file);
  const rows = (sheet: string) => {
    check(workbook.Sheets[sheet], `${source}: sheet "${sheet}" tidak ada.`);
    return XLSX.utils.sheet_to_json<Cell[]>(workbook.Sheets[sheet], { header: 1, defval: null });
  };

  const sheet = rows(SHEET);
  const title = sheet.map((row) => /^BULAN (\S+) 2026$/.exec(text(row[0]))).find(Boolean);
  const month = MONTHS[title?.[1] ?? ''];
  check(month, `${source}: bulan pada sheet tidak dikenali.`);

  const head = sheet.findIndex((row) => text(row[0]) === 'NO' && text(row[2]) === 'NAMA');
  const totalColumn = sheet[head]?.findIndex((cell) => text(cell) === 'JUMLAH') ?? -1;
  check(head >= 0 && totalColumn > 3, `${source}: judul kolom tidak dikenali.`);
  const people = sheet.slice(head + 2).filter((row) => typeof row[0] === 'number' && text(row[2]));
  check(people.length > 0, `${source}: tidak ada baris penerima.`);

  // GAPOK has its own heading; the VAKASI columns are named one row lower.
  const earnings = Array.from({ length: totalColumn - 3 }, (_, index) => index + 3).map((column) => {
    const label = text(sheet[head + 1][column]) || text(sheet[head][column]);
    return {
      label: label === 'GAPOK' ? 'Gaji Pokok' : label,
      amount: sum(people.map((row) => Number(row[column] ?? 0))),
    };
  }).filter(({ amount }) => amount !== 0);
  check(earnings.every(({ label, amount }) => label && Number.isSafeInteger(amount)), `${source}: kolom nominal tidak valid.`);

  const total = sum(earnings.map(({ amount }) => amount));
  const totalRow = sheet.findIndex((row) => text(row[2]) === 'JUMLAH');
  const payrol = rows('PAYROL').filter((row) => digits(row[3]) === accountNumber);
  check(payrol.length === 1, `${source}: rekening pegawai muncul ${payrol.length} kali di PAYROL.`);
  const recap = rows('REKAP DANA 2').find((row) => row.some((cell) => text(cell) === 'VAKASI KEBERSIHAN PONDOK TINGGI'));
  // Three places in the workbook state the month's total; all must agree with the columns.
  check(Number(sheet[totalRow]?.[totalColumn]) === total, `${source}: JUMLAH sheet berbeda dari rincian.`);
  check(Number(payrol[0][4]) === total, `${source}: PAYROL berbeda dari rincian.`);
  check(recap?.some((cell) => cell === total), `${source}: REKAP DANA 2 berbeda dari rincian.`);

  return {
    period: `2026_${month[0]}`,
    monthName: month[1],
    earnings,
    total,
    source,
    sha256: sha256(file),
    sourceRow: totalRow + 1,
    sourceName: text(payrol[0][1]),
  };
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const employeeId = args.find((arg) => arg.startsWith('--employee='))?.slice('--employee='.length);
  const paths = args.filter((arg) => !arg.startsWith('--'));
  check(employeeId && paths.length > 0, 'Isi --employee=<id> dan minimal satu workbook.');

  const employee = (await adminDb.collection('Employees_BlueCollar').doc(employeeId).get()).data();
  check(employee, `Pegawai ${employeeId} tidak ditemukan.`);
  check(employee.employment?.jobCategory === 'KEBERSIHAN_PONTI', `${employeeId} bukan KEBERSIHAN_PONTI.`);
  const accountNumber = digits(employee.bankAccount?.accountNumber);
  check(accountNumber, `${employeeId} tidak memiliki nomor rekening.`);

  const months = paths.map((path) => readWorkbook(path, accountNumber));
  check(new Set(months.map(({ period }) => period)).size === months.length, 'Ada dua workbook untuk bulan yang sama.');

  const slips = [];
  for (const month of months.sort((left, right) => left.period.localeCompare(right.period))) {
    // The month's other slips record which file they came from; this must be the same one.
    const imported = await adminDb.collection('PayrollSlipStates')
      .where('period', '==', month.period)
      .where('historicalImport.sha256', '==', month.sha256).limit(1).get();
    check(!imported.empty, `${month.source}: bukan file yang dipakai impor ${month.period}.`);
    const ref = adminDb.collection('PayrollSlipStates').doc(`${month.period}_${employeeId}`);
    check(!(await ref.get()).exists, `${ref.id} sudah ada; tidak ada yang ditulis.`);

    const amounts = {
      earnings: month.earnings,
      deductions: [],
      taxes: [],
      totalEarnings: month.total,
      totalDeductions: 0,
      totalTax: 0,
      netSalary: month.total,
    };
    const snapshot = {
      schemaVersion: 5,
      employeeId,
      period: month.period,
      ...amounts,
      sourceRevision: 0,
      verificationReason: `Import slip historis Pekarya ${month.monthName} 2026 dari workbook BAK`,
      verifiedAndLockedBy: IMPORTER,
      historicalImport: {
        source: month.source,
        sha256: month.sha256,
        sourceSheet: SHEET,
        sourceRow: month.sourceRow,
        sourceName: month.sourceName,
        sourceCategory: 'KEBERSIHAN_PONTI',
        employeeMatch: 'bankAccount',
        matchedName: String(employee.name),
      },
    };
    slips.push({ ref, snapshot });
    console.log(`\n${ref.id}  (${employee.name}) dari ${month.source}`);
    month.earnings.forEach(({ label, amount }) => console.log(`  ${label.padEnd(20)} ${amount.toLocaleString('id-ID').padStart(10)}`));
    console.log(`  ${'Gaji bersih'.padEnd(20)} ${month.total.toLocaleString('id-ID').padStart(10)}`);
  }
  console.log(`\n${slips.length} slip, total Rp${sum(slips.map(({ snapshot }) => snapshot.netSalary)).toLocaleString('id-ID')}`);

  if (!apply) {
    console.log('Dry run: tidak ada yang ditulis. Tambahkan --apply untuk menyimpan.');
    return;
  }
  const batch = adminDb.batch();
  const now = FieldValue.serverTimestamp();
  for (const { ref, snapshot } of slips) {
    // create() fails the whole batch if a slip appeared in the meantime.
    batch.create(ref, {
      ...snapshot,
      status: 'locked',
      lockedSnapshot: snapshot,
      lockedSnapshotHash: sha256(JSON.stringify(snapshot)),
      revision: 1,
      lockedBy: IMPORTER,
      verifiedBy: IMPORTER,
      lockedAt: now,
      verifiedAt: now,
      updatedAt: now,
    });
  }
  await batch.commit();
  console.log('Tersimpan.');
}

main().then(() => process.exit(0), (error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
