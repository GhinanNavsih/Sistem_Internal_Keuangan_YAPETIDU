import test from 'node:test';
import assert from 'node:assert/strict';
import {
  correctionTimeLabel,
  correctionTypeLabel,
  isFullDayCorrectionType,
  isFullDayRequestType,
  isImageProofUrl,
  isPresenceCorrectionType,
  proofUrlMetadata,
  type PresenceCorrectionRequest,
} from './presenceCorrections';
import { assertValidProofFile } from '../server/storageUpload';
import {
  isLoyalisLeaveType,
  loyalisLeaveTypeKind,
  loyalisLeaveTypeLabel,
} from './loyalisLeaveTypes';
import { loyalisHasPayableAttendance } from './loyalisPaidLeave';
import { recalculateLoyalisSummary } from './loyalisPresenceSummary';

test('dinas_luar is recognized in presenceCorrections and loyalisLeaveTypes helpers', () => {
  assert.equal(isPresenceCorrectionType('dinas_luar'), true);
  assert.equal(isFullDayCorrectionType('dinas_luar'), true);
  assert.equal(isFullDayCorrectionType('izin_resmi'), true);
  assert.equal(isFullDayCorrectionType('cuti_tahunan'), false);
  assert.equal(isFullDayCorrectionType('both'), false);

  assert.equal(isFullDayRequestType('dinas_luar'), true);
  assert.equal(isFullDayRequestType('cuti_tahunan'), true);
  assert.equal(isFullDayRequestType('tap_in'), false);

  assert.equal(correctionTypeLabel('dinas_luar'), 'Surat Tugas / Dinas Luar');
  assert.equal(
    correctionTimeLabel({ type: 'dinas_luar' } as PresenceCorrectionRequest),
    '07:30 — 14:00 (Hari Penuh)',
  );

  assert.equal(isLoyalisLeaveType('dinas_luar'), true);
  assert.equal(loyalisLeaveTypeLabel('dinas_luar'), 'Surat Tugas / Dinas Luar');
  assert.equal(loyalisLeaveTypeKind('dinas_luar'), 'correction');
});

test('DINAS LUAR daily logs count toward summary on working days and payable attendance', () => {
  const summary = recalculateLoyalisSummary(
    [
      {
        Tanggal: '02-11-2026',
        'Jam kerja': 'DINAS LUAR',
        'Scan masuk': '07:30',
        'Scan pulang': '14:00',
      },
      {
        Tanggal: '06-11-2026',
        'Jam kerja': 'DINAS LUAR',
        'Scan masuk': '07:30',
        'Scan pulang': '14:00',
      },
    ],
    6.5,
    (tanggal) => tanggal === '06-11-2026',
  );

  assert.equal(summary.minutes, 390);
  assert.equal(summary.activeDaysCount, 1);
  assert.equal(summary.absentDaysCount, 0);
  assert.equal(summary.dailyLogs[0].duration, 390);
  assert.equal(summary.dailyLogs[1].duration, 0);

  assert.equal(
    loyalisHasPayableAttendance(
      {
        minutes: 390,
        absenceMinutes: 0,
        dailyLogs: [
          {
            Tanggal: '02-11-2026',
            'Jam kerja': 'DINAS LUAR',
            'Scan masuk': '07:30',
            'Scan pulang': '14:00',
          },
        ],
      },
      '2026-11-02',
    ),
    true,
  );
  assert.equal(
    loyalisHasPayableAttendance(
      {
        minutes: 0,
        absenceMinutes: 390,
        dailyLogs: [
          {
            Tanggal: '03-11-2026',
            'Jam kerja': 'TIDAK HADIR',
            'Scan masuk': '',
            'Scan pulang': '',
          },
        ],
      },
      '2026-11-03',
    ),
    false,
  );
});

test('isImageProofUrl and proofUrlMetadata classify images, PDFs, text, and other proof attachments', () => {
  assert.equal(isImageProofUrl('https://firebasestorage.googleapis.com/v0/b/app/o/presence_corrections%2Fe1%2F1_surat.png?alt=media&token=abc'), true);
  assert.equal(isImageProofUrl('https://firebasestorage.googleapis.com/v0/b/app/o/presence_corrections%2Fe1%2F1_surat.WEBP?alt=media&token=abc'), true);
  assert.equal(isImageProofUrl('https://firebasestorage.googleapis.com/v0/b/app/o/presence_corrections%2Fe1%2F1_surat.pdf?alt=media&token=abc'), false);
  assert.equal(isImageProofUrl('https://firebasestorage.googleapis.com/v0/b/app/o/presence_corrections%2Fe1%2F1_surat.docx?alt=media&token=abc'), false);
  assert.equal(isImageProofUrl('https://firebasestorage.googleapis.com/v0/b/app/o/presence_corrections%2Fe1%2F1_laporan.xlsx?alt=media&token=abc'), false);

  assert.deepEqual(
    proofUrlMetadata(
      'https://firebasestorage.googleapis.com/v0/b/app/o/presence_corrections%2Fe1%2F1796196000000_Surat_Tugas_Bandung.pdf?alt=media&token=abc',
    ),
    { kind: 'pdf', fileName: 'Surat_Tugas_Bandung.pdf', extension: 'pdf' },
  );
  assert.deepEqual(
    proofUrlMetadata(
      'https://firebasestorage.googleapis.com/v0/b/app/o/presence_corrections%2Fe1%2F1796196000000_Surat_Tugas.docx?alt=media&token=abc',
    ),
    { kind: 'other', fileName: 'Surat_Tugas.docx', extension: 'docx' },
  );
  assert.deepEqual(
    proofUrlMetadata(
      'https://firebasestorage.googleapis.com/v0/b/app/o/presence_corrections%2Fe1%2F1796196000000_catatan.txt?alt=media&token=abc',
    ),
    { kind: 'text', fileName: 'catatan.txt', extension: 'txt' },
  );
});

test('assertValidProofFile allows all file types when allowAnyFile is enabled while keeping defaults strict', () => {
  const maxBytes = 5 * 1024 * 1024;
  const docxFile = new File(['surat tugas'], 'surat-tugas.docx', {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
  const pdfFile = new File(['%PDF-1.4'], 'surat-tugas.pdf', { type: 'application/pdf' });
  const zipFile = new File(['PK\x03\x04'], 'lampiran.zip', { type: 'application/zip' });
  const untypedFile = new File(['plain'], 'tanpa-ekstensi', { type: '' });

  assert.doesNotThrow(() => assertValidProofFile(docxFile, maxBytes, { allowAnyFile: true }));
  assert.doesNotThrow(() => assertValidProofFile(pdfFile, maxBytes, { allowAnyFile: true }));
  assert.doesNotThrow(() => assertValidProofFile(zipFile, maxBytes, { allowAnyFile: true }));
  assert.doesNotThrow(() => assertValidProofFile(untypedFile, maxBytes, { allowAnyFile: true }));

  const emptyFile = new File([], 'kosong.txt', { type: 'text/plain' });
  assert.throws(() => assertValidProofFile(emptyFile, maxBytes, { allowAnyFile: true }), /Ukuran berkas/);

  const tooLarge = new File([new Uint8Array(maxBytes + 1)], 'besar.bin', { type: 'application/octet-stream' });
  assert.throws(() => assertValidProofFile(tooLarge, maxBytes, { allowAnyFile: true }), /Ukuran berkas/);

  // Existing callers without allowAnyFile remain restricted to images (or images + PDF).
  assert.throws(() => assertValidProofFile(pdfFile, maxBytes), /Berkas harus berupa gambar\./);
  assert.throws(() => assertValidProofFile(docxFile, maxBytes, { allowPdf: true }), /gambar atau PDF/);
});
