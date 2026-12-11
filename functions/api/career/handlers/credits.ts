import { apiSuccess, apiError } from '../../../lib/response';
import type { PagesEnv } from '../../../lib/types';
import { readAiCreditBalance } from '../../../lib/ai-credit-balance';

/** Career compatibility response over the canonical shared wallet; no local cache. */
export async function handleGetCareerCredits(request: Request, env: PagesEnv, userId: string): Promise<Response> {
  if (request.method !== 'GET') return apiError(405, 'ERROR', 'Method not allowed', request);
  try {
    const response = apiSuccess(await readAiCreditBalance(env, userId, 'career'), request);
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  } catch { return apiError(503, 'UNAVAILABLE', 'Credit service is unavailable', request); }
}
