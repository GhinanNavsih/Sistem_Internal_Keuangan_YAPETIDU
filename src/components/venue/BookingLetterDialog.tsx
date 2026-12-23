"use client";

import { useEffect, useState } from 'react';
import { Download, FileText, Loader2 } from 'lucide-react';
import { Callout } from '@/components/ui/callout';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { authenticatedJson } from '@/lib/payroll/client';
import { cn } from '@/lib/utils';

/** Applicants upload these files, so only these types are ever shown; anything else is download-only. */
const VIEWABLE_TYPES = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/gif'];

interface Letter {
  name: string;
  /** null: the file could not be read. */
  url: string | null;
  type: string | null;
}

function toLetter(file: { name: string; base64: string }): Letter {
  const comma = file.base64.indexOf(',');
  const header = file.base64.slice(0, comma).toLowerCase();
  if (comma < 0 || !header.startsWith('data:') || !header.endsWith(';base64')) {
    return { name: file.name, url: null, type: null };
  }
  const declared = header.slice('data:'.length).split(';')[0];
  const type = declared === 'image/jpg' ? 'image/jpeg' : declared;
  const viewable = VIEWABLE_TYPES.includes(type);
  try {
    const bytes = Uint8Array.from(atob(file.base64.slice(comma + 1)), (char) => char.charCodeAt(0));
    const blob = new Blob([bytes], { type: viewable ? type : 'application/octet-stream' });
    return { name: file.name, url: URL.createObjectURL(blob), type: viewable ? type : null };
  } catch {
    return { name: file.name, url: null, type: null };
  }
}

function LetterViewer({ bookingId }: { bookingId: string }) {
  const [letters, setLetters] = useState<Letter[] | null>(null);
  const [active, setActive] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    let opened: Letter[] = [];
    const release = () => opened.forEach((letter) => letter.url && URL.revokeObjectURL(letter.url));
    authenticatedJson<{ files: { name: string; base64: string }[] }>(
      `/api/venue-management/surat?id=${encodeURIComponent(bookingId)}`,
    )
      .then(({ files }) => {
        if (cancelled) return;
        opened = files.map(toLetter);
        setLetters(opened);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Surat gagal dimuat.');
      });
    return () => {
      cancelled = true;
      release();
    };
  }, [bookingId]);

  if (error) return <Callout tone="error">{error}</Callout>;
  if (!letters) {
    return (
      <p className="flex min-h-60 items-center justify-center gap-2 text-sm text-slate-500">
        <Loader2 className="size-4 animate-spin" /> Memuat surat…
      </p>
    );
  }
  const letter = letters[active];
  if (!letter) return <Callout tone="info">Tidak ada berkas surat pada pengajuan ini.</Callout>;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {letters.length > 1 ? (
          <div role="tablist" aria-label="Berkas surat" className="flex min-w-0 gap-4 overflow-x-auto">
            {letters.map((item, index) => (
              <button
                key={index}
                type="button"
                role="tab"
                aria-selected={index === active}
                onClick={() => setActive(index)}
                className={cn(
                  'max-w-48 cursor-pointer truncate border-b-2 pb-1 text-xs!',
                  index === active ? 'border-indigo-600 text-slate-900' : 'border-transparent text-slate-500 hover:text-slate-800',
                )}
              >
                {item.name}
              </button>
            ))}
          </div>
        ) : (
          <span className="min-w-0 truncate text-xs text-slate-500">{letter.name}</span>
        )}
        {letter.url && (
          <a
            href={letter.url}
            download={letter.name}
            className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-indigo-600 hover:underline"
          >
            <Download className="size-3.5" /> Unduh
          </a>
        )}
      </div>
      {letter.url && letter.type === 'application/pdf' ? (
        <iframe src={letter.url} title={letter.name} className="h-[70vh] w-full rounded-md border border-slate-200" />
      ) : letter.url && letter.type ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={letter.url} alt={letter.name} className="max-h-[70vh] w-full rounded-md border border-slate-200 object-contain" />
      ) : (
        <Callout tone="warning">
          {letter.url ? 'Berkas ini tidak dapat ditampilkan di sini. Unduh untuk membukanya.' : 'Berkas surat ini rusak dan tidak dapat dibuka.'}
        </Callout>
      )}
    </div>
  );
}

export default function BookingLetterDialog({ bookingId, onClose }: { bookingId: string | null; onClose: () => void }) {
  return (
    <Dialog open={bookingId !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-1rem)] w-[calc(100%-1rem)] max-w-none overflow-y-auto rounded-md border-none bg-white p-5 shadow-2xl sm:max-w-3xl sm:p-6">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-bold text-slate-900"><FileText className="size-5 shrink-0 text-indigo-600" /> Surat Peminjaman</DialogTitle>
        </DialogHeader>
        {bookingId && <LetterViewer key={bookingId} bookingId={bookingId} />}
      </DialogContent>
    </Dialog>
  );
}
