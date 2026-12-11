/**
 * Get User Entitlements Handler — Gen2 replacement for the legacy
 * GET /api/payments/get-user-entitlements handler (deleted with the Gen1
 * payment surface; the Add-Ons tab read pending this migration).
 *
 * GET /api/subscriptions/addons?action=getUserEntitlements
 * Returns the authenticated actor's add-on entitlement rows, newest first.
 */

import { getContextUser } from '../../auth';
import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../types';
import { getServiceClient } from '../../supabase';
import { apiSuccess, apiDbError, apiError } from '../../response';

export async function handleGetUserEntitlements(context: AuthenticatedContext): Promise<Response> {
  const startTime = Date.now();
  const env = context.env as { SUPABASE_URL: string; SUPABASE_SERVICE_ROLE_KEY: string };

  try {
    const supabase = getServiceClient(env);
    const user = getContextUser(context);

    const { data, error } = await supabase
      .from('user_entitlements')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false });

    if (error) return apiDbError(error, context.request, { startTime });

    return apiSuccess(data || [], context.request, { startTime });
  } catch (error) {
    console.error('[GetUserEntitlements] Unhandled error:', error);
    return apiError(500, 'INTERNAL_ERROR', 'An internal error occurred', context.request, { startTime });
  }
}
