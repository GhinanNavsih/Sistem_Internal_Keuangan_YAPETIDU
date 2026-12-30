/**
 * Keeps employee profile emails aligned with employee-linked login accounts
 * (`honorer`, `loyalis`, `ketua_shift_satpam`).
 *
 * Pure and Firebase-free so it can be unit-tested and shared by:
 *   - `scripts/backfillEmployeeEmailFromUsers.ts` (dry-run-first backfill)
 *   - `src/app/api/admin/users/route.ts` (sync on POST/PUT)
 *
 * Only employee-link roles are ever copied onto an employee record.
 * Institutional/role accounts (`satker_head`, `finance_verifier`, etc.) may
 * share a `personEmployeeId` with an employee, so they are intentionally excluded.
 */
import { normalizeEmployeeId } from './accountGroups';
import { isEmployeeLinkRole, normalizeUserRole } from './payroll/roles';

export type SyncEmployeeCollection = 'Employees_Loyalis' | 'Employees_BlueCollar';
export type EmployeeEmailField = 'personal_info.email' | 'email';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function trimString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function normalizeUserEmail(value: unknown): string | null {
  const email = trimString(value).toLowerCase();
  if (!email || !EMAIL_PATTERN.test(email)) return null;
  return email;
}

export function employeeEmailCollectionForRole(role: unknown): SyncEmployeeCollection | null {
  const normalized = normalizeUserRole(role);
  if (!normalized || !isEmployeeLinkRole(normalized)) return null;
  return normalized === 'loyalis' ? 'Employees_Loyalis' : 'Employees_BlueCollar';
}

export function employeeEmailField(collection: SyncEmployeeCollection): EmployeeEmailField {
  return collection === 'Employees_Loyalis' ? 'personal_info.email' : 'email';
}

export function readEmployeeEmailFields(
  collection: SyncEmployeeCollection,
  data: unknown,
): { email: string; secondaryEmail: string } {
  const record = asRecord(data);
  const personalInfoEmail = trimString(asRecord(record.personal_info).email);
  const topLevelEmail = trimString(record.email);
  if (collection === 'Employees_Loyalis') {
    return { email: personalInfoEmail, secondaryEmail: topLevelEmail };
  }
  return { email: topLevelEmail, secondaryEmail: personalInfoEmail };
}

export function readEmployeeDisplayName(
  collection: SyncEmployeeCollection,
  data: unknown,
  fallbackId: string,
): string {
  const record = asRecord(data);
  const personalInfoName = trimString(asRecord(record.personal_info).name);
  const topLevelName = trimString(record.name);
  if (collection === 'Employees_Loyalis') {
    return personalInfoName || topLevelName || fallbackId;
  }
  return topLevelName || personalInfoName || fallbackId;
}

export type EmailSyncSkipReason =
  | 'not_employee_link_role'
  | 'account_disabled'
  | 'invalid_user_email'
  | 'already_matches'
  | 'employee_email_already_set';

export type EmailSyncDecision =
  | {
      shouldSync: true;
      collection: SyncEmployeeCollection;
      field: EmployeeEmailField;
      previousEmail: string;
      nextEmail: string;
    }
  | {
      shouldSync: false;
      reason: EmailSyncSkipReason;
    };

export interface UserToEmployeeEmailSyncInput {
  mode: 'create' | 'update';
  role: unknown;
  userDisabled?: boolean;
  userEmail: unknown;
  previousUserEmail?: unknown;
  employeeEmail: unknown;
  secondaryEmployeeEmail?: unknown;
}

/**
 * Decides whether saving an account in `/api/admin/users` should update its
 * linked employee's email field:
 *   - On create: fills the employee's email only when it (and any legacy
 *     secondary email field) is empty or already matches.
 *   - On update: fills an empty email (when no conflicting secondary email
 *     exists), or updates it when the account's own email was changed.
 *
 * Disabled accounts and non-employee-link roles never write to employee records.
 */
export function decideUserToEmployeeEmailSync(
  input: UserToEmployeeEmailSyncInput,
): EmailSyncDecision {
  const collection = employeeEmailCollectionForRole(input.role);
  if (!collection) return { shouldSync: false, reason: 'not_employee_link_role' };
  if (input.userDisabled === true) return { shouldSync: false, reason: 'account_disabled' };

  const nextEmail = normalizeUserEmail(input.userEmail);
  if (!nextEmail) return { shouldSync: false, reason: 'invalid_user_email' };

  const currentEmail = trimString(input.employeeEmail);
  if (currentEmail.toLowerCase() === nextEmail) {
    return { shouldSync: false, reason: 'already_matches' };
  }

  const currentSecondary = trimString(input.secondaryEmployeeEmail);
  const previousEmail = trimString(input.previousUserEmail).toLowerCase();
  const emailChanged = input.mode === 'update' && previousEmail !== nextEmail;

  const canFillEmpty =
    !currentEmail && (!currentSecondary || currentSecondary.toLowerCase() === nextEmail);

  if (canFillEmpty || emailChanged) {
    return {
      shouldSync: true,
      collection,
      field: employeeEmailField(collection),
      previousEmail: currentEmail,
      nextEmail,
    };
  }

  return { shouldSync: false, reason: 'employee_email_already_set' };
}

export interface EmailBackfillAccount {
  uid: string;
  email?: unknown;
  displayName?: unknown;
  role?: unknown;
  disabled?: unknown;
  linkedEmployeeId?: unknown;
}

export interface EmailBackfillEmployee {
  collection: SyncEmployeeCollection;
  employeeId: string;
  name: string;
  active: boolean;
  email: string;
  secondaryEmail?: string;
}

interface AccountSummary {
  uid: string;
  email: string;
  displayName: string;
  role: string;
  linkedEmployeeId: string;
}

export interface EmailBackfillAssignment extends AccountSummary {
  collection: SyncEmployeeCollection;
  employeeId: string;
  employeeName: string;
  employeeActive: boolean;
  field: EmployeeEmailField;
  previousEmail: string;
  newEmail: string;
}

export interface EmailBackfillReview extends AccountSummary {
  reason:
    | 'missing_linked_employee_id'
    | 'invalid_user_email'
    | 'employee_missing'
    | 'multiple_linked_accounts'
    | 'email_mismatch'
    | 'secondary_field_mismatch';
  collection?: SyncEmployeeCollection;
  employeeName?: string;
  employeeActive?: boolean;
  employeeEmail?: string;
  employeeSecondaryEmail?: string;
  conflictingAccounts?: { uid: string; email: string; role: string }[];
}

export interface EmailBackfillSkip extends AccountSummary {
  reason:
    | 'unknown_role'
    | 'not_employee_link_role'
    | 'disabled'
    | 'already_matches';
  collection?: SyncEmployeeCollection;
}

export interface EmailBackfillPlan {
  assignments: EmailBackfillAssignment[];
  needsReview: EmailBackfillReview[];
  skipped: EmailBackfillSkip[];
}

function summarize(account: EmailBackfillAccount): AccountSummary {
  return {
    uid: account.uid,
    email: trimString(account.email),
    displayName: trimString(account.displayName),
    role: trimString(account.role),
    linkedEmployeeId: trimString(account.linkedEmployeeId),
  };
}

function byTarget(
  left: { collection?: string; linkedEmployeeId: string; email: string; uid: string },
  right: { collection?: string; linkedEmployeeId: string; email: string; uid: string },
): number {
  return (
    (left.collection || '').localeCompare(right.collection || '') ||
    left.linkedEmployeeId.localeCompare(right.linkedEmployeeId) ||
    left.email.localeCompare(right.email) ||
    left.uid.localeCompare(right.uid)
  );
}

/**
 * Plans a safe backfill of empty employee emails from active employee-linked
 * login accounts. Existing non-empty emails that differ from the account email
 * are never overwritten — they are reported under `needsReview`.
 */
export function planEmployeeEmailBackfill(
  accounts: readonly EmailBackfillAccount[],
  employees: readonly EmailBackfillEmployee[],
): EmailBackfillPlan {
  const employeeByKey = new Map<string, EmailBackfillEmployee>();
  for (const employee of employees) {
    employeeByKey.set(`${employee.collection}/${employee.employeeId}`, employee);
  }

  const plan: EmailBackfillPlan = { assignments: [], needsReview: [], skipped: [] };
  const grouped = new Map<
    string,
    {
      collection: SyncEmployeeCollection;
      employeeId: string;
      entries: { summary: AccountSummary; normalizedEmail: string }[];
    }
  >();

  for (const account of accounts) {
    const summary = summarize(account);
    const role = normalizeUserRole(account.role);
    if (!role) {
      plan.skipped.push({ ...summary, reason: 'unknown_role' });
      continue;
    }
    const collection = employeeEmailCollectionForRole(role);
    if (!collection) {
      plan.skipped.push({ ...summary, reason: 'not_employee_link_role' });
      continue;
    }
    if (account.disabled === true) {
      plan.skipped.push({ ...summary, collection, reason: 'disabled' });
      continue;
    }

    const employeeId = normalizeEmployeeId(account.linkedEmployeeId);
    if (!employeeId) {
      plan.needsReview.push({ ...summary, collection, reason: 'missing_linked_employee_id' });
      continue;
    }

    const normalizedEmail = normalizeUserEmail(account.email);
    if (!normalizedEmail) {
      plan.needsReview.push({ ...summary, collection, reason: 'invalid_user_email' });
      continue;
    }

    const key = `${collection}/${employeeId}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.entries.push({ summary, normalizedEmail });
    } else {
      grouped.set(key, {
        collection,
        employeeId,
        entries: [{ summary, normalizedEmail }],
      });
    }
  }

  for (const [key, { collection, employeeId, entries }] of grouped) {
    const employee = employeeByKey.get(key);
    const primaryEntry = entries[0];

    if (!employee) {
      for (const entry of entries) {
        plan.needsReview.push({ ...entry.summary, collection, reason: 'employee_missing' });
      }
      continue;
    }

    const distinctEmails = new Set(entries.map((entry) => entry.normalizedEmail));
    if (distinctEmails.size > 1) {
      plan.needsReview.push({
        ...primaryEntry.summary,
        collection,
        employeeName: employee.name,
        employeeActive: employee.active,
        employeeEmail: trimString(employee.email),
        reason: 'multiple_linked_accounts',
        conflictingAccounts: entries.map(({ summary }) => ({
          uid: summary.uid,
          email: summary.email,
          role: summary.role,
        })),
      });
      continue;
    }

    const userEmail = primaryEntry.normalizedEmail;
    const currentEmail = trimString(employee.email);
    const secondaryEmail = trimString(employee.secondaryEmail);

    if (currentEmail) {
      if (currentEmail.toLowerCase() === userEmail) {
        for (const entry of entries) {
          plan.skipped.push({ ...entry.summary, collection, reason: 'already_matches' });
        }
      } else {
        plan.needsReview.push({
          ...primaryEntry.summary,
          collection,
          employeeName: employee.name,
          employeeActive: employee.active,
          employeeEmail: currentEmail,
          reason: 'email_mismatch',
        });
      }
      continue;
    }

    if (secondaryEmail && secondaryEmail.toLowerCase() !== userEmail) {
      plan.needsReview.push({
        ...primaryEntry.summary,
        collection,
        employeeName: employee.name,
        employeeActive: employee.active,
        employeeEmail: '',
        employeeSecondaryEmail: secondaryEmail,
        reason: 'secondary_field_mismatch',
      });
      continue;
    }

    plan.assignments.push({
      ...primaryEntry.summary,
      collection,
      employeeId,
      employeeName: employee.name,
      employeeActive: employee.active,
      field: employeeEmailField(collection),
      previousEmail: '',
      newEmail: userEmail,
    });
  }

  plan.assignments.sort(byTarget);
  plan.needsReview.sort(byTarget);
  plan.skipped.sort(byTarget);
  return plan;
}
