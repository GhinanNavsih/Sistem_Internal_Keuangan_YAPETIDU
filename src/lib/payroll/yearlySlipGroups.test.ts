import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { groupYearlySlip, yearlyDeductionGroup, yearlyEarningGroup } from './yearlySlipGroups';

const at = (period: string, jobCategory?: string) => ({ period, jobCategory });

describe('yearlyEarningGroup', () => {
  it('puts the old Excel labels in the same group as the current ones', () => {
    const pairs: [old: string, current: string][] = [
      ['Gapok', 'Gaji Pokok'],
      ['HARIAN', 'Presensi Harian'],
      ['VAKASI HARIAN', 'Vakasi Harian'],
      ["BONUS JUM'AT", 'Jumat & Libur'],
      ['LIBUR', 'Jumat & Libur'],
      ['FINGER', 'Bonus Presensi Triwulanan'],
      ['BONUS', 'Bonus Presensi Mutlak'],
      ['BPJS TK & BPJSKES', 'BPJS (Tunjangan)'],
      ['LAIN - LAIN', 'Bonus Lainnya'],
      ['TUNJANGAN INSTRUKSIONAL', 'Instruksional'],
      ['STRUKTUR SATPAM', 'Tunjangan Jabatan'],
      ['Tunjangan Jabatan', 'Struktural: Rektor'],
      ['BLANGKO', 'SPJ'],
      ['BLANGKO LEMBUR / LEMBUR SPJ', 'SPJ'],
    ];
    for (const [old, current] of pairs) {
      assert.equal(yearlyEarningGroup(old, at('2026_01')), yearlyEarningGroup(current, at('2026_11')), old);
    }
  });

  it('reads LEMBUR of a Teknisi as SPJ only before May 2026', () => {
    assert.equal(yearlyEarningGroup('LEMBUR', at('2026_04', 'TEKNISI')), 'Vakasi, SPJ & Kegiatan');
    assert.equal(yearlyEarningGroup('Lembur', at('2026-05', 'TEKNISI')), 'Lembur & Piket');
    assert.equal(yearlyEarningGroup('LEMBUR', at('2026_04', 'SATPAM')), 'Lembur & Piket');
  });

  it('keeps events out of the fixed groups even when their name starts alike', () => {
    for (const event of ['PMB Piket Muktamar NU', 'Revisi KJM 20252', 'Tambahan KJM 20252', 'THT Seminar']) {
      assert.equal(yearlyEarningGroup(event, at('2026_10')), 'Vakasi, SPJ & Kegiatan', event);
    }
  });
});

describe('yearlyDeductionGroup', () => {
  it('maps every spelling of a deduction', () => {
    assert.equal(yearlyDeductionGroup('KOP. UNIPDU REJOSO GEMILANG'), 'Koperasi UNIPDU');
    assert.equal(yearlyDeductionGroup('Iuran Wajib Kop. UNIPDU'), 'Koperasi UNIPDU');
    assert.equal(yearlyDeductionGroup('KOP ROCHMAD'), 'Koperasi Rochmad');
    assert.equal(yearlyDeductionGroup('THT'), 'Tabungan Hari Tua');
    assert.equal(yearlyDeductionGroup('TABUNGAN'), 'Tabungan');
    assert.equal(yearlyDeductionGroup('ZIZ'), 'Zakat Infaq Sodaqoh');
    assert.equal(yearlyDeductionGroup('POTONGAN BONUS PRESENSI'), 'Potongan Presensi');
    assert.equal(yearlyDeductionGroup('Potongan Gaji April'), 'Koreksi & Lain-lain');
  });
});

describe('groupYearlySlip', () => {
  it('splits the rows that merged Beras with another item', () => {
    const slip = groupYearlySlip({
      period: '2026_02',
      earnings: [
        { label: 'TUNJANGAN BERAS & LAIN LAIN', amount: 77_500 },
        { label: 'TUNJANGAN BERAS & BONUS JUMLAH BLANGKO', amount: 80_000 },
      ],
    });
    assert.deepEqual(slip.earnings, {
      Tunjangan: 120_000, 'Koreksi & Lain-lain': 17_500, 'Vakasi, SPJ & Kegiatan': 20_000,
    });
  });

  it('counts PPh 21 listed under Potongan as tax', () => {
    const slip = groupYearlySlip({
      period: '2026_09',
      earnings: [{ label: 'Gaji Pokok', amount: 1_000_000 }],
      deductions: [{ label: 'PPH 21', amount: 50_000 }, { label: 'BPJS', amount: 100_000 }],
      taxes: [{ label: 'Pajak Penghasilan PPh 21 (TER B 1%)', amount: 10_000 }],
    });
    assert.equal(slip.tax, 60_000);
    assert.equal(slip.totalDeductions, 100_000);
    assert.equal(slip.netReceived, 840_000);
  });

  it('counts pay handed over in cash as received', () => {
    const slip = groupYearlySlip({
      period: '2026_01',
      earnings: [{ label: 'HARIAN', amount: 642_500 }],
      deductions: [{ label: 'GAJI TUNAI', amount: 642_500 }],
    });
    assert.equal(slip.cashPaid, 642_500);
    assert.equal(slip.totalDeductions, 0);
    assert.equal(slip.netReceived, 642_500);
  });
});
