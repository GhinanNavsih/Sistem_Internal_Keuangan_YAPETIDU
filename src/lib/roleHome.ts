import {
  getEmployeeActivitiesPath,
  type EmployeeActivityRouteProfile,
} from '@/lib/employeeActivities';
import { LOYALIS_ADMIN_HOME_PATH, normalizeUserRole, PAYROLL_HOME_PATH } from '@/lib/payroll/roles';
import { satkerHeadHomePath, type SatkerHeadAccessProfile } from '@/lib/satkerHeadPages';

/**
 * The page a role lands on after signing in, switching to another of the
 * person's accounts, or starting a Super Admin preview or impersonation. Every
 * one of those must agree with the route guard (`ProtectedRoute`), or the user
 * is bounced a second time on arrival.
 */
export function getRoleHomePath(profile: EmployeeActivityRouteProfile & SatkerHeadAccessProfile): string {
  switch (normalizeUserRole(profile.role)) {
    case 'honorer':
    case 'ketua_shift_satpam':
      return getEmployeeActivitiesPath(profile);
    case 'loyalis':
      return '/employee/payslip';
    case 'satker_head':
    case 'satker_head_loyalis':
      // The first page Super Admin switched on for this account.
      return satkerHeadHomePath({ ...profile, role: normalizeUserRole(profile.role) });
    case 'satker_finance_admin':
    case 'rector_finance':
      return '/dashboard/satker-finance';
    case 'loyalis_admin':
      return LOYALIS_ADMIN_HOME_PATH;
    default:
      return PAYROLL_HOME_PATH;
  }
}
