import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../lib/types';
import { requireRole, withAuth } from '../../lib/auth';
import { apiMethodNotAllowed } from '../../lib/response';
import { handleAttendancePolicyRequest } from '../../lib/attendance-policy';

// Attendance policy setup for a school (PRD v1.2 FR-01). Lives under /api/school-admin so the
// feature-entitlement gate in lib/admin-gate.ts applies (the action list is in admin-gate-policies.ts).
export const onRequestPost = withAuth(requireRole('school_admin', (context: AuthenticatedContext) =>
  handleAttendancePolicyRequest(context, 'school')));

export const onRequestGet = withAuth(async (context: AuthenticatedContext) => apiMethodNotAllowed(context.request));
