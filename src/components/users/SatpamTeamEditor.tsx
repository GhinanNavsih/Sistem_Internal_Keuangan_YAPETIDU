"use client";

import React, { useMemo, useState } from 'react';
import { AlertCircle, ArrowRightLeft, CalendarCheck, Loader2, Moon, Shield, Sun, Sunset, UserPlus } from 'lucide-react';
import { authenticatedJson } from '@/lib/payroll/client';
import { usePayrollCacheInvalidation } from '@/lib/queries/hooks';
import {
  changedSatpamTeams,
  moveSatpamMember,
  satpamMemberMoves,
  satpamTeamDraftProblem,
  satpamTeamLabel,
  satpamTeamShiftAt,
  SATPAM_TEAM_MEMBER_COUNT,
  SATPAM_TEAM_REASON_MIN,
  type SatpamTeamRoster,
} from '@/lib/satpamTeams';
import { MONTHS_ID } from '@/utils/rekapConfig';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

/**
 * The "Ketua Shift Satpam" tab of Master Kepala SatKer: Super Admin moves
 * members between the three shift teams, takes them out or puts them in, and
 * saves every changed team at once. Each team must end at nine members.
 */

export interface SatpamTeamData {
  teams: Array<SatpamTeamRoster & { ketuaEmail: string | null }>;
  guards: Array<{ id: string; name: string; active: boolean }>;
}

const OUT = '__out__';

const SHIFT_STYLE = {
  Pagi: { icon: Sun, tone: 'bg-amber-50 border-amber-200 text-amber-800' },
  Sore: { icon: Sunset, tone: 'bg-orange-50 border-orange-200 text-orange-800' },
  Malam: { icon: Moon, tone: 'bg-indigo-50 border-indigo-200 text-indigo-800' },
} as const;

/** The shift the regu is working now, or has today. */
function TeamShift({ teamId, now }: { teamId: string; now: Date }) {
  const shift = satpamTeamShiftAt(teamId, now);
  const { icon: Icon, tone } = SHIFT_STYLE[shift.shiftName];
  const clock = (time: string) => time.replace(':', '.');
  return (
    <div className={`flex items-center justify-between gap-2 px-3 py-2 rounded-md border ${tone}`}>
      <span className="flex items-center gap-2 text-xs font-bold">
        <Icon className="w-4 h-4 shrink-0" />
        Shift {shift.shiftName}
        <span className="font-semibold tabular-nums">{clock(shift.start)}–{clock(shift.end)}</span>
      </span>
      {shift.onDuty ? (
        <span className="flex items-center gap-1.5 text-[10px] font-bold text-emerald-700 whitespace-nowrap">
          <span className="size-1.5 rounded-full bg-emerald-500" />
          Sedang bertugas
        </span>
      ) : (
        <span className="text-[10px] font-bold whitespace-nowrap opacity-70">Hari ini</span>
      )}
    </div>
  );
}

function periodLabel(period: string) {
  const [year, month] = period.split('-').map(Number);
  return `${MONTHS_ID[month - 1] ?? period} ${year}`;
}

function dateLabel(date: string) {
  return `${Number(date.slice(8))} ${periodLabel(date.slice(0, 7))}`;
}

interface SaveResult {
  updatedPlans: Array<{ teamId: string; period: string; effectiveFrom: string | null }>;
  skippedPlans: Array<{ teamId: string; period: string }>;
  warnings: string[];
}

/** What the save did to the duty schedules, in one message. */
function saveMessage(result: SaveResult): string {
  const unique = (values: string[]) => [...new Set(values)];
  const parts = ['Susunan regu disimpan.'];
  const changed = result.updatedPlans.filter((plan) => plan.effectiveFrom);
  if (changed.length) {
    const from = changed.map((plan) => plan.effectiveFrom!).sort()[0];
    const teams = unique(changed.map((plan) => satpamTeamLabel(plan.teamId))).sort();
    parts.push(`Jadwal ${teams.join(', ')} otomatis diperbarui mulai ${dateLabel(from)}.`);
  }
  if (result.skippedPlans.length) {
    const periods = unique(result.skippedPlans.map((plan) => periodLabel(plan.period)));
    parts.push(`Jadwal ${periods.join(', ')} tidak diubah karena slip gaji sudah terkunci.`);
  }
  if (result.warnings.length) {
    parts.push(`Rekonsiliasi ${result.warnings.map(periodLabel).join(', ')} belum selesai.`);
  }
  return parts.join(' ');
}

function MoveSelect({
  label,
  placeholder,
  options,
  onPick,
}: {
  label: string;
  placeholder: string;
  options: Array<{ value: string; label: string }>;
  onPick: (value: string) => void;
}) {
  return (
    <select
      value=""
      aria-label={label}
      onChange={(event) => {
        if (event.target.value) onPick(event.target.value);
      }}
      className="shrink-0 w-28 text-[11px] font-bold text-slate-600 bg-white rounded-sm border border-slate-200 px-2 py-1.5 cursor-pointer focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
    >
      <option value="">{placeholder}</option>
      {options.map((option) => (
        <option key={option.value} value={option.value}>{option.label}</option>
      ))}
    </select>
  );
}

export default function SatpamTeamEditor({
  data,
  onSaved,
}: {
  data: SatpamTeamData;
  onSaved: (message: string) => void;
}) {
  const { invalidateReference } = usePayrollCacheInvalidation();
  const [draft, setDraft] = useState(data.teams);
  // Read once: the editor is rebuilt whenever the teams are loaded again.
  const [now] = useState(() => new Date());
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const guardById = useMemo(() => new Map(data.guards.map((guard) => [guard.id, guard])), [data.guards]);
  const nameOf = (id: string) => guardById.get(id)?.name ?? id;
  const activeIds = useMemo(
    () => new Set(data.guards.filter((guard) => guard.active).map((guard) => guard.id)),
    [data.guards],
  );
  const storedTeamOf = useMemo(
    () => new Map(data.teams.flatMap((team) => team.memberEmployeeIds.map((id) => [id, team.teamId] as const))),
    [data.teams],
  );

  const assigned = new Set(draft.flatMap((team) => [team.ketuaShiftId, ...team.memberEmployeeIds]));
  const unassigned = data.guards.filter((guard) => guard.active && !assigned.has(guard.id));
  const moves = satpamMemberMoves(data.teams, draft);
  const changed = changedSatpamTeams(data.teams, draft);
  const problem = satpamTeamDraftProblem(data.teams, draft, activeIds, nameOf);

  const move = (employeeId: string, target: string) => {
    setError(null);
    setDraft((current) => moveSatpamMember(current, employeeId, target === OUT ? null : target));
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const result = await authenticatedJson<SaveResult>(
        '/api/admin/satpam-teams',
        {
          method: 'POST',
          body: JSON.stringify({
            reason: reason.trim(),
            teams: changed.map((team) => {
              const before = data.teams.find((item) => item.teamId === team.teamId)!;
              return {
                teamId: team.teamId,
                ketuaShiftId: team.ketuaShiftId,
                memberEmployeeIds: team.memberEmployeeIds,
                expected: { ketuaShiftId: before.ketuaShiftId, memberEmployeeIds: before.memberEmployeeIds },
              };
            }),
          }),
        },
      );
      // The rekap page reads shift teams from the reference cache.
      void invalidateReference();
      setConfirming(false);
      setReason('');
      onSaved(saveMessage(result));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan susunan regu.');
    } finally {
      setSaving(false);
    }
  };

  const teamOptions = (currentTeamId: string | null) =>
    draft
      .filter((team) => team.teamId !== currentTeamId)
      .map((team) => ({ value: team.teamId, label: satpamTeamLabel(team.teamId) }));

  return (
    <div className={`p-6 space-y-4 ${moves.length > 0 ? 'pb-32' : ''}`}>
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {draft.map((team) => {
          const count = team.memberEmployeeIds.length;
          const complete = count === SATPAM_TEAM_MEMBER_COUNT;
          return (
            <section key={team.teamId} className="p-4 rounded-md bg-slate-50 border border-slate-100 space-y-3 shadow-xs">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[10px] font-black text-slate-400 uppercase tracking-widest flex items-center gap-1.5">
                  <Shield className="w-3.5 h-3.5 text-indigo-500" />
                  {satpamTeamLabel(team.teamId)}
                </h3>
                <Badge
                  variant="secondary"
                  className={`font-bold px-2 py-0.5 rounded-sm border-none text-[10px] tabular-nums ${
                    complete ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
                  }`}
                >
                  {count} / {SATPAM_TEAM_MEMBER_COUNT} anggota
                </Badge>
              </div>

              <div className="flex items-center gap-3 p-3 rounded-md bg-purple-50 border border-purple-100">
                <div className="w-8 h-8 rounded-full bg-purple-100 text-purple-700 flex items-center justify-center font-bold text-sm shadow-sm shrink-0">
                  {nameOf(team.ketuaShiftId).substring(0, 2).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <span className="text-slate-800 text-sm font-bold block leading-tight truncate">{nameOf(team.ketuaShiftId)}</span>
                  <span className="text-[11px] text-purple-700 font-semibold block mt-0.5 truncate">
                    Ketua Shift{team.ketuaEmail ? ` · ${team.ketuaEmail}` : ''}
                  </span>
                  {!team.ketuaEmail && (
                    <span className="text-[10px] font-bold text-rose-600 block mt-0.5">Belum punya akun aktif</span>
                  )}
                </div>
              </div>

              <TeamShift teamId={team.teamId} now={now} />

              <ul className="space-y-1.5">
                {team.memberEmployeeIds.map((employeeId, index) => {
                  const from = storedTeamOf.get(employeeId) ?? null;
                  const moved = from !== team.teamId;
                  return (
                    <li
                      key={employeeId}
                      className={`flex items-center gap-2 px-3 py-2 rounded-sm border ${
                        moved ? 'bg-amber-50 border-amber-200' : 'bg-white border-slate-200/80'
                      }`}
                    >
                      <span className="text-[10px] font-bold text-slate-400 tabular-nums w-4 shrink-0">{index + 1}</span>
                      <div className="min-w-0 flex-1">
                        <span className="text-xs font-bold text-slate-700 block leading-snug">{nameOf(employeeId)}</span>
                        {moved && (
                          <span className="text-[10px] font-bold text-amber-700 block">
                            {from ? `Dari ${satpamTeamLabel(from)}` : 'Baru masuk regu'}
                          </span>
                        )}
                        {!activeIds.has(employeeId) && (
                          <span className="text-[10px] font-bold text-rose-600 block">Bukan Satpam aktif</span>
                        )}
                      </div>
                      <MoveSelect
                        label={`Pindahkan ${nameOf(employeeId)}`}
                        placeholder="Pindahkan…"
                        options={[...teamOptions(team.teamId), { value: OUT, label: 'Keluarkan' }]}
                        onPick={(target) => move(employeeId, target)}
                      />
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>

      {unassigned.length > 0 && (
        <section className="p-4 rounded-md bg-amber-50/70 border border-amber-100 space-y-3">
          <h3 className="text-[10px] font-black text-amber-700 uppercase tracking-widest flex items-center gap-1.5">
            <UserPlus className="w-3.5 h-3.5" />
            Belum masuk regu ({unassigned.length})
          </h3>
          <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5">
            {unassigned.map((guard) => (
              <li key={guard.id} className="flex items-center gap-2 px-3 py-2 rounded-sm border border-slate-200/80 bg-white">
                <span className="text-xs font-bold text-slate-700 flex-1 min-w-0">{guard.name}</span>
                <MoveSelect
                  label={`Masukkan ${guard.name} ke regu`}
                  placeholder="Masukkan…"
                  options={teamOptions(null)}
                  onPick={(target) => move(guard.id, target)}
                />
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Fixed, not sticky: the users page clips its content, so a sticky bar would sit below the fold. */}
      {moves.length > 0 && (
        <div className="fixed inset-x-4 bottom-4 z-40 mx-auto max-w-2xl px-4 py-3 rounded-md bg-white border border-slate-200 shadow-2xl flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className={`text-xs font-semibold flex items-center gap-2 ${problem ? 'text-rose-600' : 'text-slate-600'}`}>
            {problem && <AlertCircle className="w-4 h-4 shrink-0" />}
            {moves.length} perubahan belum disimpan.{problem ? ` ${problem}` : ''}
          </p>
          <div className="flex justify-end gap-3">
            <Button
              type="button"
              variant="outline"
              className="rounded-sm border-slate-200 bg-white text-slate-600 font-bold hover:bg-slate-50 px-5"
              onClick={() => {
                setDraft(data.teams);
                setError(null);
              }}
            >
              Batalkan
            </Button>
            <Button
              type="button"
              className="rounded-sm bg-indigo-600 hover:bg-indigo-700 text-white font-bold px-6 shadow-sm shadow-indigo-200"
              disabled={Boolean(problem) || changed.length === 0}
              onClick={() => setConfirming(true)}
            >
              Simpan Perubahan
            </Button>
          </div>
        </div>
      )}

      <Dialog open={confirming} onOpenChange={(open) => !open && !saving && setConfirming(false)}>
        <DialogContent className="sm:max-w-md max-w-full max-h-[92vh] overflow-y-auto rounded-md border-none shadow-2xl bg-white p-6">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold flex items-center gap-2 text-slate-800">
              <ArrowRightLeft className="w-6 h-6 shrink-0 text-indigo-500" />
              Simpan Susunan Regu?
            </DialogTitle>
            <DialogDescription className="text-slate-500 text-sm mt-1 leading-relaxed">
              {changed.map((team) => satpamTeamLabel(team.teamId)).join(', ')} berubah.
            </DialogDescription>
          </DialogHeader>

          <ul className="rounded-md bg-slate-50 border border-slate-100 divide-y divide-slate-100">
            {moves.map((item) => (
              <li key={item.employeeId} className="px-3 py-2 flex items-center justify-between gap-3 text-xs">
                <span className="font-bold text-slate-700">{nameOf(item.employeeId)}</span>
                <span className="font-semibold text-slate-500 text-right">
                  {item.fromTeamId ? satpamTeamLabel(item.fromTeamId) : 'Tanpa regu'} →{' '}
                  {item.toTeamId ? satpamTeamLabel(item.toTeamId) : 'Tanpa regu'}
                </span>
              </li>
            ))}
          </ul>

          <p className="p-3 rounded-md bg-indigo-50 border border-indigo-100 text-xs text-indigo-900 leading-relaxed flex items-start gap-2">
            <CalendarCheck className="w-4 h-4 shrink-0 text-indigo-600" />
            <span>
              Jadwal Regu otomatis diperbarui: anggota baru mengambil jadwal anggota yang digantikan.
              Jika sudah ada shift hari ini yang berjalan, berlaku mulai besok.
            </span>
          </p>

          <div>
            <Label htmlFor="satpam-team-reason" className="text-xs font-semibold text-slate-600 block mb-1.5">
              Alasan Perubahan
            </Label>
            <Input
              id="satpam-team-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Contoh: Rotasi anggota antar regu"
              maxLength={300}
              className="rounded-sm border-slate-200 focus:border-indigo-500 focus:ring-indigo-500/20 h-[42px] bg-white text-sm font-semibold"
            />
            <p className="mt-1 text-[11px] text-slate-400">Minimal {SATPAM_TEAM_REASON_MIN} karakter, disimpan di riwayat audit.</p>
          </div>

          {error && (
            <p role="alert" className="p-3 rounded-md bg-rose-50 border border-rose-100 text-xs font-semibold text-rose-600">
              {error}
            </p>
          )}

          <DialogFooter className="rounded-b-md gap-2 shrink-0">
            <Button
              type="button"
              variant="ghost"
              onClick={() => setConfirming(false)}
              disabled={saving}
              className="rounded-sm font-bold text-slate-500 hover:bg-slate-50"
            >
              Batal
            </Button>
            <Button
              type="button"
              onClick={save}
              disabled={saving || reason.trim().length < SATPAM_TEAM_REASON_MIN}
              className="rounded-sm bg-indigo-600 hover:bg-indigo-700 text-white font-bold px-6 shadow-sm shadow-indigo-200 flex items-center gap-2"
            >
              {saving && <Loader2 className="w-4 h-4 animate-spin" />}
              Ya, Simpan
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
