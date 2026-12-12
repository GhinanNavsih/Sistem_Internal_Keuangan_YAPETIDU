rules_version = '2';

// ===============================================================
// Assumed Data Model (SatKer-attached Loyalis & Core Payroll)
// ===============================================================
//
// Collection: users/{uid} (Admin SDK write-only; client writes denied)
// Fields:
//   - role: string (required, supportedRole)
//   - disabled: bool (optional, default false)
//   - satkerId: string (optional, non-empty SatkerMaster ID for satker_head_loyalis or SatKer-attached loyalis)
//   - satkerName: string (optional)
//   - satkerInitials: string (optional)
//   - allowedPages: list<string> | null (optional; missing/null = all pages of effective head role)
//   - linkedEmployeeId: string (optional, personal employee record ID)
//   - permittedCategories: list<string> (optional, Pekarya categories / department)
//
// Collection: SatkerMaster/{satkerId} (Admin SDK write-only)
// Fields:
//   - name: string, initials: string, memberUids: list<string>, financeUnitId: string|null, revision: int
//
// Collection: VakasiTambahan/{docId}
//   - Client writes by isSatkerHeadLoyalis() require headPageAllowed('vakasi_karyawan'),
//     open period, non-server-owned docId/sourceKind, status in ['draft', 'revision_needed'],
//     and validated draft fields. Approvals/reviews/deletions go through Admin SDK APIs.
//
// Collections: SalaryMatrix*, UraianGaji, LoyalisPresence, PelaporanKegiatan, ProposalKegiatan,
//   LoyalisPresenceCorrections, Settings, SatpamShiftTeams — see inline collection comments.
// ===============================================================

service cloud.firestore {
  match /databases/{database}/documents {
    function signedIn() {
      return request.auth != null;
    }

    function supportedRole(role) {
      return role in [
        'super_admin',
        'finance_verifier',
        'satker_head',
        'satker_head_loyalis',
        'loyalis_admin',
        'honorer',
        'loyalis',
        'ketua_shift_satpam',
        // Retired ids merged into loyalis_admin; kept until every profile is
        // migrated (npm run migrate:loyalis-admin-role -- --apply).
        'employee_admin',
        'loyalis_presence_admin'
      ];
    }

    function profile() {
      return get(/databases/$(database)/documents/users/$(request.auth.uid)).data;
    }

    function isActiveProfile(p) {
      return p.get('disabled', false) == false &&
        supportedRole(p.get('role', ''));
    }

    function hasProfile() {
      return signedIn() &&
        exists(/databases/$(database)/documents/users/$(request.auth.uid)) &&
        isActiveProfile(profile());
    }

    function roleIs(role) {
      return hasProfile() && profile().get('role', '') == role;
    }

    function isSuperAdmin() {
      return roleIs('super_admin');
    }

    // Employee master data plus Loyalis presence. The retired ids it replaced
    // still count until every profile is migrated.
    function isLoyalisAdmin() {
      return hasProfile() &&
        profile().get('role', '') in ['loyalis_admin', 'employee_admin', 'loyalis_presence_admin'];
    }

    function isFinanceVerifier() {
      return roleIs('finance_verifier');
    }

    function isFinanceRole() {
      return hasProfile() &&
        profile().get('role', '') in ['super_admin', 'finance_verifier'];
    }

    // Dedicated Kepala SatKer Loyalis accounts, or Karyawan Loyalis accounts
    // attached to a Master SatKer via a non-empty string satkerId.
    function isSatkerHeadLoyalisProfile(p) {
      let role = p.get('role', '');
      let satkerId = p.get('satkerId', '');
      return role == 'satker_head_loyalis' ||
        (role == 'loyalis' && satkerId is string && satkerId.trim().size() > 0);
    }

    function isSatkerHeadLoyalis() {
      return hasProfile() && isSatkerHeadLoyalisProfile(profile());
    }

    function isSatkerRoleProfile(p) {
      return p.get('role', '') == 'satker_head' ||
        isSatkerHeadLoyalisProfile(p);
    }

    function isSatkerRole() {
      return hasProfile() && isSatkerRoleProfile(profile());
    }

    function ownsEmployee(employeeId) {
      return hasProfile() && ownsEmployeeProfile(profile(), employeeId);
    }

    function ownsEmployeeProfile(p, employeeId) {
      let linked = p.get('linkedEmployeeId', '');
      return linked is string && linked.size() > 0 && linked == employeeId;
    }

    function hasCategory(category) {
      return hasProfile() && hasCategoryProfile(profile(), category);
    }

    function hasCategoryProfile(p, category) {
      let cats = p.get('permittedCategories', []);
      return cats is list && category in cats;
    }

    // Kepala SatKer (including SatKer-attached Loyalis): a page Super Admin
    // switched on for the account (Master Kepala SatKer, src/lib/satkerHeadPages.ts).
    // Missing or null allowedPages means every page of the role.
    function headPageAllowedProfile(p, page) {
      let role = p.get('role', '');
      let pages = p.get('allowedPages', null);
      return (role == 'satker_head' || isSatkerHeadLoyalisProfile(p)) &&
        (pages == null || (pages is list && page in pages));
    }

    function headPageAllowed(page) {
      return hasProfile() && headPageAllowedProfile(profile(), page);
    }

    function isValidOptionalBoundedString(data, key, maxLen) {
      let val = data.get(key, null);
      return val == null || (val is string && val.size() <= maxLen);
    }

    function isValidSatkerVakasiDraft(data) {
      return data.get('status', '') in ['draft', 'revision_needed'] &&
        isValidOptionalBoundedString(data, 'eventName', 300) &&
        isValidOptionalBoundedString(data, 'departmentUnit', 200) &&
        isValidOptionalBoundedString(data, 'reportFileUrl', 2000) &&
        isValidOptionalBoundedString(data, 'reportFileName', 300) &&
        isValidOptionalBoundedString(data, 'submittedBy', 128) &&
        isValidOptionalBoundedString(data, 'submittedByName', 200) &&
        isValidOptionalBoundedString(data, 'submittedByEmail', 200) &&
        (!('isEndOfMonth' in data) || data.isEndOfMonth is bool) &&
        (!('totalPayout' in data) || (data.totalPayout is number && data.totalPayout >= 0)) &&
        (!('eventWorkers' in data) || (data.eventWorkers is map && data.eventWorkers.size() <= 250));
    }

    function canSatkerWriteVakasiProfile(p, isCreate) {
      return p.get('role', '') in ['finance_verifier', 'super_admin'] ||
        (
          isSatkerHeadLoyalisProfile(p) &&
          headPageAllowedProfile(p, 'vakasi_karyawan') &&
          (
            isCreate
              ? request.resource.data.get('submittedBy', request.auth.uid) == request.auth.uid
              : (
                  resource.data.get('status', 'approved') in ['draft', 'revision_needed'] &&
                  request.resource.data.get('submittedBy', null) == resource.data.get('submittedBy', null)
                )
          ) &&
          isValidSatkerVakasiDraft(request.resource.data)
        );
    }

    function canSatkerWriteVakasi(isCreate) {
      return hasProfile() && canSatkerWriteVakasiProfile(profile(), isCreate);
    }

    function isFinalSlipStatus(status) {
      return status in ['confirmed', 'locked', 'payment_created', 'paid'];
    }

    function periodIsOpen(period) {
      return period is string &&
        period.matches('^\\d{4}-\\d{2}$') &&
        (
          !exists(/databases/$(database)/documents/PayrollPeriods/$(period)) ||
          get(/databases/$(database)/documents/PayrollPeriods/$(period))
            .data.get('attendanceStatus', 'open') != 'closed'
        );
    }

    function createsOpenPeriodRecord() {
      return periodIsOpen(request.resource.data.get('period', ''));
    }

    function updatesOpenPeriodRecord() {
      return request.resource.data.get('period', '') ==
          resource.data.get('period', '') &&
        periodIsOpen(resource.data.get('period', ''));
    }

    function deletesOpenPeriodRecord() {
      return periodIsOpen(resource.data.get('period', ''));
    }

    match /users/{uid} {
      // Profile bootstrap must not depend on hasProfile(), otherwise the first
      // profile read after Firebase Authentication becomes circular. A user can
      // fetch only their own document; listing profiles remains super-admin only.
      allow get: if signedIn() && (request.auth.uid == uid || isSuperAdmin());
      allow list: if isSuperAdmin();
      allow create, update, delete: if false;
      match /satkerFinancialNotifications/{notificationId} {
        allow read, write: if false;
      }
    }

    // Master SatKer: the SatKer of Kepala SatKer Loyalis and SatKer-attached
    // Loyalis accounts. A member reads its own SatKer for the member list
    // (shared Kegiatan SatKer and Vakasi); only /api/admin/satker-master and
    // /api/admin/users write it.
    match /SatkerMaster/{satkerId} {
      allow get: if isSuperAdmin() ||
        (isSatkerHeadLoyalis() && profile().get('satkerId', '') == satkerId);
      allow list: if isSuperAdmin();
      allow create, update, delete: if false;
    }

    // The accounting module uses authenticated server APIs so no browser can
    // rewrite journal lines, opening balances, approvals, or audit history.
    match /SatkerFinancialUnits/{unitId} { allow read, write: if false; }
    match /SatkerFinancialAccounts/{code} { allow read, write: if false; }
    match /SatkerFinancialCatalogMeta/{id} { allow read, write: if false; }
    match /SatkerFinancialConfigAudit/{id} { allow read, write: if false; }
    match /SatkerFinancialYears/{yearId} {
      allow read, write: if false;
      match /entries/{entryId} { allow read, write: if false; }
      match /reports/{monthId} { allow read, write: if false; }
      match /reportRevisions/{revisionId} { allow read, write: if false; }
      match /audit/{eventId} { allow read, write: if false; }
    }

    // Read-only compatibility for historical employee references. New records
    // belong in the typed employee collections below.
    match /Employees/{employeeId} {
      allow read: if hasProfile();
      allow write: if false;
    }

    // Employee documents contain bank and salary data. Employees can read only
    // their own record. Ketua Shift receives a redacted directory from the API.
    // Golongan (salary grade — academic_and_tier.level_code / salaryProfile.
    // salaryGradeCode) is base-salary-sensitive: Loyalis Admin keeps full
    // write access to these collections but may never set or change it, only
    // the payroll roles may. Reads stay whole-document (Firestore rules cannot
    // redact one field), so this pins the write side only.
    match /Employees_BlueCollar/{employeeId} {
      allow read: if hasProfile();
      allow create: if (
        isFinanceRole() ||
        (isLoyalisAdmin() &&
          request.resource.data.get('salaryProfile', {}).get('salaryGradeCode', '') == '')
      ) &&
        request.resource.data.get('koperasiAuthUid', null) == null &&
        request.resource.data.get('koperasiUserId', null) == null &&
        !request.resource.data.keys().hasAny(['nipy', 'nipyAssignment', 'conversion']);
      // `conversion` is written only by /api/admin/employee-conversions. A
      // record converted to Loyalis stays closed: reactivating it would put
      // the same person on payroll twice.
      allow update: if (
        isFinanceRole() ||
        (isLoyalisAdmin() &&
          request.resource.data.get('salaryProfile', {}).get('salaryGradeCode', null) ==
            resource.data.get('salaryProfile', {}).get('salaryGradeCode', null))
      ) &&
        request.resource.data.get('koperasiAuthUid', null) == resource.data.get('koperasiAuthUid', null) &&
        request.resource.data.get('koperasiUserId', null) == resource.data.get('koperasiUserId', null) &&
        request.resource.data.get('nipy', null) == resource.data.get('nipy', null) &&
        request.resource.data.get('nipyAssignment', null) ==
          resource.data.get('nipyAssignment', null) &&
        request.resource.data.get('conversion', null) ==
          resource.data.get('conversion', null) &&
        // Category transfers change historical payroll and Satpam rosters.
        // Only the audited server transaction may change either field.
        request.resource.data.get('employment', {}).get('jobCategory', null) ==
          resource.data.get('employment', {}).get('jobCategory', null) &&
        request.resource.data.get('employment', {}).get('jobCategoryHistory', null) ==
          resource.data.get('employment', {}).get('jobCategoryHistory', null) &&
        (
          resource.data.get('conversion', null) == null ||
          (
            request.resource.data.get('employment', {}).get('status', null) != 'active' &&
            request.resource.data.get('flags', {}).get('isActive', false) != true &&
            request.resource.data.get('flags', {}).get('isPayrollEligible', false) != true
          )
        );
      allow delete: if false;
    }

    match /Employees_WhiteCollar/{employeeId} {
      allow read: if hasProfile();
      allow create: if (
        isSuperAdmin() ||
        (isLoyalisAdmin() &&
          request.resource.data.get('academic_and_tier', {}).get('level_code', '') == '')
      ) &&
        !request.resource.data.keys().hasAny(['nipy']);
      allow update: if (
        isSuperAdmin() ||
        (isLoyalisAdmin() &&
          request.resource.data.get('academic_and_tier', {}).get('level_code', null) ==
            resource.data.get('academic_and_tier', {}).get('level_code', null))
      ) &&
        request.resource.data.get('nipy', null) == resource.data.get('nipy', null);
      allow delete: if false;
    }

    match /Employees_Loyalis/{employeeId} {
      allow read: if hasProfile();
      allow create: if (
        isFinanceRole() ||
        (isLoyalisAdmin() &&
          request.resource.data.get('academic_and_tier', {}).get('level_code', '') == '')
      ) &&
        request.resource.data.get('koperasiAuthUid', null) == null &&
        request.resource.data.get('koperasiUserId', null) == null &&
        !request.resource.data.keys().hasAny(['nipy', 'conversion']) &&
        request.resource.data.get('personal_info', {})
          .get('employee_id_niy', null) == null;
      // `conversion` (the link back to a converted Pekarya record) is written
      // only by /api/admin/employee-conversions.
      allow update: if (
        isFinanceRole() ||
        (isLoyalisAdmin() &&
          request.resource.data.get('academic_and_tier', {}).get('level_code', null) ==
            resource.data.get('academic_and_tier', {}).get('level_code', null))
      ) &&
        request.resource.data.get('koperasiAuthUid', null) == resource.data.get('koperasiAuthUid', null) &&
        request.resource.data.get('koperasiUserId', null) == resource.data.get('koperasiUserId', null) &&
        request.resource.data.get('nipy', null) == resource.data.get('nipy', null) &&
        request.resource.data.get('personal_info', {})
          .get('employee_id_niy', null) ==
          resource.data.get('personal_info', {}).get('employee_id_niy', null) &&
        request.resource.data.get('conversion', null) ==
          resource.data.get('conversion', null);
      allow delete: if false;
    }

    match /SalaryMatrix/{version} {
      allow read: if isFinanceRole() || isLoyalisAdmin() || isSatkerRole();
      allow create, update: if isFinanceRole();
      allow delete: if false;
      match /rows/{rowId} {
        allow read: if isFinanceRole() || isLoyalisAdmin() || isSatkerRole();
        allow create, update: if isFinanceRole();
        allow delete: if false;
      }
    }

    match /SalaryMatrix_WhiteCollar/{version} {
      allow read: if isFinanceRole() || isLoyalisAdmin() || isSatkerHeadLoyalis();
      allow create, update: if isFinanceRole();
      allow delete: if false;
      match /rows/{rowId} {
        allow read: if isFinanceRole() || isLoyalisAdmin() || isSatkerHeadLoyalis();
        allow create, update: if isFinanceRole();
        allow delete: if false;
      }
    }

    match /SalaryMatrix_Functional/{version} {
      allow read: if isFinanceRole() || isLoyalisAdmin() || isSatkerHeadLoyalis();
      allow create, update: if isFinanceRole();
      allow delete: if false;
      match /rows/{rowId} {
        allow read: if isFinanceRole() || isLoyalisAdmin() || isSatkerHeadLoyalis();
        allow create, update: if isFinanceRole();
        allow delete: if false;
      }
    }

    match /SalaryMatrix_Kepangkatan/{version} {
      allow read: if isFinanceRole() || isLoyalisAdmin() || isSatkerHeadLoyalis();
      allow create, update: if isFinanceRole();
      allow delete: if false;
      match /rows/{rowId} {
        allow read: if isFinanceRole() || isLoyalisAdmin() || isSatkerHeadLoyalis();
        allow create, update: if isFinanceRole();
        allow delete: if false;
      }
    }

    match /SalaryMatrix_ExcessAttendance/{version} {
      allow read: if isFinanceRole() || isLoyalisAdmin() || isSatkerHeadLoyalis();
      allow create, update: if isFinanceRole();
      allow delete: if false;
      match /rows/{rowId} {
        allow read: if isFinanceRole() || isLoyalisAdmin() || isSatkerHeadLoyalis();
        allow create, update: if isFinanceRole();
        allow delete: if false;
      }
    }

    // Rekap inputs remain editable only before payslip verification. Final
    // payslips never inherit later changes because they contain a hashed snapshot.
    match /UraianGaji/{docId} {
      allow read: if hasProfile();
      allow create: if (isFinanceVerifier() || isSuperAdmin() || isSatkerRole()) &&
        createsOpenPeriodRecord();
      allow update: if (isFinanceVerifier() || isSuperAdmin() || isSatkerRole()) &&
        updatesOpenPeriodRecord();
      allow delete: if false;
    }

    // KJM (KJM_*), BanSos (BANSOS_*) and Bonus Triwulan (BONUS_TRIWULAN_*)
    // events are server-owned: only their own API routes write them.
    match /VakasiTambahan/{docId} {
      allow read: if isFinanceRole() || isSatkerHeadLoyalis();
      allow create: if canSatkerWriteVakasi(true) && createsOpenPeriodRecord() &&
        !docId.matches('KJM_.*') && !docId.matches('BANSOS_.*') &&
        !docId.matches('BONUS_TRIWULAN_.*') && !docId.matches('BONUS_REKOMENDASI_.*') && !docId.matches('LPJ_PAYROLL_.*') &&
        !(request.resource.data.get('sourceKind', '') in ['kjm_import', 'bansos', 'bonus_triwulan', 'loyalis_referral', 'proposal_lpj_payroll']);
      allow update: if canSatkerWriteVakasi(false) && updatesOpenPeriodRecord() &&
        !docId.matches('KJM_.*') && !docId.matches('BANSOS_.*') &&
        !docId.matches('BONUS_TRIWULAN_.*') && !docId.matches('BONUS_REKOMENDASI_.*') && !docId.matches('LPJ_PAYROLL_.*') &&
        !(resource.data.get('sourceKind', '') in ['kjm_import', 'bansos', 'bonus_triwulan', 'loyalis_referral', 'proposal_lpj_payroll']) &&
        !(request.resource.data.get('sourceKind', '') in ['kjm_import', 'bansos', 'bonus_triwulan', 'loyalis_referral', 'proposal_lpj_payroll']);
      allow delete: if false;
    }

    // KJM draft/review/approval and semester claims are server-owned.
    match /LoyalisReferralBonuses/{docId} { allow read, write: if false; }
    match /LoyalisReferralReceipts/{docId} { allow read, write: if false; }
    match /LoyalisReferralRecoveries/{docId} { allow read, write: if false; }

    match /KjmImports/{docId} { allow read, write: if false; }
    match /KjmPaymentClaims/{docId} { allow read, write: if false; }

    match /KegiatanSpj/{docId} {
      allow read: if hasProfile();
      // Financial event mutations are validated, audited, and made idempotent
      // by /api/pekarya/spj-events.
      allow create, update, delete: if false;
    }

    match /PayrollSlipStates/{docId} {
      allow read: if hasProfile();
      // All mutations go through /api/payroll/slips and Firebase Admin.
      allow create, update, delete: if false;
    }

    match /PayrollPayments/{docId} {
      allow read: if isFinanceRole();
      allow write: if false;
    }

    match /PayrollCorrectionRequests/{docId} {
      allow read: if isFinanceRole();
      allow write: if false;
    }

    // Historical payroll corrections are created only by the audited
    // Super-Admin server endpoint. Finance may inspect the evidence.
    match /PayrollHistoricalCorrections/{docId} {
      allow read: if isFinanceRole();
      allow write: if false;
    }

    // Raised when an employee-profile edit could not be applied to a slip that
    // was already verified or locked. Written only by
    // /api/payroll/employee-profile-propagation via the Admin SDK.
    match /PayrollProfileDriftNotices/{docId} {
      allow read: if isFinanceRole() || isLoyalisAdmin();
      allow write: if false;
    }

    match /PayrollLedgerEntries/{docId} {
      allow read: if isFinanceRole();
      allow write: if false;
    }

    match /FinancialAuditLogs/{docId} {
      allow read: if isSuperAdmin();
      allow write: if false;
    }

    match /FinancialIdempotencyKeys/{docId} {
      allow read, write: if false;
    }

    match /PayrollKoperasiProgressions/{docId} {
      // Finance may inspect retry/block/completion state; every mutation is
      // performed by the signed payroll API using Firebase Admin.
      allow read: if isFinanceRole();
      allow write: if false;
    }

    match /PayrollDeliveryEvents/{docId} {
      allow read: if isFinanceRole();
      allow write: if false;
    }

    match /PayrollPeriods/{period} {
      // Period seal state is shared with browser-side transaction guards.
      allow read: if hasProfile();
      allow write: if false;
    }

    match /PayrollHolidayCalendars/{year} {
      allow read: if isFinanceRole();
      allow write: if false;
    }

    // Shared attendance state is exposed through scoped APIs. Detailed scan
    // rows and correction overlays are never mutated directly by a browser.
    match /AttendanceImports/{period} {
      allow read: if isFinanceRole() || isLoyalisAdmin();
      allow write: if false;
    }

    match /AttendanceImportRevisions/{revisionId} {
      allow read: if isFinanceRole() || isLoyalisAdmin();
      allow write: if false;
    }

    match /AttendanceImportRows/{rowId} {
      allow read, write: if false;
    }

    match /AttendanceIdentityIndex/{identityId} {
      allow read, write: if false;
    }

    match /PekaryaNipySequences/{prefixCode} {
      allow read, write: if false;
    }

    match /PekaryaAttendanceCorrections/{correctionId} {
      allow read, write: if false;
    }

    match /PekaryaAttendanceCorrectionHeads/{headId} {
      allow read, write: if false;
    }

    match /PekaryaAttendancePublications/{publicationId} {
      allow read, write: if false;
    }

    // Shift audit state (pending_review -> reviewed) is written only by
    // /api/satpam/shifts/review through the Admin SDK, so the Kepala SatKer's
    // verdict, the per-post fees, and the ledger postings cannot be forged.
    match /ShiftOccurrences/{occurrenceId} {
      allow read: if isFinanceRole() ||
        (roleIs('satker_head') && hasCategory('SATPAM')) ||
        (roleIs('ketua_shift_satpam') &&
          ownsEmployee(resource.data.get('ketuaShiftId', '')));
      allow write: if false;
    }

    // In-progress Ketua Shift forms contain the same sensitive roster/photo
    // data as submitted occurrences. They are read and written exclusively by
    // the authenticated /api/satpam/shifts/draft route through the Admin SDK.
    match /SatpamShiftDrafts/{draftId} {
      allow read, write: if false;
    }

    match /GuardDutyIndexes/{indexId} {
      allow read: if isFinanceRole();
      allow write: if false;
    }

    match /DriverJourneys/{journeyId} {
      // Journey mutations are server-only. The API re-checks role, ownership,
      // payroll period, and the journey state inside Admin-SDK transactions.
      function canReadDriverJourney() {
        return isSuperAdmin() ||
          (roleIs('satker_head') && hasCategory('SOPIR')) ||
          (
            roleIs('honorer') &&
            hasCategory('SOPIR') &&
            (
              ownsEmployee(resource.data.get('employeeId', '')) ||
              ownsEmployee(resource.data.get('assignedTo', '')) ||
              resource.data.get('status', '') in ['unassigned', 'open']
            )
          );
      }

      allow read: if canReadDriverJourney();
      allow create, update, delete: if false;
    }

    // Vehicle fuel balances and their append-only ledger are mutated and read
    // through the authenticated server APIs. Keeping this collection closed
    // prevents clients from forging reservations, balances, or audit history.
    match /VehicleFuelBalances/{vehicleName} {
      allow read, write: if false;

      match /ledger/{entryId} {
        allow read, write: if false;
      }
    }

    match /DriverPiketSchedules/{piketId} {
      allow read: if hasProfile();
      allow create: if (isSuperAdmin() ||
        (roleIs('satker_head') && hasCategory('SOPIR'))) &&
        createsOpenPeriodRecord();
      allow update: if (isSuperAdmin() ||
        (roleIs('satker_head') && hasCategory('SOPIR'))) &&
        updatesOpenPeriodRecord();
      allow delete: if (isSuperAdmin() ||
        (roleIs('satker_head') && hasCategory('SOPIR'))) &&
        deletesOpenPeriodRecord();
    }

    match /LoyalisPresence/{docId} {
      allow read: if isFinanceRole() || isLoyalisAdmin();
      allow create: if (isFinanceVerifier() || isSuperAdmin() ||
        isLoyalisAdmin()) && createsOpenPeriodRecord();
      allow update: if (isFinanceVerifier() || isSuperAdmin() ||
        isLoyalisAdmin()) && updatesOpenPeriodRecord();
      allow delete: if false;
    }

    match /PelaporanKegiatan/{docId} {
      allow read: if isFinanceRole() || isSatkerHeadLoyalis();
      // Retired standalone reporting workflow. Old tabs must not recreate its test data.
      allow create, update, delete: if false;
    }

    match /ProposalKegiatan/{docId} {
      allow read: if isFinanceRole() || isSatkerHeadLoyalis();
      // The API derives the owner and checks the stored revision/status.
      // Older tabs must not take ownership or roll an approval back by autosaving.
      allow create, update: if false;
      // Deletion also withdraws payroll through the audited proposal API.
      allow delete: if false;
    }

    match /ProposalKegiatanQueueCounters/{period} {
      allow read, write: if false;
    }

    match /EmpEditLog/{docId} {
      allow read: if isFinanceRole() || isLoyalisAdmin();
      allow create: if isFinanceRole() || isLoyalisAdmin();
      allow update, delete: if false;
    }

    match /ActivityReports/{reportId} {
      allow read: if isSuperAdmin() ||
        isFinanceVerifier() ||
        (roleIs('satker_head') && hasCategory(resource.data.get('jobCategory', ''))) ||
        ownsEmployee(resource.data.get('employeeId', '')) ||
        (
          roleIs('ketua_shift_satpam') &&
          ownsEmployee(resource.data.get('ketuaShiftId', ''))
        );

      // Submission/resubmission and SatKer review are server-only so employee
      // identity, category, period, fee, status, and audit data cannot be forged.
      allow create, update, delete: if false;
    }

    match /ActivityReportRevisions/{revisionId} {
      allow read: if isSuperAdmin() ||
        (roleIs('satker_head') && hasCategory(resource.data.get('snapshot', {}).get('jobCategory', ''))) ||
        ownsEmployee(resource.data.get('employeeId', ''));
      // Every revision is created once by the submission API and is immutable.
      allow create, update, delete: if false;
    }

    match /PekaryaActivityIndexes/{indexId} {
      allow read, write: if false;
    }

    match /LoyalisPresenceCorrections/{requestId} {
      allow read: if isFinanceRole() || isLoyalisAdmin() ||
        ownsEmployee(resource.data.get('employeeId', ''));
      allow create: if roleIs('loyalis') &&
        ownsEmployee(request.resource.data.get('employeeId', '')) &&
        request.resource.data.get('status', '') == 'pending' &&
        !request.resource.data.keys().hasAny(['typeChangedFrom', 'typeChangedTo', 'typeChangedBy', 'typeChangedByName']) &&
        createsOpenPeriodRecord();
      allow update: if
        resource.data.get('typeChangedTo', null) == null &&
        request.resource.data.get('period', '') ==
          resource.data.get('period', request.resource.data.get('period', '')) &&
        periodIsOpen(request.resource.data.get('period', '')) &&
        (
          resource.data.keys().hasAny(['period']) ||
          request.resource.data.get('date', null) == resource.data.get('date', null)
        ) &&
        (
          (
            isLoyalisAdmin() &&
            resource.data.get('status', '') == 'pending' &&
            request.resource.data.get('status', '') in ['approved', 'rejected']
          ) ||
          (
            ownsEmployee(resource.data.get('employeeId', '')) &&
            resource.data.get('status', '') in ['pending', 'rejected'] &&
            request.resource.data.get('employeeId', '') == resource.data.get('employeeId', '') &&
            request.resource.data.get('status', '') == 'pending' &&
            !request.resource.data.diff(resource.data).affectedKeys().hasAny([
              'hiddenFromEmployee',
              'hiddenAt',
              'hiddenByUid',
              'hiddenByRole',
              'typeChangedFrom', 'typeChangedTo', 'typeChangedBy', 'typeChangedByName', 'revision'
            ])
          )
        );
      allow delete: if false;
    }

    match /LoyalisPresenceCorrectionRevisions/{revisionId} {
      allow read: if isFinanceRole() || isLoyalisAdmin();
      allow write: if false;
    }

    // Broken-facility reports raised by staff and triaged by the Kepala SatKer
    // Pekarya, whose Teknisi/Kebersihan employees carry out the repair. Every
    // write (submit, repair, review, withdraw) goes through
    // /api/facility-reports so status transitions and authority stay
    // server-enforced.
    match /FacilityReports/{reportId} {
      allow read: if isSuperAdmin() || roleIs('satker_head') ||
        ownsEmployee(resource.data.get('employeeId', ''));
      allow write: if false;
    }

    match /JabatanStruktural/{docId} {
      allow read: if isFinanceRole() || isLoyalisAdmin();
      allow create, update: if isSuperAdmin();
      allow delete: if false;
    }

    match /Settings/{docId} {
      allow read: if isFinanceRole() || isLoyalisAdmin() || isSatkerRole();
      allow create, update: if isSuperAdmin() || isLoyalisAdmin() ||
        (isFinanceVerifier() && docId in ['departments', 'signatures']);
      allow delete: if false;
    }

    match /SatpamShiftTeams/{teamId} {
      allow read: if isFinanceRole() || isLoyalisAdmin() || isSatkerRole();
      allow write: if false;
    }

    // Monthly Satpam plans, absence decisions, entitlements, and bonus
    // reconciliation are exposed only through revision-checked server APIs.
    match /SatpamDutyPlans/{planId} {
      allow read, write: if false;
    }

    match /SatpamDutyPlanRevisions/{revisionId} {
      allow read, write: if false;
    }

    match /SatpamAbsenceRequests/{requestId} {
      allow read, write: if false;
    }

    match /SatpamAbsenceRequestRevisions/{revisionId} {
      allow read, write: if false;
    }

    match /SatpamAbsenceEntitlements/{entitlementId} {
      allow read, write: if false;
    }

    match /SatpamDutyReconciliations/{reconciliationId} {
      allow read, write: if false;
    }

    match /SatpamQuarterlyBonuses/{period} {
      allow read, write: if false;
    }

    // Annual paid leave is server-owned end to end. Employees and reviewers
    // use authenticated APIs so balances, decisions, payroll posts, and the
    // immutable revision trail cannot be forged from a browser client.
    match /AnnualPaidLeaveRequests/{requestId} {
      allow read, write: if false;
    }

    match /AnnualPaidLeaveBalances/{balanceId} {
      allow read, write: if false;
    }

    match /AnnualPaidLeaveRequestRevisions/{revisionId} {
      allow read, write: if false;
    }

    match /AnnualPaidLeaveBalanceRevisions/{revisionId} {
      allow read, write: if false;
    }

    match /AnnualPaidLeavePayrollPosts/{postId} {
      allow read, write: if false;
    }

    // Loyalis and Pekarya ganti libur is server-owned the same way: submission,
    // attendance-verified decisions, and the revision trail go through APIs.
    match /GantiLiburRequests/{requestId} {
      allow read, write: if false;
    }

    match /GantiLiburRequestRevisions/{revisionId} {
      allow read, write: if false;
    }

    // A Loyalis submits school proof and an employee admin reviews it through
    // authenticated APIs; clients cannot forge a decision or payroll change.
    match /FamilyAllowanceRequests/{requestId} {
      allow read, write: if false;
    }

    // BanSos ajuan (Duka / Melahirkan) are read and written only by the API.
    match /BansosRequests/{requestId} {
      allow read, write: if false;
    }

    // Senam Pagi roll calls and Bonus Triwulan results are read and written
    // only by the API (/api/payroll/senam-pagi, /api/payroll/bonus-triwulan).
    match /SenamPagi/{period} {
      allow read, write: if false;
    }
    match /BonusTriwulan/{period} {
      allow read, write: if false;
    }

    // Simulasi Biaya Perjalanan and the Google route answers behind them are
    // read and written only by /api/driver-journey-simulations.
    match /DriverJourneySimulations/{simulationId} {
      allow read, write: if false;
    }
    match /DriverRouteQuotes/{routeId} {
      allow read, write: if false;
    }

    // Tugas Loyalis (to-do tasks Super Admin gives individual Loyalis) are read
    // and written only by /api/loyalis-tasks and /api/employee/tasks.
    match /LoyalisTasks/{taskId} {
      allow read, write: if false;
    }

    // Interaksi Sosmed: the Loyalis' registered social handles and HuMas's
    // posts with the Loyalis found in each imported interaction list. Read and
    // written only by /api/social-interactions and the handle import script.
    match /LoyalisSocialHandles/{employeeId} {
      allow read, write: if false;
    }
    match /SocialPosts/{postId} {
      allow read, write: if false;
    }

    // Everything not explicitly listed is denied.
    match /{document=**} {
      allow read, write: if false;
    }
  }
}
