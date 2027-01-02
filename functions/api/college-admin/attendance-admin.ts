import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../lib/types';
import { requireRole, withAuth } from '../../lib/auth';
import { apiMethodNotAllowed } from '../../lib/response';
import { handleAttendanceAdminRequest } from '../../lib/attendance-admin';

// Cancel, lock, corrections and learner leave for a college (PRD v1.2). Lives under /api/college-admin so the
// feature-entitlement gate in lib/admin-gate.ts applies (the action list is in admin-gate-policies.ts).
export const onRequestPost = withAuth(requireRole('college_admin', (context: AuthenticatedContext) =>
  handleAttendanceAdminRequest(context, 'college')));

export const onRequestGet = withAuth(async (context: AuthenticatedContext) => apiMethodNotAllowed(context.request));
