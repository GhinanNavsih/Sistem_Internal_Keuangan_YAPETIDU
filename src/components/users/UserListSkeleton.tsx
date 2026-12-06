import { TableCell, TableRow } from '@/components/ui/table';

/**
 * Placeholder rows for the first load of the user management lists. They keep
 * each table's real columns, so the page does not jump when the data arrives.
 * Later reloads (after a save) keep showing the current rows instead.
 */

function Bar({ className }: { className: string }) {
  return <div className={`rounded-sm bg-slate-200/80 animate-pulse ${className}`} />;
}

/** Rows shaped like Daftar Akun: avatar + name, email, role badge, SatKer, actions. */
export function UserRowsSkeleton({ count = 6 }: { count?: number }) {
  return (
    <>
      {Array.from({ length: count }).map((_, index) => (
        <TableRow key={index} className="border-slate-50" aria-hidden="true">
          <TableCell className="pl-8 py-4.5">
            <div className="flex items-center gap-3">
              <div className="size-8 shrink-0 rounded-full bg-slate-200/80 animate-pulse" />
              <Bar className="h-3.5 w-36" />
            </div>
          </TableCell>
          <TableCell><Bar className="h-3 w-44" /></TableCell>
          <TableCell><Bar className="h-5 w-28" /></TableCell>
          <TableCell>
            <div className="space-y-1.5">
              <Bar className="h-3 w-32" />
              <Bar className="h-2.5 w-24 bg-slate-100" />
            </div>
          </TableCell>
          <TableCell className="pr-8">
            <div className="flex justify-end gap-1.5">
              {Array.from({ length: 4 }).map((__, button) => (
                <div key={button} className="size-8 rounded-sm bg-slate-100 animate-pulse" />
              ))}
            </div>
          </TableCell>
        </TableRow>
      ))}
    </>
  );
}

/** Rows shaped like a Master Kepala SatKer table: icon + two-line name, two text cells, one action. */
export function MasterRowsSkeleton({ count = 5 }: { count?: number }) {
  return (
    <>
      {Array.from({ length: count }).map((_, index) => (
        <TableRow key={index} className="border-slate-50" aria-hidden="true">
          <TableCell className="pl-8 py-4.5">
            <div className="flex items-center gap-3">
              <div className="size-8 shrink-0 rounded-sm bg-slate-200/80 animate-pulse" />
              <div className="space-y-1.5">
                <Bar className="h-3.5 w-48" />
                <Bar className="h-2.5 w-12 bg-slate-100" />
              </div>
            </div>
          </TableCell>
          <TableCell className="py-4.5">
            <div className="flex items-center gap-1.5">
              <Bar className="h-3 w-36" />
              <Bar className="h-4 w-20 bg-slate-100" />
            </div>
          </TableCell>
          <TableCell className="py-4.5"><Bar className="h-3 w-32" /></TableCell>
          <TableCell className="pr-8 py-4.5">
            <div className="ml-auto h-7 w-20 rounded-sm bg-slate-100 animate-pulse" />
          </TableCell>
        </TableRow>
      ))}
    </>
  );
}

/** Three shift team cards: header, Ketua, nine member rows. */
export function SatpamTeamsSkeleton() {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 p-6" aria-hidden="true">
      {Array.from({ length: 3 }).map((_, team) => (
        <div key={team} className="p-4 rounded-md bg-slate-50 border border-slate-100 space-y-3">
          <div className="flex items-center justify-between">
            <Bar className="h-3 w-16" />
            <Bar className="h-4 w-20" />
          </div>
          <div className="h-14 rounded-md bg-slate-200/60 animate-pulse" />
          <div className="h-9 rounded-md bg-slate-200/60 animate-pulse" />
          <div className="space-y-1.5">
            {Array.from({ length: 9 }).map((__, member) => (
              <div key={member} className="h-11 rounded-sm border border-slate-200/80 bg-white px-3 flex items-center gap-2">
                <Bar className="h-3 flex-1" />
                <Bar className="h-6 w-24 bg-slate-100" />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** A count placeholder for tab labels and totals while the first load runs. */
export function CountSkeleton() {
  return <span aria-hidden="true" className="inline-block h-3 w-5 translate-y-0.5 rounded-sm bg-slate-200/80 animate-pulse" />;
}
