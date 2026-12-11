/**
 * GET   /api/learners/tour-progress  -> { stored, progress }
 * PATCH /api/learners/tour-progress  { progress } -> { stored, progress }
 *
 * Onboarding tour progress for the signed-in learner, kept in learners.tour_progress.
 * The learner is always resolved from the token, never from the request.
 * PATCH merges into the stored value (seen/completed/skipped never revert).
 */
import { withAuth, getContextUser } from '../../lib/auth';
import { getServiceClient } from '../../lib/supabase';
import { apiSuccess, apiError, apiMethodNotAllowed } from '../../lib/response';
import { mergeTourProgress, normalizeTourProgress, tourProgressPatchSchema } from '../../../shared/contracts/tour-progress';

const handle = withAuth(async context => {
  const user = getContextUser(context);
  const db = getServiceClient(context.env as Parameters<typeof getServiceClient>[0]);
  const owned = await db.from('learners').select('id, tour_progress').eq('user_id', user.id).maybeSingle();
  if (owned.error) return apiError(503, 'TOUR_PROGRESS_UNAVAILABLE', 'Tour progress is temporarily unavailable.', context.request);
  const current = normalizeTourProgress(owned.data?.tour_progress);

  if (context.request.method === 'GET') {
    // Non-learner accounts have no learner row: report nothing stored, not an error.
    return apiSuccess({ stored: !!owned.data, progress: current }, context.request);
  }

  let body: unknown;
  try { body = await context.request.json(); }
  catch { return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON body.', context.request); }
  const parsed = tourProgressPatchSchema.safeParse(body);
  if (!parsed.success) return apiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid tour progress.', context.request);
  if (!owned.data) return apiError(404, 'NOT_FOUND', 'Tour progress is only stored for learner profiles.', context.request);

  const merged = mergeTourProgress(current, parsed.data.progress);
  const saved = await db.from('learners').update({ tour_progress: merged }).eq('id', owned.data.id);
  if (saved.error) return apiError(503, 'TOUR_PROGRESS_SAVE_FAILED', 'Tour progress could not be saved.', context.request);
  return apiSuccess({ stored: true, progress: merged }, context.request);
});

export const onRequest: PagesFunction = async context => {
  const response = ['GET', 'PATCH'].includes(context.request.method) ? await handle(context) : apiMethodNotAllowed();
  // Per-user data: never cache in shared caches.
  response.headers.set('Cache-Control', 'private, no-store');
  response.headers.set('Vary', 'Origin, Authorization, Cookie');
  return response;
};
