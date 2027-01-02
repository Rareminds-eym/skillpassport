/**
 * Plan grant checks for UI affordances (show, lock, upgrade prompt).
 *
 * The only input is the current subscription read from `useSubscriptionQuery`,
 * which carries the published plan's feature grants and purchase mode. Plan
 * codes are never compared. Server endpoints enforce access independently.
 */

type Limit = { kind: 'finite'; value: number } | { kind: 'unlimited' } | { kind: 'contract_required' } | { kind: 'allocation_policy' };

export type PlanGrant =
  | { key: string; type: 'boolean'; enabled: boolean }
  | { key: string; type: 'enum'; enabled: boolean; value: string | null }
  | { key: string; type: 'numeric_limit' | 'metered'; enabled: boolean; limit: Limit };

export interface PlanSubscription {
  grants: PlanGrant[];
  isFreePlan: boolean;
}

const grantOf = (subscription: PlanSubscription | null | undefined, key: string) =>
  subscription?.grants.find(grant => grant.key === key);

const isUsable = (grant: PlanGrant) => {
  if (!grant.enabled) return false;
  if (grant.type === 'enum') return grant.value !== null;
  if (grant.type === 'numeric_limit') return grant.limit.kind !== 'finite' || grant.limit.value > 0;
  return true;
};

/** The plan publishes this feature and grants it. */
export function planAllows(subscription: PlanSubscription | null | undefined, key: string): boolean {
  const grant = grantOf(subscription, key);
  return grant !== undefined && isUsable(grant);
}

/**
 * The feature is locked: there is no subscription, or the plan publishes this
 * feature without granting it. A feature the plan does not publish is not gated.
 */
export function planRestricts(subscription: PlanSubscription | null | undefined, key: string): boolean {
  if (!subscription) return true;
  const grant = grantOf(subscription, key);
  return grant !== undefined && !isUsable(grant);
}

/** The subscriber is on a paid plan. */
export function isPaidPlan(subscription: PlanSubscription | null | undefined): boolean {
  return subscription?.isFreePlan === false;
}

/** Courses marked as paid open only when the plan grants course access. */
export function canOpenCourse(subscription: PlanSubscription | null | undefined, course: { requires_paid_plan?: boolean | null }): boolean {
  return course.requires_paid_plan !== true || planAllows(subscription, 'course_lte_assignments');
}
