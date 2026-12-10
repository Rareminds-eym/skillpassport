import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onRequestGet as catalog } from '../../../api/subscriptions/catalog';
import { onRequestGet as list } from '../../../api/subscriptions/index';
import type { PagesFunction } from '../../types';
import { SKILLPASSPORT_PRODUCT_ID } from '../../subscription-config';
import { catalogViewHeader, creditTermsView, featureTermsView } from '../../../../shared/contracts/subscription-catalog';
const io = vi.hoisted(() => ({ user: {} as Record<string, unknown>, authenticated: true, list: vi.fn(), catalog: vi.fn(), projection: vi.fn(), inventory: vi.fn(), database: vi.fn(), cacheInput: vi.fn() }));
vi.mock('../../auth', () => ({
  getAuthInstance: () => ({
    authenticate: (handler: (request: Request, auth: unknown) => Promise<Response>) =>
      (request: Request) => io.authenticated ? handler(request, { user: io.user }) : Response.json({}, { status: 401 })
  })
}));
vi.mock('../publication', () => ({
  readApplicationPlanProjections: async (...args: unknown[]) => {
    const stored = await io.projection(...args);
    return new Map([[stored.projection.bundle.draft.id, stored]]);
  }
}));
vi.mock('../catalog-inventory', () => ({
  catalogInventoryDatabase: io.database, readApplicationFeatureInventory: io.inventory,
  applicationFeatureDefinition: (value: unknown) => value
}));

const actor = 'a0000000-0000-4000-8000-000000000001', org = 'a0000000-0000-4000-8000-000000000002';
const id = 'b0000000-0000-4000-8000-000000000001', plan = 'c0000000-0000-4000-8000-000000000001';
const revision = 'd0000000-0000-4000-8000-000000000001', product = SKILLPASSPORT_PRODUCT_ID;
const binding = () => ({
  id, planId: plan, productId: product, subject: { kind: 'user', id: actor }, status: 'active',
  kind: 'initialized', revisionId: revision, version: 1, lifecycleOperations: ['cancel']
});
const discovery = () => ({ schemaVersion: 1, actorId: actor, productId: product, items: [binding()], nextCursor: id });
const terms = () => ({
  plan: { id: plan, code: `pln_${'a'.repeat(32)}`, productId: product }, revisionId: revision,
  revisionNumber: 1, name: 'Synthetic', audiences: ['synthetic'], purchaseMode: 'self_service',
  prices: [{
    id: actor, currency: 'TST', minorUnit: 2, amountMinor: 1234, intervalUnit: 'month', intervalCount: 1,
    quantityBasis: 'subscription', audiences: ['synthetic']
  }], features: [{ key: 'synthetic', type: 'boolean', enabled: true }]
});
const presentation = { priceLabel: 'starting_at', taxInclusive: false, badge: 'Synthetic badge', copy: null };
const listed = <T extends object>(value: T) => ({ ...value, presentation });
const tax = { kind: 'gst', rateBasisPoints: 1800, priceDisplay: 'exclusive' };
const catalogPage = () => ({ schemaVersion: 1, actorId: actor, productId: product, audience: 'synthetic', subjectKind: 'user', tax, plans: [listed(terms())], nextCursor: plan });
const projection = () => {
  const { revisionId, ...draft } = terms();
  return { projection: { bundle: { draft: { ...draft, id: revisionId, schemaVersion: 2 }, includedCredits: { rules: [] } } } };
};
const run = (handler: PagesFunction, query = '', bearer = true, configuration = {}, ray?: string, view?: string) => handler({
  request: new Request('https://owner.invalid/api/subscriptions/test' + query,
    { headers: { ...(bearer ? { authorization: 'Bearer synthetic-token' } : {}), ...(ray ? { 'cf-ray': ray } : {}),
      ...(view ? { [catalogViewHeader]: view } : {}) } }),
  env: { SKILLPASSPORT_PRODUCT_ID: product, SSO_SERVICE: { listSubscriptionExecutions: io.list, listPublishedSubscriptionPlans: io.catalog }, ...configuration },
  params: {}, data: {}, waitUntil: vi.fn(), next: vi.fn(),
} as unknown as Parameters<PagesFunction>[0]);
afterEach(() => vi.restoreAllMocks());
beforeEach(() => {
  vi.resetAllMocks(); io.authenticated = true;
  io.user = { sub: actor, org_id: org, membership_status: 'active', is_email_verified: true };
  io.list.mockResolvedValue(discovery()); io.catalog.mockResolvedValue(catalogPage()); io.projection.mockResolvedValue(projection());
  io.database.mockReturnValue({}); io.inventory.mockResolvedValue([{ key: 'synthetic', type: 'boolean' }]);
});
describe('subscription discovery and published catalog HTTP owner contracts', () => {
  it.each(['qa', 'production', 'development', undefined])('reads the canonical catalog without an external product ID in %s', async environment => {
    const productId = SKILLPASSPORT_PRODUCT_ID;
    const page = catalogPage();
    page.productId = productId;
    page.plans[0].plan.productId = productId;
    const stored = projection();
    stored.projection.bundle.draft.plan.productId = productId;
    io.catalog.mockResolvedValue(page);
    io.projection.mockResolvedValue(stored);
    const response = await run(catalog, '', true, { ENVIRONMENT: environment, SKILLPASSPORT_PRODUCT_ID: undefined });
    expect(response.status).toBe(200);
    expect(io.catalog).toHaveBeenCalledExactlyOnceWith('synthetic-token', productId,
      [{ key: 'synthetic', type: 'boolean' }], null);
    expect(await response.json()).toEqual({ ...page, eligiblePlanId: null, offerAccepted: false });
  });
  it('still rejects a catalog from another product', async () => {
    io.catalog.mockResolvedValue({ ...catalogPage(), productId: actor });
    expect((await run(catalog)).status).toBe(503);
    expect(io.projection).not.toHaveBeenCalled();
  });
  it('forwards only the verified token, configured product and explicit cursor', async () => {
    const response = await run(list);
    expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual(discovery());
    expect(io.list).toHaveBeenCalledExactlyOnceWith('synthetic-token', product, null);
  });
  it.each(['?cursor=bad', '?cursor=' + id + '&cursor=' + id, '?actorId=' + actor, '?productId=' + product])('rejects query %s before owner access', async query => {
    expect((await run(list, query)).status).toBe(400); expect((await run(catalog, query)).status).toBe(400);
    expect(io.list).not.toHaveBeenCalled(); expect(io.catalog).not.toHaveBeenCalled(); expect(io.database).not.toHaveBeenCalled();
  });
  it('denies missing authentication, revoked membership and forced password changes', async () => {
    expect((await run(list, '', false)).status).toBe(401);
    io.user.membership_status = 'inactive'; expect((await run(list)).status).toBe(403);
    io.user.membership_status = 'active'; io.user.user_metadata = { must_change_password: true };
    expect((await run(catalog)).status).toBe(403); expect(io.list).not.toHaveBeenCalled(); expect(io.catalog).not.toHaveBeenCalled();
  });
  it('retains owner denial rather than returning empty success', async () => {
    io.list.mockResolvedValue({ kind: 'forbidden' }); io.catalog.mockResolvedValue({ kind: 'forbidden' });
    expect((await run(list)).status).toBe(403); expect((await run(catalog)).status).toBe(403); expect(io.projection).not.toHaveBeenCalled();
  });
  it.each(['actor', 'product', 'subject', 'organization', 'partial', 'duplicate', 'cursor'])('rejects discovery %s drift', async defect => {
    const value = discovery();
    if (defect === 'actor') value.actorId = org;
    if (defect === 'product') value.items[0].productId = org;
    if (defect === 'subject') value.items[0].subject.id = org;
    if (defect === 'organization') value.items[0].subject = { kind: 'organization', id: product };
    if (defect === 'partial') value.items[0].kind = 'uninitialized';
    if (defect === 'duplicate') value.items.push(value.items[0]);
    if (defect === 'cursor') value.nextCursor = actor;
    io.list.mockResolvedValue(value); expect((await run(list)).status).toBe(503);
  });
  it('accepts explicit uninitialized state and filtered page progress without fabricating terms', async () => {
    io.list.mockResolvedValue({ ...discovery(), items: [{ ...binding(), kind: 'uninitialized', revisionId: null, version: null, lifecycleOperations: [] }] });
    expect((await run(list)).status).toBe(200);
    io.list.mockResolvedValue({ ...discovery(), items: [] }); expect((await run(list)).status).toBe(200);
    io.list.mockResolvedValue({ ...discovery(), items: [], nextCursor: null }); expect((await run(list, '?cursor=' + id)).status).toBe(200);
    expect(io.projection).not.toHaveBeenCalled();
  });
  it.each([[1, 200], [49, 200], [50, 503]])('ends discovery at a null cursor only on a short page (%i items: %i)', async (count, status) => {
    const items = Array.from({ length: count }, (_, index) => ({ ...binding(), id: `b0000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}` }));
    io.list.mockResolvedValue({ ...discovery(), items, nextCursor: null });
    expect((await run(list)).status).toBe(status);
  });
  it('returns complete published terms only after independent app projection verification', async () => {
    const response = await run(catalog);
    expect(response.status).toBe(200); expect(await response.json()).toEqual({ ...catalogPage(), eligiblePlanId: null, offerAccepted: false });
    expect(io.catalog).toHaveBeenCalledExactlyOnceWith('synthetic-token', product, [{ key: 'synthetic', type: 'boolean' }], null);
    expect(io.projection).toHaveBeenCalledExactlyOnceWith({}, [{ planId: plan, revisionId: revision }], product, [{ key: 'synthetic', type: 'boolean' }]);
    expect(io.inventory).toHaveBeenCalledTimes(1);
  });
  it('returns the published sales floor only to the enhanced buyer view and keeps checkout prices empty', async () => {
    const offer = { ...terms(), purchaseMode: 'contact_sales', prices: [] };
    const display = { ...presentation, salesStartingPrice: { currency: 'TST', minorUnit: 2, amountMinor: 12500, intervalUnit: 'year' } };
    const { revisionId, ...draft } = offer;
    io.catalog.mockResolvedValue({ ...catalogPage(), plans: [{ ...offer, presentation: display }] });
    io.projection.mockResolvedValue({ projection: { bundle: { draft: { ...draft, id: revisionId, schemaVersion: 2 },
      includedCredits: { rules: [] } } } });
    const legacy = await run(catalog);
    expect(legacy.status).toBe(200);
    expect(await legacy.json()).toEqual({ ...catalogPage(), plans: [listed(offer)], eligiblePlanId: null, offerAccepted: false });
    const enhanced = await run(catalog, '', true, {}, undefined, creditTermsView);
    expect(enhanced.status).toBe(200);
    expect(await enhanced.json()).toMatchObject({ plans: [{ ...offer, presentation: display, creditTerms: [] }] });
  });
  it('discloses published learning details without turning a preview into a granted assignment', async () => {
    const grants = [
      { key: 'course_lte_assignments', type: 'numeric_limit', enabled: false, limit: { kind: 'finite', value: 0 } },
      { key: 'assessment_attempts', type: 'numeric_limit', enabled: true, limit: { kind: 'finite', value: 3 } },
    ];
    const offer = { ...terms(), features: grants };
    const display = { ...presentation, courseLtePreview: 'sample_listing', assessmentQuotaPeriod: 'billing_period',
      featureDisclosures: [{ featureKey: 'assessment_attempts', description: '3 assessments/learner/year' }] };
    const { revisionId, ...draft } = offer;
    io.catalog.mockResolvedValue({ ...catalogPage(), plans: [{ ...offer, presentation: display }] });
    io.projection.mockResolvedValue({ projection: { bundle: { draft: { ...draft, id: revisionId, schemaVersion: 2 },
      includedCredits: { rules: [] } } } });
    const response = await run(catalog, '', true, {}, undefined, featureTermsView);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ plans: [{ features: grants, presentation: display }] });
    expect(io.catalog).toHaveBeenCalledWith('synthetic-token', product, expect.anything(), null, undefined, undefined, true);
    const prior = await run(catalog, '', true, {}, undefined, creditTermsView);
    expect(prior.status).toBe(200);
    expect(await prior.json()).not.toHaveProperty('plans.0.presentation.featureDisclosures');
  });
  it('isolates credit-term views in the cache and discloses only terms for the buyer audience', async () => {
    const offer = { ...terms(), audiences: ['synthetic', 'other'], features: [
      { key: 'synthetic', type: 'metered', enabled: true, limit: { kind: 'allocation_policy' } },
    ] };
    const { revisionId, ...draft } = offer;
    const rule = { featureKey: 'synthetic', recipient: 'managed_learner', quantity: { kind: 'finite', value: 0 },
      cadence: { kind: 'monthly', timePolicyId: id }, rollover: { kind: 'none' }, poolKey: 'private-pool' };
    io.catalog.mockResolvedValue({ ...catalogPage(), plans: [listed(offer)] });
    io.projection.mockResolvedValue({ projection: { bundle: { draft: { ...draft, id: revisionId, schemaVersion: 2 },
      includedCredits: { rules: [
        { ...rule, audiences: ['synthetic'] },
        { ...rule, audiences: ['other'], quantity: { kind: 'finite', value: 91 } },
      ] } } } });
    const legacy = await run(catalog);
    expect(legacy.status).toBe(200);
    expect(await legacy.json()).toEqual({ ...catalogPage(), plans: [listed(offer)], eligiblePlanId: null, offerAccepted: false });
    const enhanced = await run(catalog, '', true, {}, undefined, creditTermsView);
    expect(enhanced.status).toBe(200);
    expect(await enhanced.json()).toEqual({ ...catalogPage(), eligiblePlanId: null, offerAccepted: false, plans: [{ ...listed(offer), creditTerms: [
      { featureKey: 'synthetic', recipient: 'managed_learner', quantity: { kind: 'finite', value: 0 }, cadence: 'monthly', rollover: 'none' },
    ] }] });
    expect(io.cacheInput.mock.calls).toEqual([[{ cursor: null }], [{ cursor: null, view: creditTermsView }]]);
  });
  it('rejects an enhanced catalog when a verified offer has no buyer-scoped credit term', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const offer = { ...terms(), features: [{ key: 'synthetic', type: 'metered', enabled: true, limit: { kind: 'allocation_policy' } }] };
    const { revisionId, ...draft } = offer;
    io.catalog.mockResolvedValue({ ...catalogPage(), plans: [listed(offer)] });
    io.projection.mockResolvedValue({ projection: { bundle: { draft: { ...draft, id: revisionId, schemaVersion: 2 },
      includedCredits: { rules: [] } } } });
    expect((await run(catalog, '', true, {}, undefined, creditTermsView)).status).toBe(503);
    expect(log).toHaveBeenCalledOnce();
  });
  it('preserves free offers through owner and application projection without inventing a billing interval', async () => {
    const value = { ...terms(), purchaseMode: 'free', prices: [] };
    io.catalog.mockResolvedValue({ ...catalogPage(), plans: [listed(value)] });
    const { revisionId, ...draft } = value;
    io.projection.mockResolvedValue({ projection: { bundle: { draft: { ...draft, id: revisionId, schemaVersion: 2 } } } });
    const response = await run(catalog);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ plans: [listed(value)] });
  });
  it.each(['missing', 'tax_display', 'tax_absent'])('refuses %s published display terms before reading projections', async defect => {
    const page: Record<string, unknown> = catalogPage();
    if (defect === 'missing') page.plans = [terms()];
    if (defect === 'tax_display') page.plans = [{ ...terms(), presentation: { ...presentation, taxInclusive: true } }];
    if (defect === 'tax_absent') delete page.tax;
    io.catalog.mockResolvedValue(page);
    expect((await run(catalog)).status).toBe(503);
    expect(io.projection).not.toHaveBeenCalled();
  });
  it('rejects a free offer carrying checkout prices before reading its projection', async () => {
    io.catalog.mockResolvedValue({ ...catalogPage(), plans: [listed({ ...terms(), purchaseMode: 'free' })] });
    expect((await run(catalog)).status).toBe(503);
    expect(io.projection).not.toHaveBeenCalled();
  });
  it.each([
    { type: 'numeric_limit', enabled: false, limit: { kind: 'contract_required' } },
    { type: 'metered', enabled: true, limit: { kind: 'finite', value: 5 } },
    { type: 'metered', enabled: true, limit: { kind: 'unlimited' } },
    { type: 'metered', enabled: false, limit: { kind: 'contract_required' } },
    { type: 'metered', enabled: true, limit: { kind: 'allocation_policy' } },
  ])('preserves canonical feature-grant variants %j', async grant => {
    const value = { ...terms(), features: [{ key: 'synthetic', ...grant }] };
    io.catalog.mockResolvedValue({ ...catalogPage(), plans: [listed(value)] });
    const { revisionId, ...draft } = value;
    io.projection.mockResolvedValue({ projection: { bundle: { draft: { ...draft, id: revisionId, schemaVersion: 2 } } } });
    const response = await run(catalog);
    expect(response.status).toBe(200); expect(await response.json()).toMatchObject({ plans: [listed(value)] });
  });
  it.each(['price', 'feature', 'revision', 'product', 'extra'])('rejects published projection %s differences', async defect => {
    const stored = projection();
    if (defect === 'price') stored.projection.bundle.draft.prices[0].amountMinor++;
    if (defect === 'feature') stored.projection.bundle.draft.features[0].enabled = false;
    if (defect === 'revision') stored.projection.bundle.draft.id = actor;
    if (defect === 'product') stored.projection.bundle.draft.plan.productId = actor;
    if (defect === 'extra') Object.assign(stored.projection.bundle.draft, { fabricated: true });
    io.projection.mockResolvedValue(stored);
    expect((await run(catalog)).status).toBe(503);
  });
  it('does not read a legacy catalog or retry an unavailable projection', async () => {
    io.projection.mockRejectedValue(new Error('missing'));
    expect((await run(catalog)).status).toBe(503); expect(io.projection).toHaveBeenCalledTimes(1); expect(io.catalog).toHaveBeenCalledTimes(1);
  });
  it('logs the failing catalog stage and Ray ID without request or provider details', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const ray = '0123456789abcdef-BLR';
    io.projection.mockRejectedValue(new Error('private-upstream-detail'));
    const response = await run(catalog, '?cursor=' + id, true, {}, ray);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'Subscription service unavailable' });
    expect(log).toHaveBeenCalledOnce();
    const output = String(log.mock.calls[0][0]);
    expect(JSON.parse(output)).toMatchObject({ service: 'subscription-read', resource: 'catalog', stage: 'projection', status: 503, ray });
    for (const secret of ['private-upstream-detail', 'synthetic-token', id, actor, org]) {
      expect(output).not.toContain(secret);
    }
  });
  it('rejects a foreign catalog payload without logging untrusted Ray headers', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    io.catalog.mockResolvedValue({ ...catalogPage(), actorId: org });
    expect((await run(catalog, '', true, {}, 'private-header-detail')).status).toBe(503);
    expect(log).toHaveBeenCalledOnce();
    const details = JSON.parse(String(log.mock.calls[0][0]));
    expect(details).toMatchObject({ resource: 'catalog', stage: 'owner-payload', status: 503 });
    expect(details).not.toHaveProperty('ray');
    expect(io.projection).not.toHaveBeenCalled();
  });
  it('returns empty success only for an explicit empty owner catalog', async () => {
    io.catalog.mockResolvedValue({ ...catalogPage(), plans: [], nextCursor: null });
    const response = await run(catalog); expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ plans: [] }); expect(io.projection).not.toHaveBeenCalled();
  });
});

// HTTP contract tests isolate cache persistence; dedicated read-cache tests exercise the real owner.
vi.mock('../read-cache', async importOriginal => ({
  ...await importOriginal<typeof import('../read-cache')>(),
  readThroughSubscription: async (_database: unknown, _scope: unknown, _resource: unknown, input: unknown,
    load: () => Promise<unknown>, validate: (value: unknown) => unknown) => {
    io.cacheInput(input);
    return validate(await load());
  },
  withSubscriptionReadInvalidation: async (_database: unknown, _product: unknown, execute: () => Promise<unknown>) => execute(),
}));
