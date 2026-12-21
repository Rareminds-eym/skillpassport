/**
 * Get User Entitlements Handler — Industrial Grade
 *
 * GET /api/payments/get-user-entitlements
 */

import { getContextUser } from '../../../lib/auth';
import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../../lib/types';
import { getServiceClient } from '../../../lib/supabase';
import { apiSuccess, apiDbError, apiError } from '../../../lib/response';

export async function handleGetUserEntitlements(context: AuthenticatedContext): Promise<Response> {
  const startTime = Date.now();
  const env = context.env as { SUPABASE_URL: string; SUPABASE_SERVICE_ROLE_KEY: string };

  try {
    const supabase = getServiceClient(env);
    const user = getContextUser(context);
    const userId = user.id;

    const { data, error } = await supabase
      .from('user_entitlements')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });

    if (error) return apiDbError(error, context.request, { startTime });

    return apiSuccess(data || [], context.request, { startTime });
  } catch (error) {
    console.error('[GetUserEntitlements] Unhandled error:', error);
    return apiError(500, 'INTERNAL_ERROR', 'An internal error occurred', context.request, { startTime });
  }
}
