// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireSubscriptionAccess: vi.fn(),
  from: vi.fn(),
  membership: null as { organization_id: string } | null,
  orgRow: null as { id: string; organization_type: string } | null,
  subCacheRow: null as Record<string, unknown> | null,
}));

vi.mock('../shared/lib/subscription-access', () => ({
  requireSubscriptionAccess: mocks.requireSubscriptionAccess,
}));

vi.mock('../lib/supabase', () => ({
  getServiceClient: () => ({ from: mocks.from }),
}));

import { resolveAssessmentSubscriptionAccess } from '../lib/assessment-subscription';
import { HYBRID_PLAN_ID, SKILLPASSPORT_PRODUCT_ID } from '../lib/subscription-config';

const actorId = '10000000-0000-4000-8000-000000000001';
const orgId = '70000000-0000-4000-8000-000000000001';
const request = new Request('https://fixture.invalid/api/assessment/save-response', { method: 'POST' });
const env = {} as any;

const jsonError = (status: number, code: string) =>
  new Response(JSON.stringify({ success: false, data: null, error: { code, message: code } }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

describe('resolveAssessmentSubscriptionAccess', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.membership = { organization_id: orgId };
    mocks.orgRow = { id: orgId, organization_type: 'school' };
    mocks.subCacheRow = null;
    mocks.from.mockImplementation((table: string) => {
      if (table === 'organization_members') {
        const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: mocks.membership, error: null }) };
        return q;
      }
      if (table === 'organizations') {
        const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: mocks.orgRow, error: null }) };
        return q;
      }
      if (table === 'subscription_cache') {
        const q: any = { select: () => q, eq: () => q, is: () => q, order: () => q, limit: () => q, maybeSingle: async () => ({ data: mocks.subCacheRow, error: null }) };
        return q;
      }
      throw new Error(`Unexpected table ${table}`);
    });
  });

  it('uses personal user subscription first without querying organization tables', async () => {
    const userDecision = { current: { access: 'full' } };
    mocks.requireSubscriptionAccess.mockResolvedValueOnce(userDecision);

    const res = await resolveAssessmentSubscriptionAccess({ env, request, actorId, orgId, mode: 'write' });
    expect(res).toBe(userDecision);
    expect(mocks.requireSubscriptionAccess).toHaveBeenCalledTimes(1);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it.each(['school', 'college', 'university'])('falls back to %s organization subscription for read and write routes', async (orgType) => {
    mocks.orgRow = { id: orgId, organization_type: orgType };
    const orgDecision = { current: { access: 'full' } };
    mocks.requireSubscriptionAccess
      .mockResolvedValueOnce(jsonError(403, 'SUBSCRIPTION_REQUIRED'))
      .mockResolvedValueOnce(orgDecision);

    const res = await resolveAssessmentSubscriptionAccess({
      env,
      request,
      actorId,
      orgId: orgId.toUpperCase(),
      mode: 'read',
    });

    expect(res).toBe(orgDecision);
    expect(mocks.requireSubscriptionAccess).toHaveBeenNthCalledWith(2, expect.objectContaining({
      actorId,
      subject: { kind: 'organization', id: orgId },
      mode: 'read',
    }));
  });

  it('never falls back on 402 PROMO_PAYMENT_REQUIRED', async () => {
    const promo = jsonError(402, 'PROMO_PAYMENT_REQUIRED');
    mocks.requireSubscriptionAccess.mockResolvedValueOnce(promo);

    const res = await resolveAssessmentSubscriptionAccess({ env, request, actorId, orgId, mode: 'write' });
    expect(res).toBe(promo);
    expect(mocks.requireSubscriptionAccess).toHaveBeenCalledTimes(1);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('authorizes active admin-granted Hybrid organization subscriptions when org lifecycle is uninitialized', async () => {
    const subId = 'b0000000-0000-4000-8000-000000000001';
    mocks.subCacheRow = {
      id: subId,
      plan_id: HYBRID_PLAN_ID,
      product_id: null,
      status: 'active',
      billing_cycle: 'annual',
      subscription_start_date: new Date(Date.now() - 86400000).toISOString(),
      subscription_end_date: new Date(Date.now() + 86400000).toISOString(),
      lifecycle_state: null,
      plan_revision_id: null,
    };
    mocks.requireSubscriptionAccess
      .mockResolvedValueOnce(jsonError(403, 'SUBSCRIPTION_REQUIRED'))
      .mockResolvedValueOnce(jsonError(409, 'SUBSCRIPTION_SETUP_REQUIRED'));

    const res = await resolveAssessmentSubscriptionAccess({ env, request, actorId, orgId, mode: 'write' });
    expect(res).toEqual({
      hybrid: {
        subscriptionId: subId,
        productId: SKILLPASSPORT_PRODUCT_ID,
        organizationId: orgId,
        validUntil: expect.any(Number),
      },
    });
  });

  it('keeps 409 SUBSCRIPTION_SETUP_REQUIRED for non-Hybrid or expired Hybrid subscriptions', async () => {
    const setupErr = jsonError(409, 'SUBSCRIPTION_SETUP_REQUIRED');
    mocks.subCacheRow = {
      id: 'b0000000-0000-4000-8000-000000000001',
      plan_id: HYBRID_PLAN_ID,
      product_id: SKILLPASSPORT_PRODUCT_ID,
      status: 'active',
      billing_cycle: 'annual',
      subscription_start_date: new Date(Date.now() - 172800000).toISOString(),
      subscription_end_date: new Date(Date.now() - 86400000).toISOString(),
      lifecycle_state: null,
      plan_revision_id: null,
    };
    mocks.requireSubscriptionAccess
      .mockResolvedValueOnce(jsonError(403, 'SUBSCRIPTION_REQUIRED'))
      .mockResolvedValueOnce(setupErr);

    const res = await resolveAssessmentSubscriptionAccess({ env, request, actorId, orgId, mode: 'write' });
    expect(res).toBe(setupErr);
  });
});
