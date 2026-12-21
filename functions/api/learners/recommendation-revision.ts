import { withAuth, getContextUser } from '../../lib/auth';
import { getServiceClient } from '../../lib/supabase';
import { apiSuccess, apiError, apiMethodNotAllowed } from '../../lib/response';
import { privateRecommendations } from '../../lib/job-recommendations';
import { readRecommendationFreshness } from '../embedding/services/textBuilder';
import { careerPreferencesSchema } from '../../../shared/contracts/career-preferences';
import { prepareRecommendationLearning } from '../../lib/recommendation-learning';
import { LearningError } from '../../lib/learning-eligibility';
import { createLogger } from '../../lib/logger';

const logger = createLogger('recommendation-revision');
type RevisionStage = 'profile' | 'preferences' | 'preferences_validation' | 'learning' | 'freshness';
function unavailable(request: Request, stage: RevisionStage, code: string, message: string) {
  const response = apiError(503, code, message, request);
  // Never log preference contents, upstream responses, URLs or credentials.
  logger.warn('recommendation_revision_unavailable', {
    stage, code, requestId: response.headers.get('X-Request-ID') ?? undefined,
  });
  return response;
}

const get = withAuth(async context => {
  const user = getContextUser(context);
  const learnerId = new URL(context.request.url).searchParams.get('learnerId');
  if (!learnerId || !/^[a-f0-9-]{36}$/i.test(learnerId)) return apiError(400, 'VALIDATION_ERROR', 'A learner ID is required.', context.request);
  const db = getServiceClient(context.env as any);
  const own = await db.from('learners').select('id').eq('user_id', user.id).eq('id', learnerId).maybeSingle();
  if (own.error) return unavailable(context.request, 'profile', 'PROFILE_UNAVAILABLE', 'Your profile is temporarily unavailable.');
  if (!own.data) return apiError(403, 'FORBIDDEN', 'The learner profile is unavailable for this account.', context.request);
  let stage: RevisionStage = 'preferences';
  try {
    const row = await db.from('learner_career_preferences').select('preferences').eq('learner_id', learnerId).maybeSingle();
    if (row.error) throw new Error('Preferences unavailable');
    stage = 'preferences_validation';
    const preferences = careerPreferencesSchema.parse(row.data?.preferences ?? {});
    stage = 'learning';
    await prepareRecommendationLearning(db, context.env as any, learnerId, user.id, preferences);
    stage = 'freshness';
    return apiSuccess({ learnerId, ...await readRecommendationFreshness(db, learnerId, user.id) }, context.request);
  }
  catch (error) {
    return error instanceof LearningError
      ? unavailable(context.request, stage, 'LEARNING_UNAVAILABLE', 'Learning verification is temporarily unavailable. Please retry later.')
      : unavailable(context.request, stage, 'EVIDENCE_UNAVAILABLE', 'Career context is temporarily unavailable.');
  }
});
export const onRequest: PagesFunction = async context => privateRecommendations(context.request.method === 'GET' ? await get(context) : apiMethodNotAllowed());
