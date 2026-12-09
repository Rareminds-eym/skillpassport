import { HYBRID_PLAN_ID } from '../lib/subscription-config';
import { requireSubscriptionAccess } from '../shared/lib/subscription-access';
/** Nav catalog and grants resolved using the same organization policy as API requests. */
import type { AuthenticatedPagesContext as AuthenticatedContext } from '../lib/types';
import { withAuth, getContextUser } from '../lib/auth';
import { apiError, apiSuccess } from '../lib/response';
import { getServiceClient } from '../lib/supabase';
import { resolveAdminOrganizationId, type AdminOrganizationType } from '../lib/admin-gate';
import { ssoListFeatureKeys } from '../lib/sso-client';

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
    if (!user.org_id) return apiError(403, 'SUBSCRIPTION_REQUIRED', 'An applicable organization subscription is required.', context.request);
    const accessResult = await requireSubscriptionAccess({ env: context.env as PagesEnv, request: context.request, actorId: user.id,
      subject: { kind: 'organization', id: user.org_id }, mode: 'read' });
    if (accessResult instanceof Response) {
      if (accessResult.status === 503) throw new Error('Organization plan unavailable');
      return apiError(403, 'SUBSCRIPTION_REQUIRED', 'An applicable organization subscription is required.', context.request);
    }
    const planId = accessResult.current?.state?.planId;
    if (!planId) throw new Error('Organization plan unavailable');
    const access = {
      isHybrid: typeof planId === 'string' && planId.toLowerCase() === HYBRID_PLAN_ID,
      features: (accessResult.bundle?.draft?.features ?? []).filter((g: { enabled?: boolean }) => g?.enabled === true).map((g: { key: string }) => g.key),
      organizationId: await resolveAdminOrganizationId(supabase, user.id, role.replace('_admin', '') as AdminOrganizationType, user.org_id),
    };
    const catalog = await ssoListFeatureKeys(context.env as unknown as Parameters<typeof ssoListFeatureKeys>[0]);
    const catalogRows = Array.isArray(catalog?.featureKeys) ? catalog.featureKeys : null;
    if (!catalogRows) throw new Error('Feature catalog unavailable');
    const data = catalogRows.filter((row: { product_code?: string; role?: string; is_active?: boolean }) =>
      row.product_code === 'skillpassport' && row.role === role && row.is_active === true);
    if (access.isHybrid && !data.length) throw new Error('Feature catalog unavailable');
    return apiSuccess({ featureKeys: (data || []).filter(row => row.is_active), ...access }, context.request);
  } catch {
    return apiError(503, 'FEATURE_ACCESS_UNAVAILABLE', 'Unable to verify organization feature access', context.request);
  }
});
