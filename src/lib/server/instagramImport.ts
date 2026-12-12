import admin, { adminDb } from '@/lib/firebase-admin';
import { buildHandleIndex, matchInteractionList, isPeriodToken } from '@/lib/socialInteractions';
import { HttpError, type AuthenticatedProfile } from '@/lib/server/auth';
import { loadActiveLoyalis, loadRegisteredHandles, registrationsFor, SOCIAL_POSTS_COLLECTION } from '@/lib/server/socialInteractions';

type Media = { id: string; timestamp: string; caption?: string; permalink: string };
type Comment = { id: string; username?: string };
type GraphPage<T> = { data?: T[]; paging?: { next?: string } };
const MAX_PAGES = 100;

export function instagramPostKey(url: string): string {
  try {
    const parsed = new URL(url);
    if (!['instagram.com', 'www.instagram.com'].includes(parsed.hostname.toLowerCase())) return '';
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (!['p', 'reel', 'reels', 'tv'].includes(parts[0]) || !parts[1]) return '';
    return parts[1];
  } catch { return ''; }
}

export async function graphPages<T>(url: string, token: string, fetcher: typeof fetch = fetch): Promise<T[]> {
  const rows: T[] = [];
  const seen = new Set<string>();
  for (let count = 0; url; count++) {
    if (count >= MAX_PAGES) throw new Error('Terlalu banyak halaman Instagram.');
    const next = new URL(url);
    if (next.protocol !== 'https:' || next.hostname !== 'graph.facebook.com' || next.port || next.username || next.password || seen.has(next.toString())) throw new Error('Halaman Instagram tidak valid.');
    seen.add(next.toString());
    // Meta may include the token in its pagination URL. Never rely on it or log it.
    next.searchParams.delete('access_token');
    const response = await fetcher(next, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
    if (!response.ok) throw new Error('Instagram tidak dapat dibaca. Periksa kembali koneksi dan izin akun.');
    const page = await response.json() as GraphPage<T>;
    if (!Array.isArray(page.data)) throw new Error('Respons Instagram tidak lengkap.');
    rows.push(...page.data);
    if (rows.length > 20000) throw new Error('Jumlah data Instagram melebihi batas sinkronisasi.');
    url = page.paging?.next || '';
  }
  return rows;
}

async function accessToken(): Promise<string> {
  const name = process.env.META_INSTAGRAM_TOKEN_SECRET;
  if (!name || !/^projects\/[a-z0-9-]+\/secrets\/[a-zA-Z0-9_-]+$/.test(name)) throw new Error('Koneksi Instagram belum dikonfigurasi.');
  // Local Firebase service accounts may not have access to production secrets.
  // Use the developer's application-default credentials locally; hosting uses its runtime identity.
  const credential = process.env.NODE_ENV === 'development' ? admin.credential.applicationDefault() : admin.app().options.credential;
  if (!credential) throw new Error('Kredensial server tidak tersedia.');
  const google = await credential.getAccessToken();
  const res = await fetch(`https://secretmanager.googleapis.com/v1/${name}/versions/latest:access`, { headers: { Authorization: `Bearer ${google.access_token}` }, cache: 'no-store' });
  if (!res.ok) throw new Error('Token Instagram tidak tersedia.');
  const body = await res.json() as { payload?: { data?: string } };
  const token = Buffer.from(body.payload?.data || '', 'base64').toString('utf8');
  if (!token) throw new Error('Token Instagram tidak tersedia.');
  return token;
}

export async function syncInstagram(period: string, actor: AuthenticatedProfile, options?: { token: string; fetcher: typeof fetch }) {
  if (!isPeriodToken(period)) throw new HttpError(400, 'Periode tidak valid.');
  const account = process.env.META_INSTAGRAM_ACCOUNT_ID;
  if (!account || !/^\d+$/.test(account)) throw new HttpError(503, 'Akun Instagram belum dikonfigurasi.');
  const token = options?.token ?? await accessToken();
  const [year, month] = period.split('-').map(Number);
  // Query a padded window, then apply the exact Jakarta calendar month below.
  const since = Math.floor((Date.UTC(year, month - 1, 1) - 86_400_000) / 1000);
  const until = Math.floor((Date.UTC(year, month, 1) + 86_400_000) / 1000);
  const params = new URLSearchParams({ fields: 'id,caption,permalink,timestamp', limit: '100', since: String(since), until: String(until) });
  const url = `https://graph.facebook.com/v27.0/${account}/media?${params}`;
  const allMedia = await graphPages<Media>(url, token, options?.fetcher);
  const selected = allMedia.filter((post) => {
    const date = new Date(post.timestamp);
    return !Number.isNaN(date.getTime()) && new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(date).slice(0, 7) === period;
  });
  const active = await loadActiveLoyalis(adminDb);
  const registrations = await loadRegisteredHandles(adminDb, new Set(active.map((a) => a.id)));
  const index = buildHandleIndex(registrationsFor('instagram', registrations));
  let saved = 0, skipped = 0;
  for (const post of selected) {
    if (!/^\d+$/.test(post.id) || !instagramPostKey(post.permalink)) { skipped++; continue; }
    let comments: Comment[] | null = null;
    try {
      const result = await graphPages<Comment>(`https://graph.facebook.com/v27.0/${post.id}/comments?fields=id,username&limit=50`, token, options?.fetcher);
      if (result.every((comment) => !!comment.username)) comments = result;
    } catch {
      // Save the post as incomplete so it cannot silently count as complete.
    }
    const match = comments && matchInteractionList(comments.map((c) => c.username!), index);
    const postedOn = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date(post.timestamp));
    const label = (post.caption || '').replace(/\s+/g, ' ').trim().slice(0, 120) || `Instagram ${postedOn}`;
    const done = await adminDb.runTransaction(async (tx) => {
      const snapshot = await tx.get(adminDb.collection(SOCIAL_POSTS_COLLECTION).where('period', '==', period));
      const candidates = snapshot.docs.filter((doc) => doc.data().platform === 'instagram' && (doc.data().instagramMediaId === post.id || instagramPostKey(String(doc.data().url || '')) === instagramPostKey(post.permalink)));
      if (candidates.length > 1) return false;
      const ref = candidates[0]?.ref || adminDb.collection(SOCIAL_POSTS_COLLECTION).doc(`ig${post.id}`);
      const current = await tx.get(ref);
      const data = current.data();
      if (data && (data.platform !== 'instagram' || (data.instagramMediaId && data.instagramMediaId !== post.id))) return false;
      // Never overwrite a manually imported comment list.
      const manualComment = data?.imported?.comment && data.imported.comment.source !== 'instagram_api';
      const now = new Date();
      const importedComment = match && { employeeIds: match.employeeIds, rows: match.rows, accounts: match.accounts, unmatched: match.unmatched.length, ambiguous: match.ambiguous.length, importedAt: now, importedByUid: actor.uid, source: 'instagram_api' };
      if (current.exists) {
        const updates: Record<string, unknown> = { instagramMediaId: post.id, updatedAt: now };
        if (!manualComment && importedComment) updates['imported.comment'] = importedComment;
        if (!manualComment && !importedComment && data?.imported?.comment) updates['imported.comment'] = admin.firestore.FieldValue.delete();
        tx.update(ref, updates);
      } else tx.create(ref, { platform: 'instagram', label, url: post.permalink, postedOn, period, instagramMediaId: post.id, imported: importedComment ? { comment: importedComment } : {}, createdAt: now, updatedAt: now, createdByUid: actor.uid });
      return !!manualComment || !!importedComment;
    });
    if (done) saved++; else skipped++;
  }
  return { found: selected.length, saved, skipped };
}
