import type { PagesEnv } from '../../../lib/types';
import { getContextUser } from '../../../lib/auth';
import { apiError, apiSuccess } from '../../../lib/response';
import { readAiCreditBalance } from '../../../lib/ai-credit-balance';

/** Authenticated read-only balance display; no grants or cache writes. */
export async function handleTutorCredits(context: { request: Request; env: PagesEnv; data?: Parameters<typeof getContextUser>[0]['data'] }) {
  const { request, env } = context;
  if (request.method !== 'GET') return apiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed', request);
  const userId = getContextUser(context).id;
  try {
    const response = apiSuccess(await readAiCreditBalance(env, userId, 'wallet'), request);
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  } catch { return apiError(503, 'CREDIT_SERVICE_UNAVAILABLE', 'AI credit balance is temporarily unavailable', request); }
}
