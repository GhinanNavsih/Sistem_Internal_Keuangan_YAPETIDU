import { parseClassSessions, type ClassSession } from '@/lib/classSchedule';

/**
 * Asks SIAKAD which rooms have classes between two dates (its
 * `GET /api/peminjaman-ruang/jadwal-kelas`, see `docs/simpel-reservations.md`
 * in the Siakad repo). Read-only, with a key the two servers share.
 *
 * `null` means the schedule could not be checked. That never stops a booking or
 * an approval, but the pages say so.
 */
export type ClassLoader = (from: string, until: string) => Promise<ClassSession[] | null>;

const DEFAULT_URL = 'https://siakad.unipdu.ac.id/api/peminjaman-ruang/jadwal-kelas';
const TIMEOUT_MS = 5_000;

export const loadClassSessions: ClassLoader = async (from, until) => {
  const key = process.env.SAKU_SCHEDULE_KEY?.trim();
  if (!key) return null;
  const url = new URL(process.env.SIAKAD_SCHEDULE_URL?.trim() || DEFAULT_URL);
  url.searchParams.set('from', from);
  url.searchParams.set('until', until);
  try {
    const response = await fetch(url, {
      headers: { 'X-API-Key': key },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`SIAKAD answered ${response.status}.`);
    return parseClassSessions(await response.json());
  } catch (error) {
    console.error('SIAKAD class schedule unavailable:', error instanceof Error ? error.message : error);
    return null;
  }
};
