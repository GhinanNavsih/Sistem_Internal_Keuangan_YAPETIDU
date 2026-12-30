"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { FACILITY_PENDING_COUNT_QUERY_KEY } from '@/lib/usePendingFacilityReportsCount';
import {
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  Image as ImageIcon,
  Loader2,
  LogOut,
  MapPin,
  Plus,
  Send,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { FloatingSnackbar } from '@/components/ui/floating-snackbar';
import EmployeeNavigationMenu from '@/components/EmployeeNavigationMenu';
import { ImageExifViewer } from '@/components/ImageExifViewer';
import { useConfirmLogout } from '@/components/LogoutConfirmProvider';
import OptionPicker, { type PickerOption } from '@/components/venue/OptionPicker';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useAuth } from '@/lib/AuthContext';
import { getEmployeeActivitiesPath } from '@/lib/employeeActivities';
import {
  compareFacilityReports,
  DEFAULT_FACILITY_AREA,
  FACILITY_AREA_OTHER,
  FACILITY_AREAS,
  FACILITY_LOCATION_OTHER,
  FACILITY_REPORT_STATUS_LABELS,
  FACILITY_ROOM_OTHER,
  facilityBuildingDescription,
  facilityReportStatusTone,
  facilityRoomDescription,
  isFacilityArea,
  isFacilityReportStatus,
  MAX_FACILITY_DESCRIPTION_LENGTH,
  MAX_FACILITY_PHOTO_BYTES,
  MAX_FACILITY_PHOTOS,
  MAX_FACILITY_PLACE_LENGTH,
  resolveFacilityReportLocation,
  type FacilityArea,
  type FacilityLocationBuilding,
  type FacilityReportStatus,
} from '@/lib/facilityReports';
import { authenticatedJson } from '@/lib/payroll/client';
import { prepareProofImageWithLimit, type PhotoEvidence } from '@/lib/photoEvidence';
import { uploadProofFile } from '@/lib/uploads';
import { FacilityReportRowsSkeleton } from '@/components/FacilityReportsSkeleton';

interface FacilityReportRow {
  id: string;
  employeeId: string;
  employeeName: string;
  place: string;
  description: string;
  photos?: PhotoEvidence[];
  status: FacilityReportStatus;
  reportedDate: string;
  reportedAtMillis?: number | null;
  reviewNote?: string | null;
  reviewedByName?: string | null;
}

function formatReportDate(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value || '—';
  const [year, month, day] = value.split('-');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  return `${Number(day)} ${months[Number(month) - 1] || month} ${year}`;
}

export default function FacilityReportsPage() {
  const queryClient = useQueryClient();
  const { profile: rawProfile, activeProfile } = useAuth();
  const requestLogout = useConfirmLogout();
  const profile = activeProfile || rawProfile;

  const [reports, setReports] = useState<FacilityReportRow[]>([]);
  const [expandedReportIds, setExpandedReportIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [locationsStatus, setLocationsStatus] = useState<'idle' | 'loading' | 'ready' | 'fallback'>('idle');
  const [buildings, setBuildings] = useState<FacilityLocationBuilding[]>([]);
  const [buildingId, setBuildingId] = useState('');
  const [roomIndex, setRoomIndex] = useState('');
  const [customRoom, setCustomRoom] = useState('');
  const [area, setArea] = useState<FacilityArea>(DEFAULT_FACILITY_AREA);
  const [customPlace, setCustomPlace] = useState('');
  const [locationError, setLocationError] = useState<{
    field: 'building' | 'room' | 'customPlace';
    message: string;
  } | null>(null);
  const [description, setDescription] = useState('');
  const [photos, setPhotos] = useState<PhotoEvidence[]>([]);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [withdrawingId, setWithdrawingId] = useState<string | null>(null);
  const [zoomPhoto, setZoomPhoto] = useState<{ report: FacilityReportRow; photo: PhotoEvidence } | null>(null);
  const prefetchedPhotoUrlsRef = useRef(new Set<string>());
  const locationsRequestedRef = useRef(false);

  // Only prefetch a report's photos once the user shows intent to open it
  // (hover/focus on its row) rather than warming a batch on every list load —
  // each unique photo view is a billable Firebase Storage egress, so this
  // avoids paying for photos nobody ends up looking at.
  const prefetchReportPhotos = useCallback((photos: PhotoEvidence[] | undefined) => {
    if (typeof window === 'undefined' || !photos || photos.length === 0) return;
    const urls = photos.map((photo) => photo.url).filter(Boolean);

    window.setTimeout(() => {
      urls.forEach((url) => {
        if (prefetchedPhotoUrlsRef.current.has(url)) return;
        prefetchedPhotoUrlsRef.current.add(url);
        const image = new window.Image();
        image.decoding = 'async';
        image.src = url;
      });
    }, 0);
  }, []);

  const loadReports = useCallback(async () => {
    try {
      const result = await authenticatedJson<{ reports: FacilityReportRow[] }>(
        '/api/facility-reports',
      );
      const nextReports = (result.reports || [])
        .map((report) => ({
          ...report,
          status: isFacilityReportStatus(report.status) ? report.status : 'pending',
        }))
        .sort(compareFacilityReports);
      setReports(nextReports);
    } catch (error) {
      console.error('Error loading facility reports:', error);
      setMessage({
        type: 'error',
        text: error instanceof Error ? error.message : 'Gagal memuat laporan fasilitas.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadReports(), 0);
    return () => window.clearTimeout(timer);
  }, [loadReports]);

  useEffect(() => {
    if (!showForm || locationsRequestedRef.current) return;
    locationsRequestedRef.current = true;
    let active = true;
    setLocationsStatus('loading');
    authenticatedJson<{ buildings?: FacilityLocationBuilding[]; available?: boolean }>(
      '/api/facility-reports/locations',
    )
      .then((result) => {
        if (!active) return;
        const nextBuildings = Array.isArray(result.buildings) ? result.buildings : [];
        if (result.available && nextBuildings.length > 0) {
          setBuildings(nextBuildings);
          setLocationsStatus('ready');
        } else {
          setLocationsStatus('fallback');
        }
      })
      .catch((error) => {
        console.error('Error loading facility locations:', error);
        if (active) setLocationsStatus('fallback');
      });
    return () => {
      active = false;
    };
  }, [showForm]);

  const selectedBuilding = useMemo(
    () => buildings.find((candidate) => candidate.id === buildingId),
    [buildings, buildingId],
  );

  const buildingOptions = useMemo<PickerOption[]>(
    () => [
      ...buildings.map((candidate) => ({
        value: candidate.id,
        label: candidate.nama,
        description: facilityBuildingDescription(candidate),
      })),
      {
        value: FACILITY_LOCATION_OTHER,
        label: FACILITY_AREA_OTHER,
        description: 'Lokasi di luar daftar gedung',
      },
    ],
    [buildings],
  );

  const roomOptions = useMemo<PickerOption[]>(() => {
    if (!selectedBuilding) return [];
    return [
      ...selectedBuilding.ruanganList.map((room, index) => ({
        value: String(index),
        label: room.nama,
        description: facilityRoomDescription(room),
      })),
      {
        value: FACILITY_ROOM_OTHER,
        label: 'Area umum / lainnya',
        description: 'Koridor, tangga, halaman, atau ruang belum terdaftar',
      },
    ];
  }, [selectedBuilding]);

  const maxCustomRoomLength = selectedBuilding
    ? Math.max(0, MAX_FACILITY_PLACE_LENGTH - selectedBuilding.nama.length - 3)
    : MAX_FACILITY_PLACE_LENGTH;

  const resetForm = () => {
    setBuildingId('');
    setRoomIndex('');
    setCustomRoom('');
    setArea(DEFAULT_FACILITY_AREA);
    setCustomPlace('');
    setLocationError(null);
    setDescription('');
    setPhotos([]);
  };

  const handlePhotos = async (files: File[]) => {
    if (!profile?.linkedEmployeeId) {
      setMessage({ type: 'error', text: 'Akun Anda belum terhubung ke data Pegawai.' });
      return;
    }
    const remainingSlots = MAX_FACILITY_PHOTOS - photos.length;
    if (remainingSlots <= 0) {
      setMessage({ type: 'error', text: `Maksimal ${MAX_FACILITY_PHOTOS} foto per laporan.` });
      return;
    }
    const toUpload = files.slice(0, remainingSlots);
    if (files.length > remainingSlots) {
      setMessage({
        type: 'error',
        text: `Hanya ${remainingSlots} foto lagi yang dapat ditambahkan (maks ${MAX_FACILITY_PHOTOS}).`,
      });
    }

    setUploadingPhoto(true);
    const uploaded: PhotoEvidence[] = [];
    try {
      // Uploaded one at a time rather than in parallel — each photo is already
      // compressed client-side, so this keeps the loading state meaningful and
      // avoids firing a burst of concurrent uploads on a mobile connection.
      for (const file of toUpload) {
        const prepared = await prepareProofImageWithLimit(file, MAX_FACILITY_PHOTO_BYTES);
        const url = await uploadProofFile('/api/uploads/facility-reports', prepared.file, {
          employeeId: profile.linkedEmployeeId,
        });
        uploaded.push({ url, auditMetadata: prepared.auditMetadata });
      }
      setPhotos((prev) => [...prev, ...uploaded]);
      setMessage({
        type: 'success',
        text: uploaded.length > 1 ? `${uploaded.length} foto berhasil diunggah.` : 'Foto berhasil diunggah.',
      });
    } catch (error) {
      if (uploaded.length > 0) setPhotos((prev) => [...prev, ...uploaded]);
      console.error('Error uploading facility photo:', error);
      setMessage({
        type: 'error',
        text: error instanceof Error ? error.message : 'Gagal mengunggah foto.',
      });
    } finally {
      setUploadingPhoto(false);
    }
  };

  const removePhoto = (url: string) => {
    setPhotos((prev) => prev.filter((photo) => photo.url !== url));
  };

  const handleSubmit = async () => {
    if (submitting) return;
    if (locationsStatus === 'loading') {
      setMessage({ type: 'error', text: 'Daftar gedung dan ruangan masih dimuat. Coba lagi sebentar.' });
      return;
    }

    let trimmedPlace = '';
    if (locationsStatus === 'ready') {
      const resolved = resolveFacilityReportLocation({
        buildings,
        buildingId,
        roomIndex,
        customPlace,
        customRoom,
      });
      if (resolved.error || !resolved.place) {
        setLocationError(
          resolved.field ? { field: resolved.field, message: resolved.error || 'Lokasi fasilitas wajib diisi.' } : null,
        );
        setMessage({ type: 'error', text: resolved.error || 'Lokasi fasilitas wajib diisi.' });
        return;
      }
      setLocationError(null);
      trimmedPlace = resolved.place;
    } else {
      trimmedPlace = area === FACILITY_AREA_OTHER ? customPlace.trim() : area;
      if (!trimmedPlace) {
        setLocationError({ field: 'customPlace', message: 'Lokasi fasilitas wajib diisi.' });
        setMessage({ type: 'error', text: 'Lokasi fasilitas wajib diisi.' });
        return;
      }
      setLocationError(null);
    }

    const trimmedDescription = description.trim();
    if (!trimmedDescription) {
      setMessage({ type: 'error', text: 'Deskripsi masalah atau kondisi wajib diisi.' });
      return;
    }

    setSubmitting(true);
    try {
      await authenticatedJson('/api/facility-reports', {
        method: 'POST',
        body: JSON.stringify({
          action: 'submit',
          place: trimmedPlace,
          description: trimmedDescription,
          photos,
        }),
      });
      setMessage({ type: 'success', text: 'Laporan kondisi fasilitas berhasil dikirim ke Kepala Biro Umum.' });
      resetForm();
      setShowForm(false);
      await loadReports();
      void queryClient.invalidateQueries({ queryKey: FACILITY_PENDING_COUNT_QUERY_KEY });
    } catch (error) {
      console.error('Error submitting facility report:', error);
      setMessage({
        type: 'error',
        text: error instanceof Error ? error.message : 'Gagal mengirim laporan.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleWithdraw = async (report: FacilityReportRow) => {
    if (withdrawingId) return;
    if (!confirm(`Tarik kembali laporan "${report.place}"?`)) return;
    setWithdrawingId(report.id);
    try {
      await authenticatedJson('/api/facility-reports', {
        method: 'POST',
        body: JSON.stringify({ action: 'withdraw', reportId: report.id }),
      });
      setMessage({ type: 'success', text: 'Laporan berhasil ditarik kembali.' });
      await loadReports();
      void queryClient.invalidateQueries({ queryKey: FACILITY_PENDING_COUNT_QUERY_KEY });
    } catch (error) {
      console.error('Error withdrawing facility report:', error);
      setMessage({
        type: 'error',
        text: error instanceof Error ? error.message : 'Gagal menarik laporan.',
      });
    } finally {
      setWithdrawingId(null);
    }
  };

  const toggleReport = (reportId: string) => {
    setExpandedReportIds((current) => {
      const next = new Set(current);
      if (next.has(reportId)) next.delete(reportId);
      else next.add(reportId);
      return next;
    });
  };

  const homeHref = profile?.role === 'loyalis'
    ? '/employee/payslip'
    : getEmployeeActivitiesPath(profile || {});

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-indigo-50/70 to-slate-100 font-sans text-slate-800">
      <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 shadow-sm backdrop-blur">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-3 sm:px-6">
          <Link
            href={homeHref}
            aria-label={profile?.role === 'loyalis' ? 'Kembali ke Slip Gaji' : 'Kembali ke Laporan Kegiatan'}
            className="rounded-sm p-2 text-slate-500 hover:bg-slate-100"
          >
            <ChevronLeft className="size-5" />
          </Link>
          <div className="flex size-9 shrink-0 items-center justify-center rounded-sm bg-indigo-600 text-white"><Wrench className="size-5" /></div>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-sm font-bold text-slate-800">Lapor Kondisi Fasilitas</h1>
            <p className="truncate text-xs text-slate-500">{profile?.displayName || profile?.email}</p>
          </div>
          <EmployeeNavigationMenu />
          <Button className="rounded-sm" type="button" variant="ghost" size="icon" onClick={requestLogout} aria-label="Keluar"><LogOut className="size-4" /></Button>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-5">
        <div className="flex flex-col gap-3">
          <p className="text-slate-500 text-xs sm:text-sm">
            Crew Reparasi: Biro Umum, Teknisi, Kebersihan, dan PusKom.
          </p>
          {!showForm && (
            <Button
              onClick={() => setShowForm(true)}
              className="rounded-sm bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs h-9 w-full px-3.5 shadow-sm cursor-pointer flex items-center justify-center gap-1.5 text-center"
            >
              <Plus className="w-4 h-4" />
              Laporkan Kondisi
            </Button>
          )}
        </div>

        {showForm && (
          <Card className="rounded-md border-slate-200/80 shadow-sm bg-white p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-800">Laporan Baru</h2>
              <button
                type="button"
                onClick={() => { setShowForm(false); resetForm(); }}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
                title="Tutup"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {locationsStatus === 'ready' ? (
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <p id="facility-gedung-label" className="text-[11px] font-bold text-slate-500 uppercase">
                      Gedung
                    </p>
                    {buildingId && <CheckCircle2 className="h-4 w-4 text-emerald-500" aria-hidden="true" />}
                  </div>
                  <OptionPicker
                    name="facility-gedung"
                    labelledBy="facility-gedung-label"
                    options={buildingOptions}
                    value={buildingId}
                    onChange={(next) => {
                      setBuildingId(next);
                      setRoomIndex('');
                      setCustomRoom('');
                      if (next !== FACILITY_LOCATION_OTHER) setCustomPlace('');
                      setLocationError(null);
                    }}
                    maxInline={0}
                    placeholder="Pilih gedung…"
                    invalid={locationError?.field === 'building'}
                    describedBy={locationError?.field === 'building' ? 'facility-gedung-error' : undefined}
                  />
                  {locationError?.field === 'building' && (
                    <p id="facility-gedung-error" role="alert" className="text-[11px] font-medium text-rose-600">
                      {locationError.message}
                    </p>
                  )}
                </div>

                {selectedBuilding && selectedBuilding.ruanganList.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <p id="facility-ruangan-label" className="text-[11px] font-bold text-slate-500 uppercase">
                        Ruangan
                      </p>
                      {roomIndex && <CheckCircle2 className="h-4 w-4 text-emerald-500" aria-hidden="true" />}
                    </div>
                    <OptionPicker
                      name="facility-ruangan"
                      labelledBy="facility-ruangan-label"
                      options={roomOptions}
                      value={roomIndex}
                      onChange={(next) => {
                        setRoomIndex(next);
                        if (next !== FACILITY_ROOM_OTHER) setCustomRoom('');
                        setLocationError(null);
                      }}
                      maxInline={0}
                      placeholder="Pilih ruangan…"
                      invalid={locationError?.field === 'room'}
                      describedBy={locationError?.field === 'room' ? 'facility-ruangan-error' : undefined}
                    />
                    {locationError?.field === 'room' && (
                      <p id="facility-ruangan-error" role="alert" className="text-[11px] font-medium text-rose-600">
                        {locationError.message}
                      </p>
                    )}
                  </div>
                )}

                {selectedBuilding &&
                  (selectedBuilding.ruanganList.length === 0 || roomIndex === FACILITY_ROOM_OTHER) && (
                    <div className="space-y-1.5">
                      <Label
                        htmlFor="facility-custom-room"
                        className="text-[11px] font-bold text-slate-500 uppercase"
                      >
                        Area Spesifik (Opsional)
                      </Label>
                      {selectedBuilding.ruanganList.length === 0 && (
                        <p className="text-[11px] text-slate-400">
                          Belum ada daftar ruangan untuk gedung ini.
                        </p>
                      )}
                      <Input
                        id="facility-custom-room"
                        name="facility-custom-room"
                        value={customRoom}
                        onChange={(e) => setCustomRoom(e.target.value.slice(0, maxCustomRoomLength))}
                        placeholder="Contoh: Koridor lantai 2, toilet, panggung"
                        className="h-12 rounded-sm border-slate-200 text-base"
                      />
                      <p className="text-[10px] font-semibold text-slate-400">
                        {customRoom.length}/{maxCustomRoomLength} karakter
                      </p>
                    </div>
                  )}

                {buildingId === FACILITY_LOCATION_OTHER && (
                  <div className="space-y-1.5">
                    <Label
                      htmlFor="facility-custom-place"
                      className="text-[11px] font-bold text-slate-500 uppercase"
                    >
                      Lokasi Spesifik
                    </Label>
                    <Input
                      id="facility-custom-place"
                      name="facility-custom-place"
                      value={customPlace}
                      aria-invalid={locationError?.field === 'customPlace' || undefined}
                      aria-describedby={locationError?.field === 'customPlace' ? 'facility-custom-place-error' : undefined}
                      onChange={(e) => {
                        setCustomPlace(e.target.value.slice(0, MAX_FACILITY_PLACE_LENGTH));
                        setLocationError(null);
                      }}
                      placeholder="Contoh: Parkiran IC"
                      className="h-12 rounded-sm border-slate-200 text-base"
                      autoFocus
                    />
                    {locationError?.field === 'customPlace' ? (
                      <p id="facility-custom-place-error" role="alert" className="text-[11px] font-medium text-rose-600">
                        {locationError.message}
                      </p>
                    ) : (
                      <p className="text-[10px] font-semibold text-slate-400">
                        {customPlace.length}/{MAX_FACILITY_PLACE_LENGTH} karakter
                      </p>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-1.5">
                <Label className="text-[11px] font-bold text-slate-500 uppercase">
                  Lokasi Fasilitas
                </Label>
                {locationsStatus === 'idle' || locationsStatus === 'loading' ? (
                  <div className="flex h-12 w-full items-center gap-2 rounded-sm border border-slate-200 bg-slate-50 px-3 text-sm text-slate-500">
                    <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />
                    Memuat daftar gedung &amp; ruangan…
                  </div>
                ) : (
                  <>
                    <Select
                      value={area}
                      onValueChange={(value) => {
                        if (isFacilityArea(value)) setArea(value);
                        setLocationError(null);
                      }}
                    >
                      <SelectTrigger className="min-h-12 data-[size=default]:h-12 w-full rounded-sm border-slate-200 bg-white pl-3 pr-2.5 text-base font-semibold">
                        <SelectValue>{area}</SelectValue>
                      </SelectTrigger>
                      <SelectContent className="bg-white rounded-md border border-slate-100 p-1 shadow-xl">
                        {FACILITY_AREAS.map((option) => (
                          <SelectItem key={option} value={option} className="min-h-11 rounded-sm py-2.5 pl-3 pr-8">
                            {option}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {area === FACILITY_AREA_OTHER && (
                      <>
                        <Input
                          value={customPlace}
                          aria-invalid={locationError?.field === 'customPlace' || undefined}
                          onChange={(e) => {
                            setCustomPlace(e.target.value.slice(0, MAX_FACILITY_PLACE_LENGTH));
                            setLocationError(null);
                          }}
                          placeholder="Contoh: Parkiran IC"
                          className="h-12 rounded-sm border-slate-200 text-base"
                          autoFocus
                        />
                        {locationError?.field === 'customPlace' ? (
                          <p role="alert" className="text-[11px] font-medium text-rose-600">
                            {locationError.message}
                          </p>
                        ) : (
                          <p className="text-[10px] font-semibold text-slate-400">
                            {customPlace.length}/{MAX_FACILITY_PLACE_LENGTH} karakter
                          </p>
                        )}
                      </>
                    )}
                  </>
                )}
              </div>
            )}

            <div className="space-y-1.5">
              <Label className="text-[11px] font-bold text-slate-500 uppercase">
                Deskripsi Masalah atau Kondisi
              </Label>
              <textarea
                value={description}
                onChange={(e) =>
                  setDescription(e.target.value.slice(0, MAX_FACILITY_DESCRIPTION_LENGTH))
                }
                rows={4}
                placeholder="Keran rusak, lampu perlu diganti, dll."
                className="w-full rounded-sm border border-slate-200 bg-white px-3 py-2 text-base sm:text-sm text-slate-800 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-400/20 resize-y"
              />
              <p className="text-[10px] font-semibold text-slate-400">
                {description.length}/{MAX_FACILITY_DESCRIPTION_LENGTH}
              </p>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label className="text-[11px] font-bold text-slate-500 uppercase">
                  Foto (Opsional)
                </Label>
                <span className="text-[10px] font-bold text-slate-400">
                  {photos.length}/{MAX_FACILITY_PHOTOS} foto
                </span>
              </div>

              {photos.length > 0 && (
                <div className="grid grid-cols-3 gap-2">
                  {photos.map((photo, index) => (
                    <div
                      key={photo.url}
                      className="relative aspect-square overflow-hidden rounded-sm border border-slate-200 bg-slate-100"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={photo.url}
                        alt={`Bukti kondisi fasilitas ${index + 1}`}
                        loading="eager"
                        decoding="async"
                        fetchPriority={index === 0 ? 'high' : 'auto'}
                        className="h-full w-full object-cover"
                      />
                      <button
                        type="button"
                        onClick={() => removePhoto(photo.url)}
                        className="absolute top-1.5 right-1.5 rounded-sm bg-white/95 p-1 text-rose-600 shadow-sm hover:bg-white cursor-pointer"
                        title="Hapus foto"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {photos.length < MAX_FACILITY_PHOTOS && (
                <div className="relative flex min-h-[92px] w-full flex-col items-center justify-center gap-1.5 rounded-sm border-2 border-dashed border-slate-200 bg-slate-50/60 py-6 text-slate-500 transition-colors hover:border-indigo-300 hover:bg-indigo-50/40">
                  {/* Match Ajukan Presensi's source chooser on Android; only images are accepted by the handler below. */}
                  <input
                    type="file"
                    accept=".jpeg,.jpg,.png,.pdf,image/jpeg,image/png,application/pdf"
                    aria-label="Tambah foto kondisi fasilitas"
                    className="absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
                    disabled={uploadingPhoto}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      if (!file.type.startsWith('image/')) {
                        setMessage({ type: 'error', text: 'Berkas fasilitas harus berupa foto.' });
                        return;
                      }
                      void handlePhotos([file]);
                    }}
                  />
                  {uploadingPhoto ? (
                    <Loader2 className="w-5 h-5 text-indigo-500 animate-spin" />
                  ) : (
                    <ImageIcon className="w-5 h-5 text-slate-400" />
                  )}
                  <span className="text-[11px] font-bold text-slate-500">
                    {uploadingPhoto
                      ? 'Mengunggah…'
                      : photos.length === 0
                        ? 'Ketuk untuk menambah foto'
                        : 'Tambah foto lagi'}
                  </span>
                </div>
              )}
            </div>

            <Button
              onClick={handleSubmit}
              disabled={submitting || uploadingPhoto}
              className="w-full rounded-sm bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-sm h-10 shadow-sm cursor-pointer flex items-center justify-center gap-2"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              {submitting ? 'Mengirim…' : 'Kirim Laporan'}
            </Button>
          </Card>
        )}

        <div className="space-y-2.5">
          <h2 className="text-xs font-black text-slate-500 uppercase tracking-wider">
            Riwayat Laporan Semua Pegawai
          </h2>

          {loading ? (
            <FacilityReportRowsSkeleton />
          ) : reports.length === 0 ? (
            <Card className="rounded-md border-dashed border-slate-200 bg-white/70 p-8 text-center">
              <Wrench className="w-8 h-8 text-slate-300 mx-auto mb-2" />
              <p className="text-sm font-bold text-slate-500">Belum ada laporan</p>
              <p className="text-xs text-slate-400 mt-0.5">
                Semua laporan kondisi fasilitas yang dikirim pegawai akan tampil di sini.
              </p>
            </Card>
          ) : (
            reports.map((report) => (
              <Card
                key={report.id}
                className="rounded-md border-slate-200/80 shadow-sm bg-white p-4 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => toggleReport(report.id)}
                    onMouseEnter={() => prefetchReportPhotos(report.photos)}
                    onFocus={() => prefetchReportPhotos(report.photos)}
                    aria-expanded={expandedReportIds.has(report.id)}
                    className="flex min-w-0 flex-1 items-start gap-2 text-left cursor-pointer"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-sm font-bold text-slate-800">
                        <MapPin className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                        <span className="truncate">{report.place}</span>
                      </div>
                      <p className="text-[11px] font-semibold text-slate-400 mt-0.5">
                        {formatReportDate(report.reportedDate)} · {report.employeeName || 'Pegawai'}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 rounded-sm px-2 py-0.5 text-[10px] font-bold ${facilityReportStatusTone(report.status)}`}
                    >
                      {FACILITY_REPORT_STATUS_LABELS[report.status]}
                    </span>
                    <ChevronDown
                      className={`mt-0.5 h-4 w-4 shrink-0 text-slate-400 transition-transform ${
                        expandedReportIds.has(report.id) ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {report.status === 'pending' &&
                      report.employeeId === profile?.linkedEmployeeId && (
                      <button
                        type="button"
                        onClick={() => void handleWithdraw(report)}
                        disabled={withdrawingId === report.id}
                        className="flex h-6 w-6 items-center justify-center rounded-sm text-rose-500 hover:bg-rose-50 cursor-pointer disabled:opacity-40"
                        title="Tarik kembali laporan"
                      >
                        {withdrawingId === report.id ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Trash2 className="h-3 w-3" />
                        )}
                      </button>
                    )}
                  </div>
                </div>

                {expandedReportIds.has(report.id) && (
                  <>
                    <p className="text-xs text-slate-600 leading-relaxed whitespace-pre-wrap">
                      {report.description}
                    </p>

                    {report.photos && report.photos.length > 0 && (
                      <div className="grid grid-cols-3 gap-2">
                        {report.photos.map((photo, index) => (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            key={photo.url}
                            src={photo.url}
                            alt={`Bukti kondisi fasilitas ${index + 1}`}
                            onClick={() => setZoomPhoto({ report, photo })}
                            loading="eager"
                            decoding="async"
                            fetchPriority={index === 0 ? 'high' : 'auto'}
                            className="aspect-square w-full object-cover rounded-sm border border-slate-200 cursor-zoom-in"
                          />
                        ))}
                      </div>
                    )}

                    {report.reviewNote && (
                      <div className="rounded-md bg-slate-50 border border-slate-100 p-2.5">
                        <p className="text-[10px] font-black text-slate-400 uppercase tracking-wider">
                          Catatan Kepala Biro Umum
                          {report.reviewedByName ? ` · ${report.reviewedByName}` : ''}
                        </p>
                        <p className="text-xs font-semibold text-slate-700 mt-0.5 whitespace-pre-wrap">
                          {report.reviewNote}
                        </p>
                      </div>
                    )}
                  </>
                )}
              </Card>
            ))
          )}
        </div>

      </main>

      <ImageExifViewer
        imageUrl={zoomPhoto?.photo.url || ''}
        title={zoomPhoto?.report.place}
        showMetadata={false}
        activityDate={zoomPhoto?.report.reportedDate}
        auditMetadata={zoomPhoto?.photo.auditMetadata}
        isOpen={Boolean(zoomPhoto?.photo.url)}
        onClose={() => setZoomPhoto(null)}
      />

      <FloatingSnackbar message={message} onDismiss={() => setMessage(null)} />
    </div>
  );
}
