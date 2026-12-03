import { getServiceClient } from './supabase';
import type { PagesEnv } from './types';
import { HYBRID_PLAN_ID, SKILLPASSPORT_PRODUCT_ID } from './subscription-config';
import { isSubscriptionCurrent } from '../shared/lib/org-subscription';
import { requireSubscriptionAccess } from '../shared/lib/subscription-access';

const EDUCATIONAL_ORG_TYPES = new Set(['school', 'college', 'university']);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HYBRID_AUTH_WINDOW_MS = 15 * 60 * 1000;

export interface HybridAssessmentAccess {
  hybrid: {
    subscriptionId: string;
    productId: string;
    organizationId: string;
    validUntil: number;
  };
}

export interface AssessmentAccessInput {
  env: PagesEnv;
  request: Request;
  actorId: string;
  orgId?: string | null;
  mode: 'read' | 'write';
  actionKey?: 'assessment.start' | 'assessment.retake';
  assessmentCategory?: string;
}

async function hasErrorCode(response: Response, expectedStatus: number, expectedCode: string): Promise<boolean> {
  if (response.status !== expectedStatus) return false;
  try {
    const payload = (await response.clone().json()) as { error?: { code?: string } };
    return payload?.error?.code === expectedCode;
  } catch {
    return false;
  }
}

async function resolveHybridOrgAssessmentAccess(
  supabase: ReturnType<typeof getServiceClient>,
  orgId: string,
  mode: 'read' | 'write',
): Promise<HybridAssessmentAccess | null> {
  const { data: sub, error } = await supabase
    .from('subscription_cache')
    .select('id, plan_id, product_id, status, billing_cycle, subscription_start_date, subscription_end_date, lifecycle_state, plan_revision_id')
    .eq('organization_id', orgId)
    .eq('is_organization_subscription', true)
    .eq('plan_id', HYBRID_PLAN_ID)
    .is('lifecycle_state', null)
    .is('plan_revision_id', null)
    .order('subscription_start_date', { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle();

  if (error || !sub) return null;
  if (mode === 'write' && sub.status !== 'active') return null;
  if (!isSubscriptionCurrent(sub)) return null;

  const now = Date.now();
  const parsedEnd = sub.subscription_end_date ? Date.parse(sub.subscription_end_date) : null;
  const endMs = parsedEnd !== null && Number.isFinite(parsedEnd) ? parsedEnd : now + HYBRID_AUTH_WINDOW_MS;
  const validUntil = Math.min(now + HYBRID_AUTH_WINDOW_MS, endMs);
  if (validUntil <= now) return null;

  return {
    hybrid: {
      subscriptionId: String(sub.id).toLowerCase(),
      productId: String(sub.product_id || SKILLPASSPORT_PRODUCT_ID).toLowerCase(),
      organizationId: orgId,
      validUntil,
    },
  };
}

/**
 * Resolves assessment subscription access by checking the learner's personal
 * `user` subscription first, and falling back to an active educational
 * `organization` subscription (including admin-granted Hybrid contracts)
 * only when no personal subscription exists.
 */
export async function resolveAssessmentSubscriptionAccess(input: AssessmentAccessInput) {
  const userAccess = await requireSubscriptionAccess({
    env: input.env,
    request: input.request,
    actorId: input.actorId,
    subject: { kind: 'user', id: input.actorId },
    mode: input.mode,
    ...(input.actionKey === undefined ? {} : { actionKey: input.actionKey }),
    ...(input.assessmentCategory === undefined ? {} : { assessmentCategory: input.assessmentCategory }),
  });

  if (!(userAccess instanceof Response)) return userAccess;
  if (input.actionKey === 'assessment.retake') return userAccess;
  if (!(await hasErrorCode(userAccess, 403, 'SUBSCRIPTION_REQUIRED'))) return userAccess;

  const orgId = typeof input.orgId === 'string' && UUID_PATTERN.test(input.orgId)
    ? input.orgId.toLowerCase()
    : null;
  if (!orgId) return userAccess;

  const supabase = getServiceClient(input.env as any);
  const { data: membership, error: memberError } = await supabase
    .from('organization_members')
    .select('organization_id')
    .eq('user_id', input.actorId)
    .eq('organization_id', orgId)
    .eq('status', 'active')
    .maybeSingle();
  if (memberError || !membership) return userAccess;

  const { data: org, error: orgError } = await supabase
    .from('organizations')
    .select('id, organization_type')
    .eq('id', orgId)
    .maybeSingle();
  if (orgError || !org || !EDUCATIONAL_ORG_TYPES.has(String(org.organization_type))) {
    return userAccess;
  }

  const orgAccess = await requireSubscriptionAccess({
    env: input.env,
    request: input.request,
    actorId: input.actorId,
    subject: { kind: 'organization', id: orgId },
    mode: input.mode,
    ...(input.actionKey === undefined ? {} : { actionKey: input.actionKey }),
    ...(input.assessmentCategory === undefined ? {} : { assessmentCategory: input.assessmentCategory }),
  });

  if (orgAccess instanceof Response && (await hasErrorCode(orgAccess, 409, 'SUBSCRIPTION_SETUP_REQUIRED'))) {
    const hybridAccess = await resolveHybridOrgAssessmentAccess(supabase, orgId, input.mode);
    if (hybridAccess) return hybridAccess;
  }

  return orgAccess;
}
