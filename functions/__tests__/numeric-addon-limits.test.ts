// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
const io = vi.hoisted(() => ({ plan: vi.fn() }));
vi.mock('../shared/lib/subscription-access', () => ({ getServiceNumericLimit: io.plan }));
import { getNumericLimit } from '../shared/lib/entitlement-service';
function query(data: unknown) {
  const chain: Record<string, unknown> = {};
  for (const key of ['select', 'eq', 'or', 'order', 'limit'])
    chain[key] = () => chain;
  chain.maybeSingle = async () => ({ data, error: null });
  return chain;
}
function client(override: number | null | undefined = undefined) {
  return {
    from: (table: string) =>
      query(
        table === 'features' ? { id: 'feature-1' }
          : table === 'tenant_entitlement_overrides'
            ? override === undefined ? null : { value_numeric: override, is_enabled: true }
            : null,
      ),
    rpc: vi.fn(async () => ({ data: [{ feature_key: 'seat_feature', quantity: 2 }], error: null })),
  };
}
const env = {} as never;
const user = '10000000-0000-4000-8000-000000000001';
beforeEach(() => { vi.clearAllMocks(); io.plan.mockResolvedValue({ limit: 3, enabled: true }); });
describe('purchased numeric limits (hybrid Gen2 plan + SP composition)', () => {
  it('adds only the current purchased quantities to the plan base', async () => {
    expect(await getNumericLimit(env, client() as never, 'tenant-1', user, 'seat_feature')).toEqual({ enabled: true, limit: 5 });
  });
  it('retains custom base overrides while adding active purchased capacity', async () => {
    expect(await getNumericLimit(env, client(8) as never, 'tenant-1', user, 'seat_feature')).toEqual({ enabled: true, limit: 10 });
  });
  it('preserves an explicitly unlimited base', async () => {
    io.plan.mockResolvedValue({ limit: null, enabled: true });
    expect(await getNumericLimit(env, client() as never, 'tenant-1', user, 'seat_feature')).toEqual({ enabled: true, limit: null });
  });
  it('returns null when no source grants the feature', async () => {
    io.plan.mockResolvedValue(null);
    expect(await getNumericLimit(env, client() as never, 'tenant-1', user, 'seat_feature')).toBeNull();
  });
});
