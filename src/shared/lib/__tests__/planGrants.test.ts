import { describe, expect, it } from 'vitest';
import { canOpenCourse, isPaidPlan, planAllows, planRestricts, type PlanGrant, type PlanSubscription } from '../planGrants';

// Grants as published for the learner plans (seed 20270326000000_seed_subscription_catalog.sql).
const discover: PlanSubscription = { isFreePlan: true, grants: [
  { key: 'course_lte_assignments', type: 'numeric_limit', enabled: false, limit: { kind: 'finite', value: 0 } },
  { key: 'assessment_access', type: 'boolean', enabled: false },
  { key: 'learner_portfolio', type: 'enum', enabled: true, value: 'basic_profile_only' },
  { key: 'profile_review', type: 'enum', enabled: false, value: null },
] };
const skillStarter: PlanSubscription = { isFreePlan: false, grants: [
  { key: 'course_lte_assignments', type: 'numeric_limit', enabled: true, limit: { kind: 'finite', value: 3 } },
  { key: 'assessment_access', type: 'boolean', enabled: true },
] };
const plan = (grant: PlanGrant): PlanSubscription => ({ isFreePlan: false, grants: [grant] });

describe('planAllows', () => {
  it('follows the published grant', () => {
    expect(planAllows(discover, 'course_lte_assignments')).toBe(false);
    expect(planAllows(discover, 'assessment_access')).toBe(false);
    expect(planAllows(discover, 'learner_portfolio')).toBe(true);
    expect(planAllows(skillStarter, 'course_lte_assignments')).toBe(true);
    expect(planAllows(skillStarter, 'assessment_access')).toBe(true);
  });
  it('treats a zero limit, a missing enum value and an unpublished feature as not granted', () => {
    expect(planAllows(plan({ key: 'k', type: 'numeric_limit', enabled: true, limit: { kind: 'finite', value: 0 } }), 'k')).toBe(false);
    expect(planAllows(plan({ key: 'k', type: 'numeric_limit', enabled: true, limit: { kind: 'unlimited' } }), 'k')).toBe(true);
    expect(planAllows(plan({ key: 'k', type: 'enum', enabled: true, value: null }), 'k')).toBe(false);
    expect(planAllows(skillStarter, 'learner_portfolio')).toBe(false);
    expect(planAllows(null, 'assessment_access')).toBe(false);
  });
});

describe('planRestricts', () => {
  it('locks only features the plan publishes without granting', () => {
    expect(planRestricts(discover, 'course_lte_assignments')).toBe(true);
    expect(planRestricts(discover, 'profile_review')).toBe(true);
    expect(planRestricts(discover, 'learner_portfolio')).toBe(false);
    expect(planRestricts(skillStarter, 'learner_portfolio')).toBe(false);
  });
  it('locks everything without a subscription', () => {
    expect(planRestricts(null, 'learner_portfolio')).toBe(true);
    expect(planRestricts(undefined, 'anything')).toBe(true);
  });
});

describe('isPaidPlan', () => {
  it('reads the published purchase mode', () => {
    expect(isPaidPlan(discover)).toBe(false);
    expect(isPaidPlan(skillStarter)).toBe(true);
    expect(isPaidPlan(null)).toBe(false);
  });
});

describe('canOpenCourse', () => {
  it('opens free courses for everyone and paid courses only with course access', () => {
    expect(canOpenCourse(null, { requires_paid_plan: false })).toBe(true);
    expect(canOpenCourse(discover, { requires_paid_plan: false })).toBe(true);
    expect(canOpenCourse(discover, { requires_paid_plan: true })).toBe(false);
    expect(canOpenCourse(null, { requires_paid_plan: true })).toBe(false);
    expect(canOpenCourse(skillStarter, { requires_paid_plan: true })).toBe(true);
  });
});
