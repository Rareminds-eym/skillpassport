// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
const io = vi.hoisted(() => ({ access: vi.fn() }));
vi.mock('../shared/lib/subscription-access', () => ({ requireSubscriptionAccess: io.access }));
vi.mock('../lib/subscriptions/catalog-inventory', () => ({
  readApplicationFeatureInventory: async () => ([{ id: 'synthetic-feature', feature_key: 'synthetic_choice',
    display_name: 'Synthetic choice', feature_type: 'enum', category: 'synthetic', value_options: ['option_b', 'option_a'] }]),
  applicationFeatureDefinition: (row: Record<string, unknown>) => ({ key: row.feature_key, type: row.feature_type,
    name: row.display_name, category: row.category, options: row.value_options }),
}));
vi.mock('../lib/supabase', () => ({ getServiceClient: () => ({ from: () => ({
  select: () => ({ eq: () => ({ order: () => ({ limit: async () => ({ data: [], error: null }) }) }) }),
}) }) }));
import { getGen2TenantEntitlements } from '../shared/lib/entitlement-service';

const user = { id: '10000000-0000-4000-8000-000000000001' };
const request = new Request('https://app.test/api/entitlement-manifest');
const env = {} as never;

describe('Gen2 manifest free baseline', () => {
  it('denies enum features for an unsubscribed tenant while preserving the domain', async () => {
    io.access.mockResolvedValue(new Response('{}', { status: 403 }));
    const manifest = await getGen2TenantEntitlements(env, request, user, 'individual');
    expect(manifest.is_subscribed).toBe(false);
    expect(manifest.features.synthetic_choice).toMatchObject({ enabled: false, feature_type: 'enum', value: null,
      options: ['option_b', 'option_a'] });
  });

  it('fails closed with an error when the owner read is unavailable', async () => {
    io.access.mockResolvedValue(new Response('{}', { status: 503 }));
    await expect(getGen2TenantEntitlements(env, request, user, 'individual')).rejects.toThrow('Entitlement owner unavailable');
  });
});
