# Master Kepala SatKer

A SatKer can have several Kepala SatKer or Karyawan Loyalis accounts. Each account opens only the SatKer pages Super Admin switched on for it; a Karyawan Loyalis (`loyalis`) account attached to a SatKer keeps its own Portal Karyawan access while gaining the checked SatKer pages. Super Admin manages this on `/dashboard/users?view=master`, the **Master Kepala SatKer** view next to **Daftar Akun**. The API is `/api/admin/satker-master`, Super Admin only.

## Pages per account

`src/lib/satkerHeadPages.ts` is the one list of Kepala SatKer pages (`SATKER_HEAD_PAGES`). Everything that decides whether a head can reach a page reads it:

- the route guard (`ProtectedRoute`, `isSatkerHeadPathAllowed`);
- both Sidebar menus (`pageKey` on each item);
- the uraian tabs (`allowedUraianTabs`, the uraian layout and index, `UraianNavToggles`);
- the landing page (`getRoleHomePath` → `satkerHeadHomePath`);
- the page APIs (`requireSatkerHeadPage` in `src/lib/server/auth.ts`).

| Role | Pages (key) |
|---|---|
| Kepala SatKer Loyalis | Vakasi Tambahan (`vakasi_karyawan`), Kegiatan SatKer (`kegiatan_satker`), Keuangan SatKer (`keuangan_satker`), Surat-Menyurat (`surat_menyurat`), Reservasi Ruang (`reservasi_ruang`), Simulasi Perjalanan (`simulasi_perjalanan`), Interaksi Sosmed (`interaksi_sosmed`) |
| Kepala SatKer Pekarya | Review Kegiatan (`review_kegiatan`, including the Pekarya dashboard), Rekap Uraian (`rekap_uraian`, including Kegiatan SPJ), Presensi Pekarya (`presensi_pekarya`), Kondisi Fasilitas (`kondisi_fasilitas`), Pre-Otorisasi (`pre_otorisasi`), Kelola Reservasi (`kelola_reservasi`) |

- **Which pages an account has.** The ticked pages are stored in `users/{uid}.allowedPages`. An account with no `allowedPages` has every page of its role, which is how every account worked before. Saving with all pages ticked deletes the field, so the account also gets pages added to the role later. At least one page must stay ticked. A role change deletes the field.
- **Job categories still apply.** A tick does not grant a category. Review Kegiatan needs a reviewable category, Kondisi Fasilitas needs KEBERSIHAN or TEKNISI, and Pre-Otorisasi needs SOPIR. A ticked page the account lacks the category for stays out of the menu and is never its landing page.
- **Landing page.** An account lands on the first page in catalog order that it may open. For Loyalis heads that is Vakasi Tambahan; for Pekarya heads it is Review Kegiatan, or Rekap Uraian without a reviewable category.
- **API checks.** Every API that belongs to one page refuses a head without that page, with a 403. An endpoint used by several pages passes once any one of them is on: `/api/pekarya/activities/review` and `/api/driver-journeys/ai-audit` serve both Review Kegiatan and Pre-Otorisasi. Reads that several pages share stay role-gated only: `GET /api/attendance/pekarya` and `uraian-propagation`. Other roles are never narrowed.
- **Firestore rule.** `VakasiTambahan` is written straight from the browser, so the rules also check `headPageAllowed('vakasi_karyawan')`.

## Master SatKer (Kepala SatKer Loyalis)

`SatkerMaster/{satkerId}` holds `name`, `initials`, `memberUids`, `financeUnitId` and `revision`. Pure rules are in `src/lib/satkerMaster.ts`. The server side is `src/lib/server/satkerMaster.ts`, and every change to it runs in one transaction.

- **The id.** It is the slug Surat-Menyurat already keyed letters by: the lower-cased name with other characters turned into `_`, or `satker-<uid>` for an account without a SatKer name. Existing `SatkerLetters` therefore keep matching. The id never changes on rename. `getActorSatker` in `/api/satker-surat` uses `satkerId` when the account has one.
- **Uniqueness.** Name and initials are unique across SatKers, not across accounts, so several accounts can share them.
- **On every member account.** Each member carries `satkerId`, plus `satkerName` and `satkerInitials` copied from the SatKer. Code reading those fields (surat numbering, letterheads, finance initials) works unchanged.
- **Shared data.** Heads of one SatKer share its records:

  | Data | How it is shared |
  |---|---|
  | Kegiatan SatKer and Vakasi | Owner checks compare against the SatKer's members (`satkerPeerUids` on the server, `useSatkerPeerUids` on the page) instead of one uid |
  | Simulasi Perjalanan | Lists by `ownerUid in members` |
  | Reservasi Ruang | `isOwnReservation`; history, actions and letters |
  | Surat-Menyurat | `satkerId` |
  | Keuangan SatKer | The one book (below) |

  Drafts (local proposal drafts, the Simulasi draft) and the saved WhatsApp contact stay per account. Records stay found by the uid that made them, so moving an account to another SatKer takes its records along; the move dialog says so.
- **One book per SatKer.** `financeUnitId` names the SatKer's `SatkerFinancialUnits` book. Adding, moving or removing a member adds or removes its uid in the book's `editorUids`, with a `SatkerFinancialConfigAudit` record. Renaming the SatKer renames the book. A SatKer with no book gets one when a member first opens Keuangan SatKer (`ensureSatkerUnit`), listing every active member. A member Super Admin took off the book is not put back.
- **Who reads it.** A member may `get` its own SatKer document; the page reads the member list from it. Writes go only through the API.

## Super Admin's actions

| Action | What it does |
|---|---|
| `SET_PAGES` | Pages for one account (any Kepala SatKer or SatKer-attached Karyawan Loyalis) |
| `SAVE_SATKER` | Creates a SatKer, or renames it and saves its members' pages, with `expectedRevision` |
| `MOVE_ACCOUNT` | Moves a `satker_head_loyalis` or attaches/moves a `loyalis` account into a SatKer |
| `REMOVE_ACCOUNT` | Detaches a `loyalis` member back to personal Portal Karyawan access only |
| `CREATE_AND_ADD_LOYALIS` | Creates a new `loyalis` account for an active unlinked `Employees_Loyalis` employee and adds them to the SatKer |
| `REGISTER_ACCOUNTS` | Registers heads made before Master SatKer |

Every change writes a `FinancialAuditLogs` record: `USER_PAGES_UPDATED`, `SATKER_CREATED` / `SATKER_UPDATED`, `SATKER_MEMBER_MOVED` or `SATKER_REGISTERED`.

**Registering existing heads.** An account not yet registered works alone, exactly as before. The view lists these accounts with what registering will do (`planSatkerRegistration`):

- If a SatKer with the account's letter id exists, the account joins it.
- Otherwise a SatKer is made from the account's name, initials and book. The book is its own `ownUnitId` book while that still lists it, else the one book it edits.
- A clashing name or initials is reported instead of guessed. So is an account on several books: its SatKer is made with no book linked.

There is no migration script; "Daftarkan semua" does it.

**Account forms.** On Daftar Akun, a Kepala SatKer Loyalis gets a **SatKer** picker (`SatkerPicker`): an existing SatKer, or "SatKer baru…" with name and initials. It replaces the per-account name and initials fields. `/api/admin/users` accepts `satkerId` or `newSatker`. A role changed away from Kepala SatKer Loyalis leaves its SatKer and book.

## Ketua Shift Satpam (shift teams)

The third tab edits the three `SatpamShiftTeams` (Regu 1–3): Super Admin moves members between teams, takes them out or puts unassigned Satpam in, then saves every changed team at once. It does not switch Ketua Shift pages on or off. Rules are in `src/lib/satpamTeams.ts`, the server in `src/lib/server/satpamTeams.ts`, the API in `/api/admin/satpam-teams` (GET for the editor; POST `{ teams, reason }`, each with the `expected` roster it was loaded with).

- **Nine members, always.** The duty plan rotation needs a Ketua plus nine, so a save is refused until every changed team is at nine. Duplicates are judged on the teams as they will be, which is what lets two teams exchange members.
- **Ketua.** Changed on the account's Edit dialog (Daftar Akun), not here. That dialog posts one team (`{ teamId, ketuaShiftId, memberEmployeeIds, reason }`) to the same API.
- **Duty plans republish themselves.** In the same transaction, every `published`, `pending_backfill_review` or `stale` plan of a moved team, for the current Pekarya period or later in a month that is not `closed`, is rewritten: a newcomer takes over the posts, Libur days, Pos 9 role and seed rotation of whoever left (`satpamSubstitutions`), so manual day edits survive and next month's automatic plan continues from it. The Ketua publishes nothing. Days that have started or been reported keep their guards; the new members apply from the day after the latest shift any moved team has started, so nobody is on duty twice that day. A month with a locked slip is left as it was and named in the save message. Saving a team unchanged rewrites nothing.
- **A date is reported by that day's guards.** The report form (`/api/satpam/config`), the report and its approval take the team from the plan day (`satpamReportRoster`), not from the plan's latest roster. A day kept from before a change is paid to the people who served it as regu members, not as outside substitutes.
- **Jadwal Regu uses the current team.** `/api/satpam/config` returns `currentMemberEmployeeIds` for planning, and the planner drops a stale or saved arrangement naming someone who has left.

## Deploy and test

- **Rules.** Publish `Current_Firestore_Rules.md` before use. It adds `SatkerMaster` get/list and the `VakasiTambahan` page check.
- **Unit tests.** `tsx --test src/lib/satkerHeadPages.test.ts src/lib/satkerMaster.test.ts src/lib/roleHome.test.ts src/lib/satpamTeams.test.ts`, all part of `npm test`. `npm run test:satpam-team-move:integration` (Auth + Firestore emulators; needs Java) moves members through the real API and approves reports before and after the change without anyone publishing.
