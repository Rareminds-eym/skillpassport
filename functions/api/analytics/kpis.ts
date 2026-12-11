/**
 * Analytics - KPIs API
 */
import { withAuth, getContextUser } from '../../lib/auth';
import { getServiceClient } from '../../lib/supabase';
import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../lib/types';
import { apiSuccess, apiError } from '../../lib/response';

export const onRequestGet = withAuth(async (context: AuthenticatedContext) => {
  const user = getContextUser(context);
  const env = context.env as Record<string, string>;
  const supabase = getServiceClient(env as any);

  const url = new URL(context.request.url);
  const period = url.searchParams.get('period') || 'month';

  const { data, error } = await supabase
    .from('analytics_kpis')
    .select('*')
    .eq('period', period)
    .order('date', { ascending: false })
    .limit(30);

  if (error) return apiError(500, 'INTERNAL_ERROR', error.message, context.request);
  return apiSuccess({ kpis: data }, context.request);
});
