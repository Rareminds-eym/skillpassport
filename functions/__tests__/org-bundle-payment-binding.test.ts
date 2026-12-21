// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({
  tables: {} as Record<string, unknown>,
  createOrder: vi.fn(),
  verifySignature: vi.fn(),
  getPayment: vi.fn(),
  getOrder: vi.fn(),
  createSubscription: vi.fn(),
  getByPayment: vi.fn(),
  recordTransaction: vi.fn(),
  syncSubscription: vi.fn(),
  recordBundlePurchase: vi.fn(),
  user: { id: 'admin-1', email: 'admin@example.edu', roles: ['school_admin'], org_id: 'org-1' },
}));

vi.mock('../lib/auth', () => ({ getContextUser: () => f.user }));
vi.mock('../lib/logger', () => ({ createLogger: () => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() }) }));
vi.mock('../lib/supabase', () => ({
  getServiceClient: () => ({
    from(table: string) {
      const row = () => f.tables[table] ?? null;
      const chain: Record<string, unknown> = {
        select: vi.fn(() => chain),
        eq: vi.fn(() => chain),
        in: vi.fn(() => chain),
        order: vi.fn(() => chain),
        limit: vi.fn(() => chain),
        upsert: vi.fn(() => chain),
        maybeSingle: vi.fn(async () => {
          const value: unknown = row();
          return { data: Array.isArray(value) ? (value[0] ?? null) : value, error: null };
        }),
        single: vi.fn(async () => {
          const value: unknown = row();
          return { data: Array.isArray(value) ? (value[0] ?? null) : value, error: null };
        }),
        then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
          Promise.resolve({
            data: table === 'user_entitlements'
              ? [{ id: 'ent-1', bundle_id: 'bundle-1', status: 'active' }]
              : row(),
            error: null,
          }).then(resolve, reject),
      };
      return chain;
    },
  }),
}));
vi.mock('../api/payments/lib/paymentBinding', () => ({
  getPaymentWorker: () => ({
    createOrder: f.createOrder,
    verifyPaymentSignature: f.verifySignature,
    getPayment: f.getPayment,
    getOrder: f.getOrder,
  }),
  rpcErrorResponse: () => new Response(null, { status: 422 }),
}));
vi.mock('../lib/sso-client', () => ({
  ssoCreateSubscription: f.createSubscription,
  ssoGetSubscriptionByPayment: f.getByPayment,
  ssoRecordTransaction: f.recordTransaction,
  ssoSyncSubscription: f.syncSubscription,
  ssoRecordBundlePurchase: f.recordBundlePurchase,
}));

import { handleCreateBundleOrder } from '../lib/subscriptions/addon-handlers/create-bundle-order';
import { handleVerifyBundlePayment } from '../lib/subscriptions/addon-handlers/verify-bundle-payment';

const env = { SUPABASE_URL: 'https://example.test', SUPABASE_SERVICE_ROLE_KEY: 'test', SSO_SERVICE: {} };
const post = (path: string, body: Record<string, unknown>) => new Request(`https://example.test${path}`, {
  method: 'POST',
  body: JSON.stringify(body),
});

// pricing_matrix school: monthly 1000/seat, yearly 10000/seat (rupees).
// 10 seats monthly: 1000*10*1.18 = 11800 -> 1,180,000 paise.
// 10 seats annual:  10000*10*1.18 = 118000 -> 11,800,000 paise.
const MONTHLY_10_PAISE = 1_180_000;

function orgNotes(overrides: Record<string, string> = {}) {
  return {
    type: 'org', user_id: 'admin-1', org_id: 'org-1', plan_id: 'plan-1',
    plan_name: 'Starter', plan_code: 'school_starter', billing_cycle: 'monthly', seat_count: '10',
    ...overrides,
  };
}

function bundleNotes(overrides: Record<string, string> = {}) {
  return { type: 'bundle', user_id: 'admin-1', bundle_id: 'bundle-1', billing_period: 'annual', ...overrides };
}

beforeEach(() => {
  vi.clearAllMocks();
  f.tables = {
    plans_cache: {
      id: 'plan-1', plan_code: 'school_starter', name: 'Starter', business_type: 'b2b',
      applicable_entities: ['school'], is_active: true, base_features: [], entity_config: {},
      pricing_matrix: { school: { monthly: 1000, yearly: 10000, currency: 'INR' } },
    },
    organizations: { id: 'org-1', organization_type: 'school', admin_id: 'admin-1' },
    organization_members: { role: 'admin' },
    learners: { name: 'Admin One' },
    bundles: { id: 'bundle-1', name: 'Bundle', monthly_price: 1000, annual_price: 10000, is_active: true },
    bundle_features: [{ feature_key: 'career_ai' }],
  };
  f.createOrder.mockResolvedValue({ id: 'order-1', key_id: 'rzp_test_key', amount: 0, currency: 'INR', notes: {} });
  f.verifySignature.mockResolvedValue({ verified: true });
  f.getPayment.mockResolvedValue({
    status: 'captured', order_id: 'order-1', amount: MONTHLY_10_PAISE, currency: 'INR', amount_refunded: 0, method: 'card',
  });
  f.getOrder.mockResolvedValue({ id: 'order-1', amount: MONTHLY_10_PAISE, currency: 'INR', notes: orgNotes() });
  f.getByPayment.mockResolvedValue(null);
  f.createSubscription.mockResolvedValue({
    id: 'sub-1', status: 'active', plan_type: 'Starter', organization_id: 'org-1', seat_count: 10,
    subscription_start_date: '2026-01-01', subscription_end_date: '2027-01-01',
  });
  f.recordTransaction.mockResolvedValue({});
  f.syncSubscription.mockResolvedValue({ subscription: null, plan: null });
  f.recordBundlePurchase.mockResolvedValue({});
});

describe('bundle order + verification binding', () => {
  it('creates an annual bundle order at the DB price in INR', async () => {
    const response = await handleCreateBundleOrder({
      request: post('/api/payments/create-bundle-order', { bundle_id: 'bundle-1', billing_period: 'annual' }),
      env: env as never,
    } as never);
    expect(response.status).toBe(200);
    expect(f.createOrder).toHaveBeenCalledWith(expect.objectContaining({
      amount: 1_000_000,
      currency: 'INR',
      notes: expect.objectContaining({ billing_period: 'annual', bundle_id: 'bundle-1', type: 'bundle' }),
    }));
  });

  it('rejects unsupported billing periods at creation', async () => {
    const response = await handleCreateBundleOrder({
      request: post('/api/payments/create-bundle-order', { bundle_id: 'bundle-1', billing_period: 'weekly' }),
      env: env as never,
    } as never);
    expect(response.status).toBe(400);
    expect(f.createOrder).not.toHaveBeenCalled();
  });

  const bundleVerifyBody = {
    razorpay_order_id: 'order-1', razorpay_payment_id: 'pay-1', razorpay_signature: 'sig',
    bundle_id: 'bundle-1', billing_period: 'annual',
  };
  function setupBundlePayment(amountPaise: number, notes: Record<string, string>) {
    f.getPayment.mockResolvedValue({ status: 'captured', order_id: 'order-1', amount: amountPaise, currency: 'INR', amount_refunded: 0, method: 'card' });
    f.getOrder.mockResolvedValue({ id: 'order-1', amount: amountPaise, currency: 'INR', notes });
  }

  it('records an annual bundle purchase only at the annual price', async () => {
    setupBundlePayment(1_000_000, bundleNotes());
    const response = await handleVerifyBundlePayment({ request: post('/api/payments/verify-bundle-payment', bundleVerifyBody), env: env as never } as never);
    expect(response.status).toBe(200);
    expect(f.recordBundlePurchase).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      bundle_id: 'bundle-1', billing_period: 'annual', price_at_purchase: 10000,
    }));
  });

  it('rejects monthly payment claimed as annual (period tampering)', async () => {
    setupBundlePayment(100_000, bundleNotes({ billing_period: 'monthly' }));
    const response = await handleVerifyBundlePayment({ request: post('/api/payments/verify-bundle-payment', bundleVerifyBody), env: env as never } as never);
    expect(response.status).toBe(400);
    expect(f.recordBundlePurchase).not.toHaveBeenCalled();
  });

  it('rejects a captured amount below the bundle catalog price', async () => {
    setupBundlePayment(100, bundleNotes());
    const response = await handleVerifyBundlePayment({ request: post('/api/payments/verify-bundle-payment', bundleVerifyBody), env: env as never } as never);
    expect(response.status).toBe(400);
    expect(f.recordBundlePurchase).not.toHaveBeenCalled();
  });
});
