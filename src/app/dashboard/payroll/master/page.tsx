"use client";

import React, { useState, useEffect, useRef } from 'react';
import { FloatingSnackbar } from '@/components/ui/floating-snackbar';
import Link from 'next/link';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Save,
  ArrowLeft,
  Loader2,
  AlertCircle,
  CheckCircle2,
  History,
  FileSpreadsheet,
  Users,
} from 'lucide-react';
import { doc, writeBatch, serverTimestamp } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useAuth } from '@/lib/AuthContext';
import { canVerifyPayroll } from '@/lib/payroll/roles';
import {
  useMatrixActiveVersion,
  useMatrixGradeCodes,
  useMatrixRows,
  usePayrollCacheInvalidation,
} from '@/lib/queries/hooks';
import { isVersionedGroupSettled } from '@/lib/queries/status';

/** Stable empty array so an absent grade-code read does not remount the table. */
const EMPTY_GRADES: string[] = [];

/** Which matrix collection each tab saves into, for post-save invalidation. */
const MATRIX_COLLECTION_BY_TAB = {
  blue_collar: 'SalaryMatrix',
  white_collar: 'SalaryMatrix_WhiteCollar',
  functional: 'SalaryMatrix_Functional',
  kepangkatan: 'SalaryMatrix_Kepangkatan',
  excess_attendance: 'SalaryMatrix_ExcessAttendance',
} as const;

interface SalaryRow {
  id: string;
  tahun: number;
  bulan: number;
  salaries: Record<string, number>;
}

interface FunctionalRow {
  id: string;
  education_level: string;
  base_value: number;
  functional_tiers: Record<string, number>;
}

function normalizeFunctionalEducationLevel(value: unknown): string {
  return String(value ?? '').trim();
}

function prepareFunctionalRowsForSave(rows: FunctionalRow[]): FunctionalRow[] {
  const normalizedRows = rows.map(row => ({
    ...row,
    education_level: normalizeFunctionalEducationLevel(row.education_level),
  }));
  const seenLabels = new Set<string>();

  for (const row of normalizedRows) {
    if (!row.education_level) {
      throw new Error('Tingkat Pendidikan pada matriks fungsional wajib diisi.');
    }

    const labelKey = row.education_level.toLocaleLowerCase();
    if (seenLabels.has(labelKey)) {
      throw new Error(`Tingkat Pendidikan "${row.education_level}" tidak boleh duplikat.`);
    }
    seenLabels.add(labelKey);
  }

  return normalizedRows;
}

interface KepangkatanRow {
  id: string;
  credit_score: number;
  designation: string;
  allowance: number;
}

const EXCESS_ATTENDANCE_DEGREES = ['D2', 'D3', 'D4', 'S1', 'S2', 'S3'] as const;
const EXCESS_ATTENDANCE_FIELDS = ['Administrasi', 'Sosial', 'Eksakta', 'Kesehatan'] as const;
type ExcessAttendanceField = (typeof EXCESS_ATTENDANCE_FIELDS)[number];

interface ExcessAttendanceRateRow {
  id: string;
  education_level: string;
  rates: Record<ExcessAttendanceField, number>;
}

const DEFAULT_EXCESS_ATTENDANCE_ROWS: ExcessAttendanceRateRow[] = [
  {
    id: 'D2',
    education_level: 'D2',
    rates: { Administrasi: 20000, Sosial: 20000, Eksakta: 20000, Kesehatan: 20000 },
  },
  {
    id: 'D3',
    education_level: 'D3',
    rates: { Administrasi: 20000, Sosial: 20000, Eksakta: 20000, Kesehatan: 20000 },
  },
  {
    id: 'D4',
    education_level: 'D4',
    rates: { Administrasi: 20000, Sosial: 20000, Eksakta: 20000, Kesehatan: 20000 },
  },
  {
    id: 'S1',
    education_level: 'S1',
    rates: { Administrasi: 20000, Sosial: 20000, Eksakta: 20000, Kesehatan: 20000 },
  },
  {
    id: 'S2',
    education_level: 'S2',
    rates: { Administrasi: 20000, Sosial: 20000, Eksakta: 35000, Kesehatan: 37500 },
  },
  {
    id: 'S3',
    education_level: 'S3',
    rates: { Administrasi: 20000, Sosial: 35000, Eksakta: 50000, Kesehatan: 50000 },
  },
];

function cloneDefaultExcessAttendanceRows(): ExcessAttendanceRateRow[] {
  return DEFAULT_EXCESS_ATTENDANCE_ROWS.map(row => ({
    ...row,
    rates: { ...row.rates },
  }));
}

export default function SalaryMasterPage() {
  const { profile, activeProfile } = useAuth();
  const canEdit = canVerifyPayroll((activeProfile || profile)?.role);
  const [saving, setSaving] = useState(false);
  const isSavingRef = useRef(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [selectedTab, setSelectedTab] = useState<'blue_collar' | 'white_collar' | 'functional' | 'kepangkatan' | 'excess_attendance'>('blue_collar');

  // Server state comes from the shared query cache; each matrix resolves its
  // active version first, then that version's grade codes and rows. These are
  // the same cache entries the dashboard context uses, so revisiting this page
  // within the reference-data window costs no Firestore reads.
  const blueVersionQuery = useMatrixActiveVersion('SalaryMatrix');
  const whiteVersionQuery = useMatrixActiveVersion('SalaryMatrix_WhiteCollar');
  const functionalVersionQuery = useMatrixActiveVersion('SalaryMatrix_Functional');
  const kepangkatanVersionQuery = useMatrixActiveVersion('SalaryMatrix_Kepangkatan');
  const excessAttendanceVersionQuery = useMatrixActiveVersion('SalaryMatrix_ExcessAttendance');

  const activeVersion = blueVersionQuery.data ?? '';
  const whiteCollarVersion = whiteVersionQuery.data ?? '';
  const functionalVersion = functionalVersionQuery.data ?? '';
  const kepangkatanVersion = kepangkatanVersionQuery.data ?? '';
  const excessAttendanceVersion = excessAttendanceVersionQuery.data ?? '2026_v1';

  const blueRowsQuery = useMatrixRows<SalaryRow>('SalaryMatrix', blueVersionQuery.data);
  const whiteRowsQuery = useMatrixRows<SalaryRow>('SalaryMatrix_WhiteCollar', whiteVersionQuery.data);
  const functionalRowsQuery = useMatrixRows<FunctionalRow>('SalaryMatrix_Functional', functionalVersionQuery.data);
  const kepangkatanRowsQuery = useMatrixRows<KepangkatanRow>('SalaryMatrix_Kepangkatan', kepangkatanVersionQuery.data);
  const excessAttendanceRowsQuery = useMatrixRows<ExcessAttendanceRateRow>(
    'SalaryMatrix_ExcessAttendance',
    excessAttendanceVersionQuery.data,
  );

  const gradeCodesQuery = useMatrixGradeCodes('SalaryMatrix', blueVersionQuery.data);
  const whiteGradeCodesQuery = useMatrixGradeCodes('SalaryMatrix_WhiteCollar', whiteVersionQuery.data);

  const gradeCodes = gradeCodesQuery.data ?? EMPTY_GRADES;
  const whiteCollarGrades = whiteGradeCodesQuery.data ?? EMPTY_GRADES;

  const { invalidateSalaryMatrix } = usePayrollCacheInvalidation();

  // Rows are edited in place before being saved as a batch, so the cached
  // server copy seeds a local working copy rather than being rendered directly.
  const [rows, setRows] = useState<SalaryRow[]>([]);
  const [whiteCollarRows, setWhiteCollarRows] = useState<SalaryRow[]>([]);
  const [functionalRows, setFunctionalRows] = useState<FunctionalRow[]>([]);
  const [kepangkatanRows, setKepangkatanRows] = useState<KepangkatanRow[]>([]);
  const [excessAttendanceRows, setExcessAttendanceRows] = useState<ExcessAttendanceRateRow[]>([]);

  // Once the user has typed into the grid, refetched server data must not
  // overwrite the working copy — a background refetch mid-edit would otherwise
  // silently discard unsaved salary changes. Cleared on a successful save so
  // the post-save refetch re-seeds from Firestore.
  const hasUnsavedEdits = useRef(false);

  useEffect(() => {
    if (!blueRowsQuery.data || hasUnsavedEdits.current) return;
    setRows([...blueRowsQuery.data].sort((a, b) => a.tahun - b.tahun));
  }, [blueRowsQuery.data]);

  useEffect(() => {
    if (!whiteRowsQuery.data || hasUnsavedEdits.current) return;
    setWhiteCollarRows([...whiteRowsQuery.data].sort((a, b) => a.tahun - b.tahun));
  }, [whiteRowsQuery.data]);

  useEffect(() => {
    if (!functionalRowsQuery.data || hasUnsavedEdits.current) return;
    setFunctionalRows(
      [...functionalRowsQuery.data].sort((a, b) => a.education_level.localeCompare(b.education_level)),
    );
  }, [functionalRowsQuery.data]);

  useEffect(() => {
    if (!kepangkatanRowsQuery.data || hasUnsavedEdits.current) return;
    setKepangkatanRows([...kepangkatanRowsQuery.data].sort((a, b) => a.credit_score - b.credit_score));
  }, [kepangkatanRowsQuery.data]);

  useEffect(() => {
    if (excessAttendanceRowsQuery.data === undefined || hasUnsavedEdits.current) return;
    const sourceRows = excessAttendanceRowsQuery.data.length > 0
      ? excessAttendanceRowsQuery.data
      : cloneDefaultExcessAttendanceRows();
    setExcessAttendanceRows(
      sourceRows
        .map(row => ({ ...row, rates: { ...row.rates } }))
        .sort((a, b) => EXCESS_ATTENDANCE_DEGREES.indexOf(a.education_level as typeof EXCESS_ATTENDANCE_DEGREES[number]) - EXCESS_ATTENDANCE_DEGREES.indexOf(b.education_level as typeof EXCESS_ATTENDANCE_DEGREES[number])),
    );
  }, [excessAttendanceRowsQuery.data]);

  const loading = !(
    isVersionedGroupSettled(blueVersionQuery, blueRowsQuery, gradeCodesQuery) &&
    isVersionedGroupSettled(whiteVersionQuery, whiteRowsQuery, whiteGradeCodesQuery) &&
    isVersionedGroupSettled(functionalVersionQuery, functionalRowsQuery) &&
    isVersionedGroupSettled(kepangkatanVersionQuery, kepangkatanRowsQuery) &&
    isVersionedGroupSettled(excessAttendanceVersionQuery, excessAttendanceRowsQuery)
  );

  const handleSalaryChange = (tahun: number, grade: string, value: string) => {
    const numValue = parseInt(value.replace(/[^0-9]/g, '')) || 0;
    hasUnsavedEdits.current = true;
    if (selectedTab === 'white_collar') {
      setWhiteCollarRows(prev => prev.map(row => {
        if (row.tahun === tahun) {
          return {
            ...row,
            salaries: {
              ...row.salaries,
              [grade]: numValue
            }
          };
        }
        return row;
      }));
    } else if (selectedTab === 'blue_collar') {
      setRows(prev => prev.map(row => {
        if (row.tahun === tahun) {
          return {
            ...row,
            salaries: {
              ...row.salaries,
              [grade]: numValue
            }
          };
        }
        return row;
      }));
    }
  };

  const handleFunctionalChange = (id: string, field: 'base' | string, value: string) => {
    const numValue = parseInt(value.replace(/[^0-9]/g, '')) || 0;
    hasUnsavedEdits.current = true;
    setFunctionalRows(prev => prev.map(row => {
      if (row.id === id) {
        if (field === 'base') {
          return { ...row, base_value: numValue };
        } else {
          return {
            ...row,
            functional_tiers: {
              ...row.functional_tiers,
              [field]: numValue
            }
          };
        }
      }
      return row;
    }));
  };

  const handleFunctionalEducationLevelChange = (id: string, value: string) => {
    hasUnsavedEdits.current = true;
    setFunctionalRows(prev => prev.map(row => (
      row.id === id
        ? { ...row, education_level: value }
        : row
    )));
  };

  const handleKepangkatanChange = (id: string, value: string) => {
    const numValue = parseInt(value.replace(/[^0-9]/g, '')) || 0;
    hasUnsavedEdits.current = true;
    setKepangkatanRows(prev => prev.map(row => {
      if (row.id === id) {
        return { ...row, allowance: numValue };
      }
      return row;
    }));
  };

  const handleExcessAttendanceChange = (id: string, field: ExcessAttendanceField, value: string) => {
    const numValue = parseInt(value.replace(/[^0-9]/g, '')) || 0;
    hasUnsavedEdits.current = true;
    setExcessAttendanceRows(prev => prev.map(row => {
      if (row.id === id) {
        return {
          ...row,
          rates: {
            ...row.rates,
            [field]: numValue,
          },
        };
      }
      return row;
    }));
  };

  const saveChanges = async () => {
    if (!canEdit || isSavingRef.current) return;
    try {
      isSavingRef.current = true;
      setSaving(true);
      setMessage(null);
      const batch = writeBatch(db);

      if (selectedTab === 'white_collar') {
        // Save white collar rows
        whiteCollarRows.forEach(row => {
          const rowRef = doc(db, 'SalaryMatrix_WhiteCollar', whiteCollarVersion, 'rows', row.id);
          batch.update(rowRef, {
            salaries: row.salaries,
            updatedAt: serverTimestamp()
          });
        });
        const metaRef = doc(db, 'SalaryMatrix_WhiteCollar', whiteCollarVersion);
        batch.update(metaRef, {
          'metadata.updatedAt': serverTimestamp(),
        });
      } else if (selectedTab === 'blue_collar') {
        // Save blue collar rows
        rows.forEach(row => {
          const rowRef = doc(db, 'SalaryMatrix', activeVersion, 'rows', row.id);
          batch.update(rowRef, {
            salaries: row.salaries,
            updatedAt: serverTimestamp()
          });
        });
        const metaRef = doc(db, 'SalaryMatrix', activeVersion);
        batch.update(metaRef, {
          'metadata.updatedAt': serverTimestamp(),
        });
      } else if (selectedTab === 'functional') {
        // Save functional allowance rows
        const rowsToSave = prepareFunctionalRowsForSave(functionalRows);
        rowsToSave.forEach(row => {
          const rowRef = doc(db, 'SalaryMatrix_Functional', functionalVersion, 'rows', row.id);
          batch.update(rowRef, {
            education_level: row.education_level,
            base_value: row.base_value,
            functional_tiers: row.functional_tiers,
            updatedAt: serverTimestamp()
          });
        });
        const metaRef = doc(db, 'SalaryMatrix_Functional', functionalVersion);
        batch.update(metaRef, {
          'metadata.updatedAt': serverTimestamp(),
        });
      } else if (selectedTab === 'kepangkatan') {
        // Save Kepangkatan allowance rows
        kepangkatanRows.forEach(row => {
          const rowRef = doc(db, 'SalaryMatrix_Kepangkatan', kepangkatanVersion, 'rows', row.id);
          batch.update(rowRef, {
            allowance: row.allowance,
            updatedAt: serverTimestamp()
          });
        });
        const metaRef = doc(db, 'SalaryMatrix_Kepangkatan', kepangkatanVersion);
        batch.update(metaRef, {
          'metadata.updatedAt': serverTimestamp(),
        });
      } else if (selectedTab === 'excess_attendance') {
        // The first save also creates the new matrix collection/version when
        // only the built-in defaults have been displayed so far.
        const configRef = doc(db, 'SalaryMatrix_ExcessAttendance', '_config');
        batch.set(configRef, {
          activeVersion: excessAttendanceVersion,
          updatedAt: serverTimestamp(),
        }, { merge: true });

        const versionDocRef = doc(db, 'SalaryMatrix_ExcessAttendance', excessAttendanceVersion);
        batch.set(versionDocRef, {
          metadata: {
            name: 'Excess Lecturing Attendance Rate Matrix',
            description: 'Rate per recognized excess lecturing attendance based on education level and field.',
            version: excessAttendanceVersion,
            isActive: true,
            updatedAt: serverTimestamp(),
          },
        }, { merge: true });

        excessAttendanceRows.forEach(row => {
          const rowRef = doc(
            db,
            'SalaryMatrix_ExcessAttendance',
            excessAttendanceVersion,
            'rows',
            row.id,
          );
          batch.set(rowRef, {
            education_level: row.education_level,
            rates: row.rates,
            isActive: true,
            updatedAt: serverTimestamp(),
          }, { merge: true });
        });
      }

      await batch.commit();

      // Edits are now in Firestore, so the refetch below is free to re-seed the
      // working copy.
      hasUnsavedEdits.current = false;

      // These figures feed every payslip calculation, so drop the cached copy
      // rather than letting the reference-data window serve the pre-edit
      // matrix to the payroll pages.
      await invalidateSalaryMatrix(MATRIX_COLLECTION_BY_TAB[selectedTab]);

      setMessage({ type: 'success', text: 'Perubahan berhasil disimpan!' });
    } catch (error) {
      console.error("Error saving changes:", error);
      setMessage({
        type: 'error',
        text: error instanceof Error ? error.message : 'Gagal menyimpan perubahan. Silakan coba lagi.',
      });
    } finally {
      isSavingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-indigo-50/80 to-slate-100 p-4 sm:p-8 font-sans selection:bg-indigo-100 relative overflow-hidden text-slate-800">
      {/* Subtle decorative blobs */}
      <div className="absolute top-0 right-0 w-[600px] h-[600px] rounded-full bg-indigo-100/40 blur-[120px] pointer-events-none" />
      <div className="absolute bottom-0 left-0 w-[500px] h-[500px] rounded-full bg-purple-100/30 blur-[100px] pointer-events-none" />
      <div className="max-w-[1400px] mx-auto relative z-10">
        {/* Header */}
        <div className="flex flex-col items-start gap-4 sm:flex-row sm:justify-between sm:items-center mb-8">
          <div className="flex items-center gap-4">
            <Link href="/dashboard/payroll">
              <Button variant="ghost" size="icon" className="rounded-full bg-white shadow-sm border border-slate-200 hover:bg-slate-50">
                <ArrowLeft className="w-5 h-5 text-slate-600" />
              </Button>
            </Link>
            <div>
              <h1 className="text-3xl font-bold tracking-tight flex items-center gap-2">
                <FileSpreadsheet className="w-6 h-6 text-indigo-500" />
                Master Data Gaji Pokok
              </h1>
              <p className="text-slate-500 text-sm">{canEdit ? 'Kelola' : 'Lihat'} matriks gaji, tunjangan, dan rate Kelebihan Jam Mengajar</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <FloatingSnackbar message={message} />
            <Button variant="outline" className="rounded-xl bg-white border-slate-200 shadow-sm">
              <History className="w-4 h-4 mr-2" /> Riwayat
            </Button>
            {canEdit && <Button
              onClick={saveChanges} 
              disabled={saving || loading}
              className="rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white shadow-md shadow-indigo-200 px-6 transition-all"
            >
              {saving ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Save className="w-4 h-4 mr-2" />}
              Simpan Perubahan
            </Button>}
          </div>
        </div>

        {/* Segment Tabs Control */}
        <div className="flex items-center mb-6">
          <div className="flex flex-nowrap max-w-full overflow-x-auto bg-slate-100 p-1 rounded-2xl border border-slate-200/40 shadow-inner gap-1">
            <button
              onClick={() => setSelectedTab('blue_collar')}
              className={`flex shrink-0 items-center gap-2 px-5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold whitespace-nowrap transition-all duration-200 cursor-pointer ${
                selectedTab === 'blue_collar'
                  ? 'bg-white text-indigo-600 shadow-sm border border-slate-200/20'
                  : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              <FileSpreadsheet className="w-4 h-4" />
              Pegawai Lapangan (Blue Collar)
            </button>
            <button
              onClick={() => setSelectedTab('white_collar')}
              className={`flex shrink-0 items-center gap-2 px-5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold whitespace-nowrap transition-all duration-200 cursor-pointer ${
                selectedTab === 'white_collar'
                  ? 'bg-white text-indigo-600 shadow-sm border border-slate-200/20'
                  : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              <Users className="w-4 h-4" />
              Pegawai Kantor (White Collar)
            </button>
            <button
              onClick={() => setSelectedTab('functional')}
              className={`flex shrink-0 items-center gap-2 px-5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold whitespace-nowrap transition-all duration-200 cursor-pointer ${
                selectedTab === 'functional'
                  ? 'bg-white text-indigo-600 shadow-sm border border-slate-200/20'
                  : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              <FileSpreadsheet className="w-4 h-4" />
              Tunjangan Fungsional (Staf)
            </button>
            <button
              onClick={() => setSelectedTab('kepangkatan')}
              className={`flex shrink-0 items-center gap-2 px-5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold whitespace-nowrap transition-all duration-200 cursor-pointer ${
                selectedTab === 'kepangkatan'
                  ? 'bg-white text-indigo-600 shadow-sm border border-slate-200/20'
                  : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              <FileSpreadsheet className="w-4 h-4" />
              Tunjangan Kepangkatan
            </button>
            <button
              onClick={() => setSelectedTab('excess_attendance')}
              className={`flex shrink-0 items-center gap-2 px-5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold whitespace-nowrap transition-all duration-200 cursor-pointer ${
                selectedTab === 'excess_attendance'
                  ? 'bg-white text-indigo-600 shadow-sm border border-slate-200/20'
                  : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              <FileSpreadsheet className="w-4 h-4" />
              Rate Kelebihan Jam Mengajar
            </button>
          </div>
        </div>

        {/* Main Content */}
        <Card className="bg-white rounded-[24px] shadow-[0_8px_40px_-12px_rgba(0,0,0,0.1)] border-none overflow-hidden border border-slate-100">
          {(() => {
            if (selectedTab === 'excess_attendance') {
              return (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader className="bg-slate-50/50 sticky top-0 z-10 backdrop-blur-sm">
                      <TableRow className="border-slate-100">
                        <TableHead className="w-56 font-semibold text-slate-900 bg-slate-50/80 pl-8 align-middle border-r border-slate-100 text-left min-w-[200px]">
                          Tingkat Pendidikan
                        </TableHead>
                        <TableHead colSpan={EXCESS_ATTENDANCE_FIELDS.length} className="font-bold text-center text-indigo-900 bg-indigo-50 border-b border-slate-200 py-2.5 text-xs uppercase tracking-wider">
                          Rate Kelebihan Jam Mengajar per Kehadiran Diakui (Rp)
                        </TableHead>
                      </TableRow>
                      <TableRow className="border-slate-100">
                        {EXCESS_ATTENDANCE_FIELDS.map(field => (
                          <TableHead key={field} className="min-w-[150px] font-bold text-center text-slate-600 bg-slate-50/80 py-2 text-xs border-b border-slate-100">
                            {field}
                          </TableHead>
                        ))}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {loading ? (
                        <TableRow>
                          <TableCell colSpan={EXCESS_ATTENDANCE_FIELDS.length + 1} className="h-64 text-center">
                            <div className="flex flex-col items-center gap-3 text-slate-400">
                              <Loader2 className="w-8 h-8 animate-spin text-indigo-500" />
                              <p className="animate-pulse">Memuat rate Kelebihan Jam Mengajar...</p>
                            </div>
                          </TableCell>
                        </TableRow>
                      ) : excessAttendanceRows.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={EXCESS_ATTENDANCE_FIELDS.length + 1} className="h-64 text-center text-slate-400">
                            <Users className="w-8 h-8 mx-auto mb-2 opacity-30" />
                            Tidak ada rate Kelebihan Jam Mengajar untuk ditampilkan.
                          </TableCell>
                        </TableRow>
                      ) : excessAttendanceRows.map(row => (
                        <TableRow key={row.id} className="hover:bg-slate-50/30 transition-colors border-slate-50">
                          <TableCell className="font-bold text-slate-700 pl-8 text-left border-r border-slate-100 bg-slate-50/10 min-w-[200px]">
                            {row.education_level}
                          </TableCell>
                          {EXCESS_ATTENDANCE_FIELDS.map(field => (
                            <TableCell key={field} className="p-2 min-w-[150px]">
                              <div className="flex items-center h-9 rounded-lg bg-white border border-slate-200 px-2.5 focus-within:border-indigo-400 focus-within:ring-1 focus-within:ring-indigo-200 transition-all">
                                <span className="text-xs font-semibold text-slate-400 mr-1 select-none">Rp</span>
                                <Input
                                  readOnly={!canEdit}
                                  type="text"
                                  value={row.rates[field]?.toLocaleString('id-ID') || '0'}
                                  onChange={e => handleExcessAttendanceChange(row.id, field, e.target.value)}
                                  className="text-right font-semibold border-none p-0 h-full outline-none focus:outline-none focus:ring-0 focus:border-none tabular-nums text-slate-900 font-sans"
                                />
                              </div>
                            </TableCell>
                          ))}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              );
            }

            if (selectedTab === 'functional') {
              return (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader className="bg-slate-50/50 sticky top-0 z-10 backdrop-blur-sm">
                      <TableRow className="border-slate-100">
                        <TableHead rowSpan={2} className="w-56 font-semibold text-slate-900 bg-slate-50/80 pl-8 align-middle border-r border-slate-100 text-left min-w-[200px]">
                          Tingkat Pendidikan
                        </TableHead>
                        <TableHead rowSpan={2} className="w-28 font-semibold text-slate-900 bg-slate-50/80 align-middle border-r border-slate-100 text-center min-w-[120px]">
                          Base Value
                        </TableHead>
                        <TableHead colSpan={16} className="font-bold text-center text-indigo-900 bg-indigo-50 border-b border-slate-200 py-2.5 text-xs uppercase tracking-wider">
                          Kewajiban Jam Mengajar / Beban Kerja (Pelayanan)
                        </TableHead>
                      </TableRow>
                      <TableRow className="border-slate-100">
                        {Array.from({ length: 16 }, (_, idx) => idx + 1).map((idx) => (
                          <TableHead key={idx} className="min-w-[100px] font-bold text-center text-slate-600 bg-slate-50/80 py-2 text-xs border-b border-slate-100">
                            Beban {idx}
                          </TableHead>
                        ))}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {loading ? (
                        <TableRow>
                          <TableCell colSpan={18} className="h-64 text-center">
                            <div className="flex flex-col items-center gap-3 text-slate-400">
                              <Loader2 className="w-8 h-8 animate-spin text-indigo-500" />
                              <p className="animate-pulse">Memuat matriks fungsional...</p>
                            </div>
                          </TableCell>
                        </TableRow>
                      ) : functionalRows.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={18} className="h-64 text-center text-slate-400">
                            <Users className="w-8 h-8 mx-auto mb-2 opacity-30" />
                            Tidak ada data fungsional untuk ditampilkan.
                          </TableCell>
                        </TableRow>
                      ) : functionalRows.map((row) => (
                        <TableRow key={row.id} className="hover:bg-slate-50/30 transition-colors border-slate-50">
                          <TableCell className="p-2 pl-8 border-r border-slate-100 bg-slate-50/10 min-w-[240px]">
                            <Input
                              readOnly={!canEdit}
                              type="text"
                              value={row.education_level || ''}
                              onChange={(e) => handleFunctionalEducationLevelChange(row.id, e.target.value)}
                              aria-label={`Tingkat Pendidikan ${row.education_level || ''}`}
                              className="text-left font-bold text-slate-700 h-9 border-slate-100 focus:border-indigo-300 focus:ring-indigo-100 rounded-lg transition-all"
                            />
                          </TableCell>
                          <TableCell className="p-2 border-r border-slate-100 min-w-[120px]">
                            <Input
                              readOnly={!canEdit}
                              type="text"
                              value={row.base_value?.toLocaleString('id-ID') || '0'}
                              onChange={(e) => handleFunctionalChange(row.id, 'base', e.target.value)}
                              className="text-center font-medium h-9 border-slate-100 focus:border-indigo-300 focus:ring-indigo-100 rounded-lg transition-all"
                            />
                          </TableCell>
                          {Array.from({ length: 16 }, (_, idx) => String(idx + 1)).map((tierCode) => (
                            <TableCell key={tierCode} className="p-2 min-w-[100px]">
                              <Input
                                readOnly={!canEdit}
                                type="text"
                                value={row.functional_tiers[tierCode]?.toLocaleString('id-ID') || '0'}
                                onChange={(e) => handleFunctionalChange(row.id, tierCode, e.target.value)}
                                className="text-center font-medium h-9 border-slate-100 focus:border-indigo-300 focus:ring-indigo-100 rounded-lg transition-all"
                              />
                            </TableCell>
                          ))}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              );
            }

            if (selectedTab === 'kepangkatan') {
              return (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader className="bg-slate-50/50 sticky top-0 z-10 backdrop-blur-sm">
                      <TableRow className="border-slate-100">
                        <TableHead className="w-48 font-semibold text-slate-900 bg-slate-50/80 pl-8 align-middle text-center">
                          Kredit Kumulatif
                        </TableHead>
                        <TableHead className="w-64 font-semibold text-slate-900 bg-slate-50/80 align-middle text-left">
                          Jabatan (Pangkat)
                        </TableHead>
                        <TableHead className="w-64 font-semibold text-slate-900 bg-slate-50/80 align-middle text-right pr-8">
                          Tunjangan Kepangkatan (Rp)
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {loading ? (
                        <TableRow>
                          <TableCell colSpan={3} className="h-64 text-center">
                            <div className="flex flex-col items-center gap-3 text-slate-400">
                              <Loader2 className="w-8 h-8 animate-spin text-indigo-500" />
                              <p className="animate-pulse">Memuat matriks kepangkatan...</p>
                            </div>
                          </TableCell>
                        </TableRow>
                      ) : kepangkatanRows.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={3} className="h-64 text-center text-slate-400">
                            <Users className="w-8 h-8 mx-auto mb-2 opacity-30" />
                            Tidak ada data kepangkatan untuk ditampilkan.
                          </TableCell>
                        </TableRow>
                      ) : kepangkatanRows.map((row) => (
                        <TableRow key={row.id} className="hover:bg-slate-50/30 transition-colors border-slate-50">
                          <TableCell className="font-bold text-slate-700 pl-8 text-center bg-slate-50/10">
                            {row.credit_score}
                          </TableCell>
                          <TableCell className="font-semibold text-slate-600 text-left">
                            {row.designation}
                          </TableCell>
                          <TableCell className="p-2 pr-8 text-right">
                            <div className="flex justify-end">
                              <div className="flex items-center h-9 rounded-lg bg-white border border-slate-200 px-2.5 focus-within:border-indigo-400 focus-within:ring-1 focus-within:ring-indigo-200 transition-all max-w-[200px]">
                                <span className="text-xs font-semibold text-slate-400 mr-1 select-none">Rp</span>
                                <Input
                                  readOnly={!canEdit}
                                  type="text"
                                  value={row.allowance?.toLocaleString('id-ID') || '0'}
                                  onChange={(e) => handleKepangkatanChange(row.id, e.target.value)}
                                  className="text-right font-semibold border-none p-0 h-full outline-none focus:outline-none focus:ring-0 focus:border-none tabular-nums text-slate-900 font-sans"
                                />
                              </div>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              );
            }

            const activeGrades = selectedTab === 'white_collar' ? whiteCollarGrades : gradeCodes;
            const activeRows = selectedTab === 'white_collar' ? whiteCollarRows : rows;
            return (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader className="bg-slate-50/50 sticky top-0 z-10 backdrop-blur-sm">
                    {selectedTab === 'white_collar' ? (
                      <>
                        <TableRow className="border-slate-100">
                          <TableHead rowSpan={2} className="w-28 font-semibold text-slate-900 bg-slate-50/80 pl-8 align-middle border-r border-slate-100 text-center">
                            Masa Kerja (Thn)
                          </TableHead>
                          <TableHead rowSpan={2} className="w-24 font-semibold text-slate-900 bg-slate-50/80 align-middle border-r border-slate-100 text-center">
                            Bulan
                          </TableHead>
                          <TableHead colSpan={6} className="font-bold text-center text-indigo-900 bg-indigo-50 border-b border-r border-slate-200 py-2.5 text-xs uppercase tracking-wider">
                            Level 1 ( SLTP,SLTA,D1,D2 )
                          </TableHead>
                          <TableHead colSpan={6} className="font-bold text-center text-sky-900 bg-sky-50 border-b border-r border-slate-200 py-2.5 text-xs uppercase tracking-wider">
                            level 2 ( D3 ,D4,S1 )
                          </TableHead>
                          <TableHead colSpan={18} className="font-bold text-center text-violet-900 bg-violet-50 border-b border-slate-200 py-2.5 text-xs uppercase tracking-wider">
                            level 3,4,5 ( S2 ,S3 )
                          </TableHead>
                        </TableRow>
                        <TableRow className="border-slate-100">
                          {activeGrades.map((code, idx) => (
                            <TableHead
                              key={code}
                              className={`min-w-[110px] font-bold text-center text-slate-600 bg-slate-50/80 py-2 text-xs border-b border-slate-100 ${
                                idx === 5 || idx === 11 ? 'border-r border-slate-200' : ''
                              }`}
                            >
                              Gol. {code}
                            </TableHead>
                          ))}
                        </TableRow>
                      </>
                    ) : (
                      <TableRow className="border-slate-100">
                        <TableHead className="w-28 font-semibold text-slate-900 bg-slate-50/80 pl-8">Masa Kerja (Thn)</TableHead>
                        <TableHead className="w-24 font-semibold text-slate-900 bg-slate-50/80">Bulan</TableHead>
                        {activeGrades.map(code => (
                          <TableHead key={code} className="min-w-[120px] font-bold text-center text-indigo-600 bg-slate-50/80">
                            Gol. {code}
                          </TableHead>
                        ))}
                      </TableRow>
                    )}
                  </TableHeader>
                  <TableBody>
                    {loading ? (
                      <TableRow>
                        <TableCell colSpan={activeGrades.length + 2} className="h-64 text-center">
                          <div className="flex flex-col items-center gap-3 text-slate-400">
                            <Loader2 className="w-8 h-8 animate-spin text-indigo-500" />
                            <p className="animate-pulse">Memuat matriks gaji...</p>
                          </div>
                        </TableCell>
                      </TableRow>
                    ) : activeRows.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={activeGrades.length + 2} className="h-64 text-center text-slate-400">
                          <Users className="w-8 h-8 mx-auto mb-2 opacity-30" />
                          Tidak ada data gaji untuk ditampilkan.
                        </TableCell>
                      </TableRow>
                    ) : activeRows.map((row) => (
                      <TableRow key={row.id} className="hover:bg-slate-50/30 transition-colors border-slate-50">
                        <TableCell className="font-bold text-slate-700 pl-8 text-center border-r border-slate-100 bg-slate-50/10">{row.tahun}</TableCell>
                        <TableCell className="text-slate-500 font-medium text-center border-r border-slate-100 bg-slate-50/10">{row.bulan}</TableCell>
                        {activeGrades.map((code, idx) => (
                          <TableCell
                            key={code}
                            className={`p-2 ${
                              selectedTab === 'white_collar' && (idx === 5 || idx === 11)
                                ? 'border-r border-slate-200'
                                : ''
                            }`}
                          >
                            <Input
                              readOnly={!canEdit}
                              type="text"
                              value={row.salaries[code]?.toLocaleString('id-ID') || '0'}
                              onChange={(e) => handleSalaryChange(row.tahun, code, e.target.value)}
                              className="text-center font-medium h-9 border-slate-100 focus:border-indigo-300 focus:ring-indigo-100 rounded-lg transition-all"
                            />
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            );
          })()}
        </Card>
      </div>
    </div>
  );
}
