import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canAdminDeclineKoperasiLoan,
  canApplyForKoperasiLoan,
  canCancelKoperasiLoan,
  canRespondToKoperasiRevision,
  canRestructureKoperasiLoan,
  koperasiAdminFee,
  koperasiApprovalStepIndex,
  koperasiLoanStatusTone,
  koperasiOutstandingBalance,
  koperasiRemainingTenor,
  quoteKoperasiRestructuring,
  reconcileKoperasiRevisionAcceptance,
  validateKoperasiDeclineReason,
  validateKoperasiLoanApplication,
  KOPERASI_ADMIN_DECLINE_STATUS,
} from './koperasiLoanApplication';

const validApplication = {
  amount: 3_000_000,
  tenor: 6,
  purpose: 'Biaya pendidikan anak',
  bank: 'BSI',
  accountNumber: '1234567890',
};

test('admin fee brackets follow the cooperative schedule', () => {
  assert.equal(koperasiAdminFee(900_000), 0);
  assert.equal(koperasiAdminFee(999_999), 0);
  assert.equal(koperasiAdminFee(1_000_000), 100_000);
  assert.equal(koperasiAdminFee(2_000_000), 100_000);
  assert.equal(koperasiAdminFee(2_000_001), 200_000);
  assert.equal(koperasiAdminFee(4_000_000), 200_000);
  assert.equal(koperasiAdminFee(4_000_001), 300_000);
  assert.equal(koperasiAdminFee(6_000_000), 300_000);
  assert.equal(koperasiAdminFee(6_000_001), 400_000);
  assert.equal(koperasiAdminFee(8_000_000), 400_000);
  assert.equal(koperasiAdminFee(8_000_001), 500_000);
  assert.equal(koperasiAdminFee(10_000_000), 500_000);
});

test('a complete application passes validation', () => {
  assert.equal(validateKoperasiLoanApplication(validApplication), null);
});

test('validation rejects amounts outside the cooperative ceiling', () => {
  assert.match(
    validateKoperasiLoanApplication({ ...validApplication, amount: 999_999 }) || '',
    /Jumlah pinjaman harus antara/,
  );
  assert.match(
    validateKoperasiLoanApplication({ ...validApplication, amount: 10_000_001 }) || '',
    /Jumlah pinjaman harus antara/,
  );
});

test('validation rejects tenor outside 3-12 months', () => {
  assert.match(
    validateKoperasiLoanApplication({ ...validApplication, tenor: 2 }) || '',
    /tenor antara 3 - 12 bulan/,
  );
  assert.match(
    validateKoperasiLoanApplication({ ...validApplication, tenor: 13 }) || '',
    /tenor antara 3 - 12 bulan/,
  );
});

test('validation rejects a missing purpose, unknown bank, and non-numeric account', () => {
  assert.match(
    validateKoperasiLoanApplication({ ...validApplication, purpose: '   ' }) || '',
    /Tujuan pinjaman harus diisi/,
  );
  assert.match(
    validateKoperasiLoanApplication({ ...validApplication, bank: 'Bank Antah Berantah' }) || '',
    /pilih bank/,
  );
  assert.match(
    validateKoperasiLoanApplication({ ...validApplication, accountNumber: '12ab' }) || '',
    /Nomor rekening/,
  );
});

test('outstanding balance prefers the stored figure and falls back to derived', () => {
  assert.equal(koperasiOutstandingBalance({ sisaHutang: 1_500_000 }), 1_500_000);
  // 6M over 6 months = 1M per installment; two paid leaves 4M.
  assert.equal(
    koperasiOutstandingBalance({ jumlahPinjaman: 6_000_000, tenor: 6, jumlahMenyicil: 2 }),
    4_000_000,
  );
  // A settled loan never reports a negative balance.
  assert.equal(
    koperasiOutstandingBalance({ jumlahPinjaman: 6_000_000, tenor: 6, jumlahMenyicil: 9 }),
    0,
  );
});

test('remaining tenor never drops below zero', () => {
  assert.equal(koperasiRemainingTenor({ tenor: 12, jumlahMenyicil: 5 }), 7);
  assert.equal(koperasiRemainingTenor({ tenor: 12, jumlahMenyicil: 15 }), 0);
});

test('a live application blocks a second one, a settled one does not', () => {
  assert.equal(canApplyForKoperasiLoan([]), true);
  assert.equal(canApplyForKoperasiLoan([{ status: 'Lunas' }, { status: 'Dibatalkan' }]), true);
  assert.equal(canApplyForKoperasiLoan([{ status: 'Menunggu Persetujuan BAK' }]), false);
  assert.equal(canApplyForKoperasiLoan([{ status: 'Disetujui dan Aktif' }]), false);
});

test('an installment event still counts as an active loan for the one-at-a-time rule', () => {
  const payingLoan = {
    status: 'Disetujui dan Aktif',
    history: [
      { status: 'Disetujui dan Aktif' },
      { status: 'Pembayaran Cicilan' },
    ],
  };
  assert.equal(canApplyForKoperasiLoan([payingLoan]), false);
  assert.equal(canRestructureKoperasiLoan(payingLoan), true);
});

test('member actions are gated on the resolved status', () => {
  assert.equal(canRestructureKoperasiLoan({ status: 'Disetujui dan Aktif' }), true);
  assert.equal(canRestructureKoperasiLoan({ status: 'Menunggu Persetujuan BAK' }), false);
  // A restructuring already in flight must not spawn another one.
  assert.equal(
    canRestructureKoperasiLoan({ status: 'Menunggu Persetujuan Restrukturisasi' }),
    false,
  );

  assert.equal(canCancelKoperasiLoan({ status: 'Menunggu Persetujuan BAK' }), true);
  assert.equal(canCancelKoperasiLoan({ status: 'Disetujui dan Aktif' }), false);

  assert.equal(canRespondToKoperasiRevision({ status: 'Direvisi BAK' }), true);
  assert.equal(canRespondToKoperasiRevision({ status: 'Menunggu Persetujuan BAK' }), false);
});

test('Super Admin can decline only before any money has moved', () => {
  for (const status of [
    'Menunggu Persetujuan BAK',
    'Menunggu Persetujuan Wakil Rektor 2',
    'Menunggu Transfer BAK',
  ]) {
    assert.equal(canAdminDeclineKoperasiLoan({ status }), true, status);
  }
  for (const status of [
    'Direvisi BAK',
    'Disetujui dan Aktif',
    'Menunggu Persetujuan Restrukturisasi',
    'Lunas',
    'Ditolak BAK',
    'Ditolak Wakil Rektor 2',
    'Dibatalkan',
    'Revisi Ditolak Anggota',
    'Direstrukturisasi',
    '',
  ]) {
    assert.equal(canAdminDeclineKoperasiLoan({ status }), false, status);
  }
  // The latest history entry wins over a stale top-level status.
  assert.equal(
    canAdminDeclineKoperasiLoan({
      status: 'Menunggu Persetujuan BAK',
      history: [{ status: 'Menunggu Persetujuan BAK' }, { status: 'Menunggu Transfer BAK' }],
    }),
    true,
  );
});

test('a declined loan frees the member to apply again', () => {
  assert.equal(canApplyForKoperasiLoan([{ status: KOPERASI_ADMIN_DECLINE_STATUS }]), true);
});

test('a decline needs a reason of at most 500 characters', () => {
  assert.equal(validateKoperasiDeclineReason('Dokumen tidak lengkap'), null);
  assert.ok(validateKoperasiDeclineReason(''));
  assert.ok(validateKoperasiDeclineReason('   '));
  assert.ok(validateKoperasiDeclineReason(undefined));
  assert.equal(validateKoperasiDeclineReason('a'.repeat(500)), null);
  assert.ok(validateKoperasiDeclineReason('a'.repeat(501)));
});

test('restructuring rolls the outstanding balance and remaining tenor forward', () => {
  const loan = {
    status: 'Disetujui dan Aktif',
    jumlahPinjaman: 6_000_000,
    tenor: 12,
    jumlahMenyicil: 4,
    sisaHutang: 4_000_000,
  };

  const quote = quoteKoperasiRestructuring(loan, 2_000_000, 6);

  assert.equal(quote.error, null);
  assert.equal(quote.carriedBalance, 4_000_000);
  assert.equal(quote.carriedTenor, 8);
  assert.equal(quote.newTotal, 6_000_000);
  assert.equal(quote.newTenor, 14);
  assert.equal(quote.adminFee, 300_000);
  assert.equal(quote.monthlyInstallment, Math.round(6_000_000 / 14));
  assert.equal(quote.maxAdditionalAmount, 6_000_000);
});

test('restructuring refuses a top-up that breaches the Rp 10 JT ceiling', () => {
  const loan = {
    status: 'Disetujui dan Aktif',
    jumlahPinjaman: 9_000_000,
    tenor: 12,
    jumlahMenyicil: 0,
    sisaHutang: 9_000_000,
  };

  const quote = quoteKoperasiRestructuring(loan, 2_000_000, 6);
  assert.match(quote.error || '', /Total pinjaman baru harus antara/);
  assert.equal(quote.maxAdditionalAmount, 1_000_000);

  // Exactly at the ceiling is allowed.
  assert.equal(quoteKoperasiRestructuring(loan, 1_000_000, 6).error, null);
});

test('restructuring refuses zero top-up, bad tenor, and inactive loans', () => {
  const loan = {
    status: 'Disetujui dan Aktif',
    jumlahPinjaman: 6_000_000,
    tenor: 12,
    jumlahMenyicil: 4,
    sisaHutang: 4_000_000,
  };

  assert.match(quoteKoperasiRestructuring(loan, 0, 6).error || '', /harus lebih dari Rp 0/);
  assert.match(quoteKoperasiRestructuring(loan, 1_000_000, 2).error || '', /tenor tambahan/);
  assert.match(quoteKoperasiRestructuring(loan, 1_000_000, 13).error || '', /tenor tambahan/);
  assert.match(
    quoteKoperasiRestructuring({ ...loan, status: 'Lunas' }, 1_000_000, 6).error || '',
    /berstatus aktif/,
  );
});

test('accepting a revision keeps the approved additional when the old loan was paid off', () => {
  const result = reconcileKoperasiRevisionAcceptance(
    {
      restructuredFromLoanId: 'old-loan-id',
      sisaPinjamanSebelumnya: 888_888,
      pinjamanBaru: 8_000_000,
      tenor: 10,
      additionalTenor: 9,
    },
    { jumlahPinjaman: 8_000_000, tenor: 9, jumlahMenyicil: 9, sisaHutang: 0 },
    8_888_888,
  );

  assert.deepEqual(result, {
    update: {
      jumlahPinjaman: 8_000_000,
      sisaHutang: 8_000_000,
      sisaPinjamanSebelumnya: 0,
      pinjamanBaru: 8_000_000,
      biayaAdmin: 400_000,
      tenor: 9,
      catatanTambahan: [
        'Restrukturisasi dari pinjaman #old-loan. Sisa hutang saat pengajuan: Rp 0, Pinjaman tambahan: Rp 8.000.000',
      ],
    },
    notes: [
      'Sisa hutang lama diperbarui dari Rp 888.888 menjadi Rp 0 (ada cicilan terbayar selama proses revisi)',
      'Jumlah pinjaman tambahan tetap Rp 8.000.000, total pinjaman menjadi Rp 8.000.000',
    ],
  });
});

test('an installment paid during revision lowers the total, not the additional', () => {
  const result = reconcileKoperasiRevisionAcceptance(
    { sisaPinjamanSebelumnya: 400_000, pinjamanBaru: 3_600_000, tenor: 8, additionalTenor: 6 },
    { jumlahPinjaman: 2_000_000, tenor: 10, jumlahMenyicil: 9, sisaHutang: 200_000 },
    4_000_000,
  );

  assert.equal(result?.update.jumlahPinjaman, 3_800_000);
  assert.equal(result?.update.sisaHutang, 3_800_000);
  assert.equal(result?.update.sisaPinjamanSebelumnya, 200_000);
  assert.equal(result?.update.pinjamanBaru, 3_600_000);
  assert.equal(result?.update.tenor, 7);
  assert.equal(result?.update.biayaAdmin, 200_000);
});

test('the old balance is derived from the schedule when it is not stored', () => {
  const result = reconcileKoperasiRevisionAcceptance(
    { sisaPinjamanSebelumnya: 1_000_000, pinjamanBaru: 7_000_000, tenor: 10, additionalTenor: 5 },
    // 2.400.000 - 8 x 200.000 = 800.000, with 4 installments left.
    { jumlahPinjaman: 2_400_000, tenor: 12, jumlahMenyicil: 8 },
    8_000_000,
  );

  assert.equal(result?.update.jumlahPinjaman, 7_800_000);
  assert.equal(result?.update.sisaPinjamanSebelumnya, 800_000);
  assert.equal(result?.update.pinjamanBaru, 7_000_000);
  assert.equal(result?.update.tenor, 9);
  assert.equal(result?.update.biayaAdmin, 400_000);
});

test('paying off the old loan during revision does not hand the member its last installment', () => {
  const result = reconcileKoperasiRevisionAcceptance(
    { sisaPinjamanSebelumnya: 200_000, pinjamanBaru: 3_800_000, tenor: 7, additionalTenor: 6 },
    { jumlahPinjaman: 2_000_000, tenor: 10, jumlahMenyicil: 10, sisaHutang: 0 },
    4_000_000,
  );

  assert.equal(result?.update.pinjamanBaru, 3_800_000);
  assert.equal(result?.update.jumlahPinjaman, 3_800_000);
  assert.equal(result?.update.tenor, 6);
  assert.equal(result?.update.biayaAdmin, 200_000);
});

test('accepting a revision changes nothing extra when the old balance has not moved', () => {
  const result = reconcileKoperasiRevisionAcceptance(
    { sisaPinjamanSebelumnya: 200_000, pinjamanBaru: 3_800_000, tenor: 7, additionalTenor: 6 },
    { jumlahPinjaman: 2_000_000, tenor: 10, jumlahMenyicil: 9, sisaHutang: 200_000 },
    4_000_000,
  );

  assert.equal(result, null);
});

test('a legacy restructuring without pinjamanBaru takes it from the accepted total', () => {
  const result = reconcileKoperasiRevisionAcceptance(
    // 5.000.000 accepted on a 500.000 snapshot: the additional was 4.500.000.
    { sisaPinjamanSebelumnya: 500_000, tenor: 8, additionalTenor: 6 },
    { jumlahPinjaman: 1_500_000, tenor: 6, jumlahMenyicil: 5, sisaHutang: 250_000 },
    5_000_000,
  );

  assert.equal(result?.update.pinjamanBaru, 4_500_000);
  assert.equal(result?.update.jumlahPinjaman, 4_750_000);
  assert.equal(result?.update.tenor, 7);
  assert.equal(result?.update.biayaAdmin, 300_000);
});

test('the admin fee follows the new total across a bracket', () => {
  // The accepted 4.100.000 sat in the 300.000 bracket.
  const result = reconcileKoperasiRevisionAcceptance(
    { sisaPinjamanSebelumnya: 600_000, pinjamanBaru: 3_500_000, tenor: 9, additionalTenor: 6 },
    { jumlahPinjaman: 2_000_000, tenor: 10, jumlahMenyicil: 8, sisaHutang: 400_000 },
    4_100_000,
  );

  assert.equal(result?.update.jumlahPinjaman, 3_900_000);
  assert.equal(result?.update.biayaAdmin, 200_000);
});

test('the tenor is left alone when the old loan has as many installments left', () => {
  const result = reconcileKoperasiRevisionAcceptance(
    { sisaPinjamanSebelumnya: 400_000, pinjamanBaru: 3_600_000, tenor: 8, additionalTenor: 6 },
    { jumlahPinjaman: 2_000_000, tenor: 10, jumlahMenyicil: 8, sisaHutang: 300_000 },
    4_000_000,
  );

  assert.ok(result);
  assert.equal(result.update.jumlahPinjaman, 3_900_000);
  assert.equal('tenor' in result.update, false);
});

test('status tones separate settled, rejected, and restructuring states', () => {
  assert.equal(koperasiLoanStatusTone('Disetujui dan Aktif'), 'success');
  assert.equal(koperasiLoanStatusTone('Lunas'), 'neutral');
  assert.equal(koperasiLoanStatusTone('Direvisi BAK'), 'warning');
  assert.equal(koperasiLoanStatusTone('Ditolak BAK'), 'danger');
  assert.equal(koperasiLoanStatusTone('Direstrukturisasi'), 'restructure');
  assert.equal(koperasiLoanStatusTone('Menunggu Persetujuan BAK'), 'pending');
});

test('approval tracker positions each waiting state, and settles at the end', () => {
  assert.equal(koperasiApprovalStepIndex('Menunggu Persetujuan BAK'), 0);
  assert.equal(koperasiApprovalStepIndex('Menunggu Persetujuan Wakil Rektor 2'), 1);
  assert.equal(koperasiApprovalStepIndex('Menunggu Transfer BAK'), 2);
  assert.equal(koperasiApprovalStepIndex('Disetujui dan Aktif'), 3);
  assert.equal(koperasiApprovalStepIndex('Lunas'), 3);
  // Terminal failures sit outside the happy path.
  assert.equal(koperasiApprovalStepIndex('Ditolak BAK'), -1);
});
