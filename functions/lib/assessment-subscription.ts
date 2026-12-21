import { getServiceClient } from './supabase';
import type { PagesEnv } from './types';
import { requireSubscriptionAccess } from '../shared/lib/subscription-access';

const EDUCATIONAL_ORG_TYPES = new Set(['school', 'college', 'university']);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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

/**
 * Resolves assessment subscription access by checking the learner's personal
 * `user` subscription first, and falling back to an active educational
 * `organization` subscription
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

  return orgAccess;
}
