import test from 'node:test';
import assert from 'node:assert/strict';
import {
  composeKoperasiLoanHistoryTrail,
  koperasiMonthlyInstallment,
  koperasiPaidInstallments,
  koperasiProjectedPaidInstallments,
  koperasiProjectedRemainingBalance,
  projectKoperasiLoanForPeriod,
  resolveKoperasiLoanStatus,
  resolveKoperasiLoanStatusAtPeriod,
  selectKoperasiActiveLoans,
  selectKoperasiLineageHeads,
} from './koperasiLoan';

const timestamp = (seconds: number) => ({ seconds, nanoseconds: 0 });

test('installment events preserve a pending restructuring obligation', () => {
  const loan = {
    status: 'Menunggu Persetujuan Restrukturisasi',
    history: [
      { status: 'Disetujui dan Aktif', timestamp: timestamp(100) },
      { status: 'Pembayaran Cicilan', timestamp: timestamp(200) },
    ],
  };

  assert.equal(resolveKoperasiLoanStatus(loan), 'Menunggu Persetujuan Restrukturisasi');
  assert.deepEqual(selectKoperasiActiveLoans([loan]), [loan]);
});

test('current Lunas status wins over the final installment event', () => {
  const loan = {
    status: 'Lunas',
    jumlahPinjaman: 6_000_000,
    tenor: 10,
    sisaHutang: 0,
    jumlahMenyicil: 10,
    history: [
      { status: 'Disetujui dan Aktif', timestamp: timestamp(100) },
      { status: 'Pembayaran Cicilan', notes: '10/10 melalui payroll 2026-07', timestamp: timestamp(200) },
    ],
  };

  assert.equal(resolveKoperasiLoanStatus(loan), 'Lunas');
  assert.deepEqual(selectKoperasiActiveLoans([loan]), []);
});

test('loan math uses the recorded paid-installment count from Simpan Pinjam', () => {
  const loan = { jumlahPinjaman: 3_900_000, tenor: 12, jumlahMenyicil: 11 };
  assert.equal(koperasiMonthlyInstallment(loan), 325_000);
  assert.equal(koperasiPaidInstallments(loan), 11);
});

test('history trail includes restructuring ancestors in audit order', () => {
  const oldLoan = {
    id: 'old-loan',
    history: [{ status: 'Disetujui dan Aktif', timestamp: timestamp(100) }],
  };
  const newLoan = {
    id: 'new-loan',
    restructuredFromLoanId: 'old-loan',
    history: [{ status: 'Menunggu Persetujuan BAK', timestamp: timestamp(200) }],
  };

  const trail = composeKoperasiLoanHistoryTrail(newLoan, [oldLoan, newLoan]);
  assert.deepEqual(trail.map(segment => segment.loanId), ['old-loan', 'new-loan']);
  assert.equal(trail[0].entries[0].status, 'Disetujui dan Aktif');
  assert.equal(trail[1].entries[0].status, 'Menunggu Persetujuan BAK');
});

test('period projection excludes future payments and uses the period status', () => {
  const loan = {
    status: 'Menunggu Persetujuan Restrukturisasi',
    jumlahPinjaman: 3_900_000,
    tenor: 12,
    sisaHutang: 325_000,
    jumlahMenyicil: 11,
    tanggalPengajuan: timestamp(100),
    history: [
      { status: 'Disetujui dan Aktif', timestamp: timestamp(100) },
      { status: 'Pembayaran Cicilan', timestamp: timestamp(200) },
      { status: 'Pembayaran Cicilan', timestamp: timestamp(300) },
      { status: 'Pembayaran Cicilan', timestamp: timestamp(400) },
      { status: 'Menunggu Persetujuan Restrukturisasi', timestamp: timestamp(500) },
    ],
  };

  const projection = projectKoperasiLoanForPeriod(loan, new Date(250 * 1000));
  assert.ok(projection);
  assert.equal(projection.status, 'Disetujui dan Aktif');
  assert.equal(projection.paidInstallments, 1);
  assert.equal(projection.sisaHutang, 3_575_000);
  assert.equal(projection.history.length, 2);
});

test('period projection does not show a loan before its application date', () => {
  const loan = {
    status: 'Menunggu Persetujuan BAK',
    jumlahPinjaman: 10_000_000,
    tenor: 10,
    tanggalPengajuan: timestamp(500),
    history: [{ status: 'Menunggu Persetujuan BAK', timestamp: timestamp(500) }],
  };

  assert.equal(projectKoperasiLoanForPeriod(loan, new Date(499 * 1000)), null);
});

test('future restructuring does not hide the historical loan head', () => {
  const oldLoan = { id: 'old-loan', sisaHutang: 325_000 };
  const futureLoan = { id: 'new-loan', restructuredFromLoanId: 'old-loan', sisaHutang: 10_000_000 };

  assert.deepEqual(selectKoperasiLineageHeads([oldLoan]), [oldLoan]);
  assert.deepEqual(selectKoperasiLineageHeads([oldLoan, futureLoan]), [futureLoan]);
});

test('a revision made in the Koperasi app resolves to Direvisi BAK until it is answered', () => {
  // The app sets the loan to `Direvisi BAK` but logs the event as `Direvisi`.
  const revised = {
    status: 'Direvisi BAK',
    history: [
      { status: 'Menunggu Persetujuan BAK', timestamp: timestamp(100) },
      { status: 'Direvisi', timestamp: timestamp(200) },
    ],
  };
  assert.equal(resolveKoperasiLoanStatus(revised), 'Direvisi BAK');
  assert.equal(
    resolveKoperasiLoanStatusAtPeriod(revised, new Date(150 * 1000)),
    'Menunggu Persetujuan BAK',
  );
  assert.equal(resolveKoperasiLoanStatusAtPeriod(revised, new Date(250 * 1000)), 'Direvisi BAK');

  const answered = {
    status: 'Menunggu Persetujuan Wakil Rektor 2',
    history: [
      ...revised.history,
      { status: 'Menunggu Persetujuan Wakil Rektor 2', timestamp: timestamp(300) },
    ],
  };
  assert.equal(resolveKoperasiLoanStatus(answered), 'Menunggu Persetujuan Wakil Rektor 2');
});

test('employee loan cards exclude rejected restructuring applications', () => {
  const rejectedProposal = {
    id: 'rejected-proposal',
    status: 'Ditolak BAK',
    restructuredFromLoanId: 'previous-loan',
    history: [{ status: 'Ditolak BAK', timestamp: timestamp(200) }],
  };
  const activeLoan = {
    id: 'active-loan',
    status: 'Disetujui dan Aktif',
    restructuredFromLoanId: 'previous-loan',
    history: [{ status: 'Disetujui dan Aktif', timestamp: timestamp(200) }],
  };

  assert.deepEqual(
    selectKoperasiActiveLoans([rejectedProposal, activeLoan]),
    [activeLoan],
  );
});

test('selected-period installment projection advances June from 10/12 to 11/12', () => {
  const juneProjection = {
    paidInstallments: 10,
    tenor: 12,
    sisaHutang: 650_000,
    cicilan: 325_000,
  };

  assert.equal(koperasiProjectedPaidInstallments(juneProjection), 11);
  assert.equal(koperasiProjectedRemainingBalance(juneProjection), 325_000);
  assert.equal(Math.round((koperasiProjectedPaidInstallments(juneProjection) / juneProjection.tenor) * 100), 92);
});

test('history trail annotates each Pembayaran Cicilan with paid amount and remaining balance', () => {
  const oldLoan = {
    id: 'old-loan',
    status: 'Direstrukturisasi',
    jumlahPinjaman: 4_000_000,
    tenor: 10,
    sisaHutang: 0,
    jumlahMenyicil: 2,
    history: [
      { status: 'Disetujui dan Aktif', timestamp: timestamp(100) },
      { status: 'Pembayaran Cicilan', notes: '1/10 melalui payroll 2026-09', timestamp: timestamp(200) },
      { status: 'Pembayaran Cicilan', notes: '2/10 melalui payroll 2026-10', timestamp: timestamp(300) },
    ],
  };
  const newLoan = {
    id: 'new-loan',
    restructuredFromLoanId: 'old-loan',
    jumlahPinjaman: 1_000_000,
    tenor: 3,
    sisaHutang: 0,
    jumlahMenyicil: 3,
    history: [
      { status: 'Pembayaran Cicilan', timestamp: timestamp(400) },
      { status: 'Pembayaran Cicilan', timestamp: timestamp(500) },
      { status: 'Pembayaran Cicilan', timestamp: timestamp(600) },
    ],
  };

  const trail = composeKoperasiLoanHistoryTrail(newLoan, [oldLoan, newLoan]);
  assert.equal(trail[0].entries[0].paidAmount, undefined);
  assert.equal(trail[0].entries[1].paidAmount, 400_000);
  assert.equal(trail[0].entries[1].remainingBalanceAfter, 3_600_000);
  assert.equal(trail[0].entries[2].paidAmount, 400_000);
  assert.equal(trail[0].entries[2].remainingBalanceAfter, 3_200_000);

  assert.equal(trail[1].entries[0].paidAmount, 333_333);
  assert.equal(trail[1].entries[0].remainingBalanceAfter, 666_667);
  assert.equal(trail[1].entries[1].paidAmount, 333_333);
  assert.equal(trail[1].entries[1].remainingBalanceAfter, 333_334);
  assert.equal(trail[1].entries[2].paidAmount, 333_334);
  assert.equal(trail[1].entries[2].remainingBalanceAfter, 0);
});
