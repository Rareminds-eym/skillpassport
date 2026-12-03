import { HYBRID_PLAN_ID } from '../lib/subscription-config';
import { resolveUserEntitlement, type SubscriptionScope } from '../shared/lib/org-subscription';
/** Nav catalog and grants resolved using the same organization policy as API requests. */
import type { AuthenticatedPagesContext as AuthenticatedContext } from '../lib/types';
import { withAuth, getContextUser } from '../lib/auth';
import { getHybridOrganizationAccess, type AdminOrganizationType } from '../lib/hybrid-features';
import { apiError, apiSuccess } from '../lib/response';
import { getServiceClient } from '../lib/supabase';

import type { PagesEnv } from '../lib/types';

export const onRequestGet = withAuth(async (context: AuthenticatedContext) => {
  const role = new URL(context.request.url).searchParams.get('role');
  const user = getContextUser(context);
  if (!role || !['college_admin', 'school_admin', 'university_admin'].includes(role)) {
    return apiError(400, 'VALIDATION_ERROR', 'A supported admin role is required', context.request);
  }
  if (!user.roles?.includes(role)) return apiError(403, 'FORBIDDEN', 'Admin role required', context.request);
  try {
    const supabase = getServiceClient(context.env as unknown as PagesEnv);
    const subscription = await resolveUserEntitlement(supabase, user.id, { roles: user.roles, org_id: user.org_id, scope: role as SubscriptionScope });
    if (!subscription) return apiError(403, 'SUBSCRIPTION_REQUIRED', 'An applicable organization subscription is required.', context.request);
    if (!subscription.plan_code) throw new Error('Organization plan unavailable');
    const access = await getHybridOrganizationAccess(supabase, user.id, role.replace('_admin', '') as AdminOrganizationType,
      HYBRID_PLAN_ID, user.org_id, { plan_id: subscription.plan_id ?? null, features: subscription.features });
    const { data, error } = await supabase.from('feature_keys_cache')
      .select('key, role, nav_group, nav_label, nav_path, display_order, is_active')
      .eq('product_code', 'skillpassport').eq('role', role).order('display_order', { ascending: true });
    if (error || (access.isHybrid && !data?.length)) throw new Error('Feature catalog unavailable');
    return apiSuccess({ featureKeys: (data || []).filter(row => row.is_active), ...access }, context.request);
  } catch {
    return apiError(503, 'FEATURE_ACCESS_UNAVAILABLE', 'Unable to verify organization feature access', context.request);
  }
});
