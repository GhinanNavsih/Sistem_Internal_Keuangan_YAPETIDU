/**
 * Fills empty employee email fields from active employee-linked login accounts
 * (`honorer`, `loyalis`, `ketua_shift_satpam`):
 *   - `Employees_BlueCollar/{id}.email` (for `honorer` and `ketua_shift_satpam`)
 *   - `Employees_Loyalis/{id}.personal_info.email` (for `loyalis`)
 *
 * Rules are in `planEmployeeEmailBackfill` (src/lib/employeeEmailBackfill.ts):
 *   - Role accounts (`satker_head`, `finance_verifier`, etc.), disabled
 *     accounts, and accounts whose email already matches are skipped.
 *   - Existing non-empty employee emails that differ from the account email
 *     are never overwritten; they are listed under `needsReview`.
 *   - Each written employee document gets a `FinancialAuditLogs` entry in the
 *     same batch and uses a `lastUpdateTime` precondition so a concurrent edit
 *     fails safely instead of being overwritten.
 *
 * Usage:
 *   npm run backfill:employee-email              # dry run, prints the plan
 *   npm run backfill:employee-email -- --apply   # writes the backfilled emails
 */
import './initEnv';
import admin, { adminDb } from '../src/lib/firebase-admin';
import {
  planEmployeeEmailBackfill,
  readEmployeeDisplayName,
  readEmployeeEmailFields,
  type EmailBackfillAccount,
  type EmailBackfillEmployee,
  type SyncEmployeeCollection,
} from '../src/lib/employeeEmailBackfill';
import { employeeIsActive } from '../src/lib/employeeLifecycle';

const ACTOR_UID = 'script:backfillEmployeeEmailFromUsers';

function toBackfillEmployees(
  collection: SyncEmployeeCollection,
  docs: FirebaseFirestore.QueryDocumentSnapshot[],
): { employees: EmailBackfillEmployee[]; readAt: Map<string, FirebaseFirestore.Timestamp> } {
  const employees: EmailBackfillEmployee[] = [];
  const readAt = new Map<string, FirebaseFirestore.Timestamp>();
  for (const document of docs) {
    const data = document.data();
    const { email, secondaryEmail } = readEmployeeEmailFields(collection, data);
    employees.push({
      collection,
      employeeId: document.id,
      name: readEmployeeDisplayName(collection, data, document.id),
      active: employeeIsActive(collection, data),
      email,
      secondaryEmail,
    });
    readAt.set(`${collection}/${document.id}`, document.updateTime);
  }
  return { employees, readAt };
}

async function main() {
  const apply = process.argv.includes('--apply');
  const [usersSnapshot, blueCollarSnapshot, loyalisSnapshot] = await Promise.all([
    adminDb.collection('users').get(),
    adminDb.collection('Employees_BlueCollar').get(),
    adminDb.collection('Employees_Loyalis').get(),
  ]);

  const blue = toBackfillEmployees('Employees_BlueCollar', blueCollarSnapshot.docs);
  const loyalis = toBackfillEmployees('Employees_Loyalis', loyalisSnapshot.docs);
  const readAt = new Map([...blue.readAt, ...loyalis.readAt]);
  const employees = [...blue.employees, ...loyalis.employees];
  const accounts: EmailBackfillAccount[] = usersSnapshot.docs.map((document) => ({
    uid: document.id,
    ...document.data(),
  }));

  const plan = planEmployeeEmailBackfill(accounts, employees);
  const skippedByReason: Record<string, number> = {};
  for (const skip of plan.skipped) {
    skippedByReason[skip.reason] = (skippedByReason[skip.reason] || 0) + 1;
  }

  process.stdout.write(
    `${JSON.stringify(
      {
        mode: apply ? 'APPLY' : 'DRY_RUN',
        project: admin.app().options.projectId || null,
        accountCount: accounts.length,
        employeeCount: {
          blueCollar: blue.employees.length,
          loyalis: loyalis.employees.length,
        },
        assignmentCount: plan.assignments.length,
        needsReviewCount: plan.needsReview.length,
        skippedByReason,
        assignments: plan.assignments,
        needsReview: plan.needsReview,
      },
      null,
      2,
    )}\n`,
  );

  if (!apply || plan.assignments.length === 0) return;

  // Two writes per assignment (employee doc + audit log), under the 500 cap.
  for (let offset = 0; offset < plan.assignments.length; offset += 200) {
    const batch = adminDb.batch();
    for (const assignment of plan.assignments.slice(offset, offset + 200)) {
      const now = admin.firestore.FieldValue.serverTimestamp();
      const targetKey = `${assignment.collection}/${assignment.employeeId}`;
      const updateTime = readAt.get(targetKey);
      if (!updateTime) {
        throw new Error(`Missing updateTime precondition for ${targetKey}`);
      }
      batch.update(
        adminDb.collection(assignment.collection).doc(assignment.employeeId),
        {
          [assignment.field]: assignment.newEmail,
          'audit.updatedAt': now,
          'audit.updatedBy': ACTOR_UID,
        },
        { lastUpdateTime: updateTime },
      );
      batch.create(adminDb.collection('FinancialAuditLogs').doc(), {
        action: 'EMPLOYEE_EMAIL_BACKFILLED',
        entityType: assignment.collection,
        entityId: assignment.employeeId,
        reason: 'Email pegawai kosong diisi dari akun pengguna yang terhubung',
        requestId: null,
        actorUid: ACTOR_UID,
        actorRole: null,
        actorEmail: null,
        before: { email: null },
        after: { email: assignment.newEmail },
        metadata: {
          sourceUid: assignment.uid,
          sourceRole: assignment.role,
          field: assignment.field,
          employeeName: assignment.employeeName,
        },
        occurredAt: now,
        schemaVersion: 1,
      });
    }
    await batch.commit();
  }

  process.stdout.write(`Backfilled email for ${plan.assignments.length} employee record(s).\n`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : error);
  process.exitCode = 1;
});
