import { beforeEach, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

const fixture = vi.hoisted(() => ({
  discover: vi.fn(), current: vi.fn(), catalog: vi.fn(), sync: vi.fn(), log: vi.fn(),
  entitlements: [], fetch: vi.fn(),
}));
// The former self-import eagerly evaluated subscription UI, including educator
// modules. A regression must fail instead of silently loading those modules.
vi.mock('@/features/subscription', () => { throw new Error('Feature UI barrel must not load from its own model hook'); });
vi.mock('../../api/subscriptionExecutionService', () => ({ subscriptionExecutionService: { discover: fixture.discover, current: fixture.current } }));
vi.mock('../../api/addOnCatalogService', () => ({ default: { getAddOnByFeatureKey: fixture.catalog } }));
vi.mock('../subscriptionStore', () => ({ useUserEntitlements: () => ({
  activeEntitlements: fixture.entitlements, hasAddOnAccessSync: fixture.sync, fetchUserEntitlements: fixture.fetch,
}) }));
vi.mock('../useSubscriptionQuery', () => ({ useSubscriptionQuery: () => ({ subscriptionData: { plan: 'synthetic-plan' } }) }));
vi.mock('@/shared/model/authStore', () => ({ useUser: () => ({ id: 'synthetic-user' }) }));
vi.mock('@/shared/lib/error-logging', () => ({ createFeatureAccessErrorLog: vi.fn(), logError: fixture.log }));
import { clearFeatureAccessCache, useFeatureGate } from '../useFeatureGate';

beforeEach(() => {
  clearFeatureAccessCache();
  fixture.entitlements = [];
  fixture.fetch.mockReset().mockResolvedValue(undefined);
  fixture.discover.mockReset().mockResolvedValue({ actorId: 'synthetic-user', productId: 'synthetic-product', items: [{ id: 'sub-1', kind: 'initialized' }], nextCursor: null });
  fixture.current.mockReset().mockResolvedValue({ features: [] });
  fixture.catalog.mockReset(); fixture.log.mockClear();
  fixture.sync.mockReset().mockReturnValue(false);
});

it('uses Gen2 current grants for plan access', async () => {
  fixture.current.mockResolvedValue({ features: [{ key: 'synthetic-feature', type: 'boolean', enabled: true }] });
  const { result } = renderHook(() => useFeatureGate('synthetic-feature'));
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  expect(result.current.hasAccess).toBe(true);
  expect(result.current.accessSource).toBe('plan');
  expect(fixture.discover).toHaveBeenCalledTimes(1);
  expect(fixture.catalog).not.toHaveBeenCalled();
});

it('preserves denied access and obtains upgrade metadata from the same catalog owner', async () => {
  const addon = { feature_key: 'synthetic-feature', addon_price_monthly: 12, addon_price_annual: 120 };
  fixture.catalog.mockResolvedValue({ success: true, data: addon });
  const { result } = renderHook(() => useFeatureGate('synthetic-feature'));
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  expect(result.current.hasAccess).toBe(false);
  expect(result.current.requiredAddOn).toBe(addon);
  expect(result.current.canUpgrade).toBe(true);
  expect(fixture.catalog).toHaveBeenCalledExactlyOnceWith('synthetic-feature');
});

it('keeps the existing active add-on path without an extra service request', async () => {
  fixture.entitlements = [{ feature_key: 'synthetic-feature' }];
  fixture.sync.mockReturnValue(true);
  const { result } = renderHook(() => useFeatureGate('synthetic-feature'));
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  expect(result.current.hasAccess).toBe(true);
  expect(result.current.accessSource).toBe('addon');
  expect(fixture.discover).not.toHaveBeenCalled();
  expect(fixture.catalog).not.toHaveBeenCalled();
});

it('retains the error/denial contract when entitlement verification fails', async () => {
  fixture.discover.mockRejectedValue(new Error('Synthetic access lookup failure'));
  const { result } = renderHook(() => useFeatureGate('synthetic-feature'));
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  expect(result.current.hasAccess).toBe(false);
  expect(result.current.error).toBe('Synthetic access lookup failure');
  expect(fixture.catalog).not.toHaveBeenCalled();
  expect(fixture.log).toHaveBeenCalledOnce();
});

it('loads purchased entitlements before offering another purchase', async () => {
  let resolve;
  fixture.fetch.mockImplementation(() => new Promise(done => { resolve = done; }));
  const { result } = renderHook(() => useFeatureGate('synthetic-feature'));
  expect(result.current.isLoading).toBe(true);
  expect(fixture.catalog).not.toHaveBeenCalled();
  fixture.entitlements = [{ feature_key: 'synthetic-feature' }];
  fixture.sync.mockReturnValue(true);
  resolve();
  await waitFor(() => expect(result.current.hasAccess).toBe(true));
  expect(fixture.fetch).toHaveBeenCalledWith('synthetic-user');
  expect(fixture.catalog).not.toHaveBeenCalled();
});

it('does not open a feature using an add-on purchased for another school', async () => {
  fixture.entitlements = [{ feature_key: 'synthetic-feature', grant_tenant_id: 'other-school' }];
  fixture.sync.mockReturnValue(true);
  fixture.catalog.mockResolvedValue({ success: true, data: { feature_key: 'synthetic-feature' } });
  const { result } = renderHook(() => useFeatureGate('synthetic-feature'));
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  expect(result.current.hasAccess).toBe(false);
});

it('recognizes personal purchases whose tenant is the buyer ID', async () => {
  fixture.entitlements = [{ feature_key: 'ai_job_matching', grant_tenant_id: 'synthetic-user' }];
  fixture.sync.mockReturnValue(true);
  const { result } = renderHook(() => useFeatureGate('ai_job_matching'));
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  expect(result.current.hasAccess).toBe(true);
  expect(fixture.catalog).not.toHaveBeenCalled();
});
