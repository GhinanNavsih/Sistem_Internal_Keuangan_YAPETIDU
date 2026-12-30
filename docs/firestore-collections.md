# Firestore collections

## Database Collections (Firestore)

**Primary app** (`db`/`adminDb`) unless noted. ~44 active top-level collections; grouped by domain:

**Employee master data**: `Employees_WhiteCollar`, `Employees_BlueCollar`, `Employees_Loyalis` (nested `personal_info.*`), `JabatanStruktural` (position lookup).

**Salary matrices** — four independently-versioned top-level collections (each keyed by a version doc like `2026_v1` with a `rows` subcollection + `_config.activeVersion`): `SalaryMatrix` (blue-collar gapok), `SalaryMatrix_WhiteCollar` (white-collar gapok), `SalaryMatrix_Functional` (functional allowance tiers), `SalaryMatrix_Kepangkatan` (rank/promotion allowance).

**Attendance / presence**: `LoyalisPresence` (monthly import, keyed by period), `LoyalisPresenceCorrections`, `AttendanceImports` (blue-collar/Pekarya raw import batches), `PekaryaAttendancePublications` (per period+category record of what the automatic attendance sync last wrote into `UraianGaji`: revisions, `sourceFingerprint`, `heldEmployeeIds`, `publishMode: 'automatic'`), `PekaryaAttendanceSyncStates` (server-only outcome of the last sync per period+category: `status` ok/failed, `error`, `heldEmployees`, `propagatedFingerprint`; read by `GET /api/attendance/pekarya`), `GantiLiburRequests` + `GantiLiburRequestRevisions` (Loyalis compensatory day off, server-only; see `docs/features/payroll-library.md`).

**Activity / SPJ reporting**: `ActivityReports` (SOPIR/SATPAM/PEKARYA activity & journey submissions), `ActivityReportRevisions` (audit trail), `ActivityReportsIndex` / `PekaryaActivityIndexes` (dedup indexes), `KegiatanSpj` (per-event SPJ fees), `DriverJourneys` (driver trip records), `DriverPiketSchedules` (driver standby roster), `ProposalKegiatan` (combined Kegiatan SatKer proposals and LPJ; client page `/dashboard/payroll/uraian/kegiatan-satker`), `VakasiTambahan` (supplemental duty allowance events, filtered by `period`), `UraianGaji` (itemized pay component breakdown; a Pekarya entry may carry `attendanceHold: { reason: 'NIPY_MISSING' | 'NIPY_DUPLICATE' }`, which keeps it off slips until the NIPY is unique).

**Satpam duty/shift**: `SatpamDutyPlans` (8-day rotation plans), `SatpamShiftTeams`, `ShiftOccurrences` (materialized per-date/post/team shifts), `GuardDutyIndexes` (dedup index), `SatpamAbsenceRequestRevisions`.

**Payroll core**: `PayrollPeriods`, `PayrollSlipStates` (per-employee-per-period slip — holds the earnings/deductions/taxes money rows, not just a status; doc id `{period}_{employeeId}`, shape in `PayrollSlipStateDocument`. Writable statuses are draft/locked/payment_created/paid (`PayrollStatus`); `confirmed` is read-only legacy that `isImmutablePayrollStatus` and the employee payslip query still honour; `pending` is not a slip status — it belongs to `PayrollCorrectionRequests`), `PayrollPayments`, `PayrollLedgerEntries`, `PayrollDeliveryEvents` (email delivery idempotency), `PayrollHolidayCalendars`, `PayrollCorrectionRequests`, `PayrollHistoricalCorrections`, `PayrollKoperasiProgressions` (payroll↔Koperasi bridge saga state), `FinancialIdempotencyKeys`, `FinancialAuditLogs`.

**BanSos**: `BansosRequests` (server-only; one doc per Ajuan Duka / Melahirkan, see `docs/features/santunan-bansos.md`).

**Bonus Triwulan**: `SenamPagi` (server-only; one doc per month: sessions keyed by date, each listing who was present) and `BonusTriwulan` (server-only; one doc per month: who was paid). See `docs/features/bonus-triwulan.md`.

**Tugas Loyalis**: `LoyalisTasks` (server-only; one doc per task Super Admin gives a Loyalis, keyed by the `Employees_Loyalis` id in `assigneeEmployeeId`, see `docs/features/loyalis-tasks.md`).

**Interaksi Sosmed**: `LoyalisSocialHandles` (server-only; one doc per `Employees_Loyalis` id with the handle each Loyalis registered per platform, written by the import script) and `SocialPosts` (server-only; one doc per HuMas post, keeping per imported interaction kind the Loyalis found in the list, see `docs/features/social-interactions.md`).

**Admin / auth / misc**: `users` (one per login account; `personEmployeeId` names the employee it belongs to, for role switching, see `docs/features/account-switching.md`); a Kepala SatKer account may carry `allowedPages`, the pages Super Admin switched on (absent means all, `src/lib/satkerHeadPages.ts`); a Kepala SatKer Loyalis account also carries `satkerId` (its Master SatKer) and `satkerName` / `satkerInitials` copied from it, the SatKer code in Surat Keluar numbers, `SatkerMaster` (one doc per SatKer of Kepala SatKer Loyalis accounts: `name`, `initials` unique per SatKer, `memberUids`, `financeUnitId`; a member may get its own; written only by `/api/admin/satker-master` and `/api/admin/users`, see `docs/features/satker-head-master.md`), `EmpEditLog`, `admin_impersonation_sessions`, `audit_logs`, `reactivation_tokens`, `VenueReservationContacts` (server-only; one doc per account holding the WhatsApp number and unit name last used for a venue booking), `DriverJourneySimulations` (server-only; one doc per saved Simulasi Biaya Perjalanan) and `DriverRouteQuotes` (server-only; Google route + toll answers keyed by a hash of the route points, reused for 7 days).

**Koperasi enrollment (primary app, server-only)**: `KoperasiEnrollments` reserves an employee's registration and first payroll month; `KoperasiMemberEnrollments` reserves member ownership across employee collections. Both use the default-deny browser rules.

**System status (server-only)**: `SystemStatus/storageUsage` caches the Storage total shown on the Super Admin dashboard. Default-deny browser rules.

**`Koperasi Unipdu` (secondary Firebase app)**: accessed via `secondaryApp`/`secondaryDb` (client) and `koperasiAdminDb()` in `src/lib/koperasi-admin.ts` (server, separate service-account credential). Collections: `simpanPinjam` (loans), `users` (member records, with optional `payrollSavings` policy), `payrollSavingsProgressions` (one savings credit receipt per member/payroll month), `tabunganLogs`, `tabunganLogsPerUser`, and `counters/memberNumber` (shared atomic number allocation). SAKU writes use `koperasiAdminDb()`; the Koperasi bridge owns atomic payroll credits.

**`SIMPEL UNIPDU` (third Firebase project, `peminjaman-fasilitas-be85b`)**: the campus facility-lending app (separate repo `~/Documents/simpel-unipdu`, client-only Next.js, no server of its own). Accessed only server-side via `simpelAdminDb()` in `src/lib/simpel-admin.ts` (key: `simpel-service-account.json`, `SIMPEL_SERVICE_ACCOUNT`, or `SIMPEL_CLIENT_EMAIL` + `SIMPEL_PRIVATE_KEY`; the project comes from the key, so a scratch key means a scratch project). SAKU reads `simpel_gedung`, `simpel_fasilitas`, `simpel_bookings`, `simpel_maintenance`, and writes `simpel_bookings` (reservations, Kelola Reservasi's decisions and handovers, return checks), `simpel_emails` (SIMPEL's in-app notification bell), `simpel_saku_locks` (per-date transaction lock, SAKU-only), and — from Pemeriksaan Ruang only — `simpel_maintenance` (repair log), stock fields of `simpel_fasilitas` and the `inventarisList`/`ruanganList` arrays of `simpel_gedung`.

Legacy/migration-only collections (`MasterData`, unsuffixed `Employees`) exist only in one-off `scripts/`, superseded by the collections above — don't treat them as live schema.
