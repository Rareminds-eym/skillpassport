/**
 * POST /api/learners/attendance-leave: the learner's own leave requests (PRD v1.2 9.1, ATT-FR-10).
 * Actions: list-my-leave, request-my-leave, withdraw-my-leave. Learner role only. The learner is found from the
 * verified token; the body never names a learner. Deciding a request stays with admins (attendance-admin route).
 */
import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../lib/types';
import { getContextUser, requireRole, withAuth } from '../../lib/auth';
import { apiDbError, apiError, apiMethodNotAllowed, apiSuccess } from '../../lib/response';
import { getServiceClient } from '../../lib/supabase';
import { markingErrorResponse, MarkingError, requireUuid } from '../../lib/attendance-marking';
import { createLearnerLeave, LEAVE_MAX_DAYS, LEAVE_MAX_PENDING, loadLeaveLearner } from '../../lib/attendance-leave';
import { staffNames } from '../../lib/attendance-history';

const LIST_LIMIT = 200;

export async function handleLearnerLeaveRequest(context: AuthenticatedContext): Promise<Response> {
  const startTime = Date.now();
  const request = context.request;
  const user = getContextUser(context as any);

  let body: Record<string, any>;
  try {
    body = await request.json() as Record<string, any>;
  } catch {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON body', request, { startTime });
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON body', request, { startTime });
  const { action, ...params } = body;
  if (!action || typeof action !== 'string') return apiError(400, 'VALIDATION_ERROR', 'Missing action parameter', request, { startTime });

  const db = getServiceClient(context.env as any);
  try {
    const learner = await loadLeaveLearner(db, user.id);

    switch (action) {
      case 'list-my-leave': {
        const { data, error } = await db.from('attendance_leave_requests')
          .select('id, from_date, to_date, reason, evidence_ref, status, approver_id, decided_at, created_at, withdrawn_at')
          .eq('learner_id', learner.id).order('created_at', { ascending: false }).limit(LIST_LIMIT);
        if (error) throw error;
        const rows = (data ?? []) as Array<Record<string, any>>;
        // The approver is shown by name only; ids and emails are not sent to the learner.
        const names = await staffNames(db, rows.map(r => r.approver_id));
        const leave = rows.map(({ approver_id, ...row }) => ({ ...row, decided_by_name: approver_id ? names[approver_id] ?? 'Your institution' : null }));
        return apiSuccess({ leave, limits: { maxDays: LEAVE_MAX_DAYS, maxPending: LEAVE_MAX_PENDING } }, request, { startTime });
      }

      case 'request-my-leave': {
        const created = await createLearnerLeave(db, learner, params, user.id);
        // Only what the learner needs to see; no ids of other people.
        const { id, from_date, to_date, reason, evidence_ref, status, decided_at, created_at, withdrawn_at } = created;
        return apiSuccess({ leave: { id, from_date, to_date, reason, evidence_ref, status, decided_at, created_at, withdrawn_at, decided_by_name: null } }, request, { startTime });
      }

      case 'withdraw-my-leave': {
        const id = requireUuid(params.leaveId, 'leaveId');
        const found = await db.from('attendance_leave_requests').select('id, status, requested_by').eq('id', id).eq('learner_id', learner.id).maybeSingle();
        if (found.error) throw found.error;
        const row = found.data as { id: string; status: string; requested_by: string } | null;
        if (!row) throw new MarkingError(404, 'NOT_FOUND', 'Leave request not found');
        if (row.requested_by !== user.id) throw new MarkingError(403, 'FORBIDDEN', 'Only the person who made the request can withdraw it');
        const { data, error } = await db.from('attendance_leave_requests')
          .update({ status: 'withdrawn', withdrawn_at: new Date().toISOString(), withdrawn_by: user.id })
          .eq('id', row.id).eq('learner_id', learner.id).eq('status', 'pending')
          .select('id, status, withdrawn_at').maybeSingle();
        if (error) throw error;
        if (!data) throw new MarkingError(409, 'INVALID_STATE', 'Only a request that is still waiting can be withdrawn');
        return apiSuccess({ leave: data }, request, { startTime });
      }

      default:
        return apiError(400, 'VALIDATION_ERROR', `Unknown action: ${action}`, request, { startTime });
    }
  } catch (error) {
    const mapped = markingErrorResponse(error, request, startTime);
    if (mapped) return mapped;
    console.error('[learners/attendance-leave] unexpected failure', error);
    return apiDbError(error, request, { startTime });
  }
}

export const onRequestPost = withAuth(requireRole('learner', (context: AuthenticatedContext) => handleLearnerLeaveRequest(context)));

export const onRequestGet = withAuth(async (context: AuthenticatedContext) => apiMethodNotAllowed(context.request));
