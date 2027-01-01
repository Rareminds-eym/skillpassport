/**
 * POST /api/learners/attendance-history: the learner's own recorded attendance (PRD v1.2 10 and 12).
 * Action: list-my-attendance. Learner role only. The learner is found from the verified token; the body never names a
 * learner. Read only. What is returned and what is left out: see ../../lib/attendance-history.ts.
 */
import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../lib/types';
import { getContextUser, requireRole, withAuth } from '../../lib/auth';
import { apiDbError, apiError, apiMethodNotAllowed, apiSuccess } from '../../lib/response';
import { getServiceClient } from '../../lib/supabase';
import { markingErrorResponse } from '../../lib/attendance-marking';
import { loadLeaveLearner } from '../../lib/attendance-leave';
import { listLearnerAttendance } from '../../lib/attendance-history';

export async function handleLearnerAttendanceHistoryRequest(context: AuthenticatedContext): Promise<Response> {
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
  if (action !== 'list-my-attendance') return apiError(400, 'VALIDATION_ERROR', 'Unknown or missing action', request, { startTime });

  const db = getServiceClient(context.env as any);
  try {
    const learner = await loadLeaveLearner(db, user.id);
    return apiSuccess(await listLearnerAttendance(db, learner, params), request, { startTime });
  } catch (error) {
    const mapped = markingErrorResponse(error, request, startTime);
    if (mapped) return mapped;
    console.error('[learners/attendance-history] unexpected failure', error);
    return apiDbError(error, request, { startTime });
  }
}

export const onRequestPost = withAuth(requireRole('learner', (context: AuthenticatedContext) => handleLearnerAttendanceHistoryRequest(context)));

export const onRequestGet = withAuth(async (context: AuthenticatedContext) => apiMethodNotAllowed(context.request));
