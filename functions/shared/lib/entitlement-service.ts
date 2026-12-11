/**
 * Entitlement Service — Zero-Hardcoding Subscription & Feature Gating Engine
 * 
 * Philosophy: Database is single source of truth. The application asks:
 * "What can this tenant do?" — NEVER "What plan code is this tenant on?"
 * 
 * Pattern: Entitlement Engine (Stigg / Schematic / Stripe Entitlements)
 * @module functions/shared/lib/entitlement-service
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { EnumConfigurationError, enumGrant, enumOptions } from './feature-values';
import { getServiceNumericLimit as getSsoServiceNumericLimit, requireSubscriptionAccess } from './subscription-access';
import { readSubscriptionCreditUsage, type SubscriptionCreditScope } from '../../lib/subscriptions/credits';
import { readApplicationFeatureInventory, applicationFeatureDefinition } from '../../lib/subscriptions/catalog-inventory';
import type { PagesEnv } from '../../lib/types';

export interface FeatureEntitlement {
  enabled: boolean;
  feature_type: 'boolean' | 'numeric_limit' | 'metered' | 'enum';
  value?: string | null;
  options?: readonly string[];
  category: string;
  display_name: string;
  limit?: number | null;
  current_usage?: number;
  allocated?: number;
  consumed?: number;
  remaining?: number;
}

export interface EntitlementManifest {
  tenant_id: string;
  is_subscribed: boolean;
  subscription_id: string | null;
  subscription_status: string;
  plan_id: string;
  plan_code: string;
  plan_name: string;
  plan_family: 'recruiter' | 'individual' | 'institution';
  hierarchy_order: number;
  is_sales_only: boolean;
  features: Record<string, FeatureEntitlement>;
  synced_at: string;
}


/**
 * Gen2 manifest builder: resolves the tenant's current subscription + plan
 * projection via the live owner read (requireSubscriptionAccess), then composes
 * the legacy response shape. Free/unsubscribed tenants get the family default
 * plan's grants (fail-closed features otherwise). Metered balances come from
 * the Gen2 credit usage RPC; numeric add-on grants keep their SP composition.
 */
export async function getGen2TenantEntitlements(
  env: PagesEnv,
  request: Request,
  user: { id: string; org_id?: string | null },
  preferredFamily?: 'recruiter' | 'individual' | 'institution',
): Promise<EntitlementManifest> {
  const supabase = (await import('../../lib/supabase')).getServiceClient(env);
  const tenantId = user.org_id || user.id;
  const subject = user.org_id
    ? { kind: 'organization' as const, id: user.org_id }
    : { kind: 'user' as const, id: user.id };

  const access = await requireSubscriptionAccess({ env, request, actorId: user.id, subject, mode: 'read' });

  // Unsubscribed / setup-required: free baseline from the family's default plan.
  if (access instanceof Response) {
    if (access.status === 503) throw new Error('Entitlement owner unavailable');
    const family = preferredFamily ?? 'individual';
    return freeBaselineManifest(supabase, tenantId, family);
  }

  const current = access.current;
  const draft = access.bundle.draft;
  const planId: string = current.state.planId;
  const grants = new Map<string, Record<string, unknown>>();
  for (const g of draft.features as Array<Record<string, unknown>>) {
    if (typeof g.key === 'string') grants.set(g.key, g);
  }

  // SP tenant overrides layer over the plan (Gen1 composition preserved).
  const overrides = await supabase
    .from('tenant_entitlement_overrides')
    .select('feature_id, is_enabled, value_numeric, value_text, expires_at')
    .eq('tenant_id', tenantId);
  const now = new Date();
  const featureRows = await readApplicationFeatureInventory(supabase);
  const byId = new Map(featureRows.map(f => [f.id as string, f]));
  const overrideByKey = new Map<string, Record<string, unknown>>();
  for (const row of overrides.data ?? []) {
    if (row.expires_at && new Date(row.expires_at) < now) continue;
    const def = byId.get(row.feature_id as string);
    if (def) overrideByKey.set(def.feature_key as string, row);
  }

  const addonLimits = await numericAddonGrants(supabase, tenantId).catch(() => new Map<string, number>());
  const features: Record<string, FeatureEntitlement> = {};

  for (const raw of featureRows) {
    const def = applicationFeatureDefinition(raw) as { key: string; type: string; name: string; category: string; options?: string[] };
    const grant = grants.get(def.key);
    const override = overrideByKey.get(def.key);
    const item: FeatureEntitlement = {
      enabled: override ? (override.is_enabled ?? true) : grant?.enabled === true,
      feature_type: def.type as FeatureEntitlement['feature_type'],
      category: def.category,
      display_name: def.name,
    };
    if (def.type === 'enum') {
      item.options = enumOptions(def.options ?? []);
      const rawGrant = override
        ? { value: (override.value_text as string | null) ?? null, is_enabled: override.is_enabled }
        : grant ? { value: (grant.value as string | null) ?? null, is_enabled: grant.enabled } : undefined;
      item.value = enumGrant(item.options, rawGrant as never);
      item.enabled = item.value !== null;
    } else if (def.type === 'numeric_limit') {
      let limit: number | null;
      if (override) {
        limit = override.value_numeric != null ? Number(override.value_numeric) : null;
      } else if (!grant || grant.enabled !== true) {
        limit = 0;
      } else {
        const lim = grant.limit as Record<string, unknown> | undefined;
        limit = lim?.kind === 'finite' && typeof lim.value === 'number' ? lim.value : null;
      }
      if (limit !== null) limit += addonLimits.get(def.key) || 0;
      item.limit = limit;
      if (def.key === 'active_job_posts') {
        const { count } = await supabase
          .from('opportunities')
          .select('id', { count: 'exact', head: true })
          .eq('organization_id', tenantId)
          .or('status.eq.open,is_active.eq.true');
        item.current_usage = count || 0;
      } else if (def.key === 'recruiter_seats') {
        const { count } = await supabase
          .from('organization_members')
          .select('id', { count: 'exact', head: true })
          .eq('organization_id', tenantId);
        item.current_usage = count || 1;
      }
    } else if (def.type === 'metered') {
      const pool = current.pools.find(p => p.featureKey === def.key);
      if (pool) {
        const scope: SubscriptionCreditScope = {
          productId: current.state.productId,
          subscriptionId: current.state.id,
          recipient: pool.recipient === 'organization'
            ? { kind: 'organization', id: tenantId }
            : { kind: pool.recipient, id: user.id },
          featureKey: def.key,
          poolKey: pool.key,
        } as SubscriptionCreditScope;
        const usage = await readSubscriptionCreditUsage(supabase, scope).catch(() => ({ allocated: 0, consumed: 0, remaining: 0 }));
        item.allocated = usage.allocated;
        item.consumed = usage.consumed;
        item.remaining = usage.remaining;
      } else {
        item.allocated = 0; item.consumed = 0; item.remaining = 0;
      }
      item.limit = grant && grant.enabled === true ? null : null;
      item.enabled = item.enabled && (item.remaining ?? 0) > 0;
    }
    features[def.key] = item;
  }

  const family = preferredFamily
    ?? (draft.audiences.includes('recruitment') ? 'recruiter' : draft.audiences.includes('individual') ? 'individual' : 'institution');

  return {
    tenant_id: tenantId,
    is_subscribed: true,
    subscription_id: current.state.id,
    subscription_status: current.access === 'suspended' ? 'suspended' : current.state.status,
    plan_id: planId,
    plan_code: draft.plan.code,
    plan_name: draft.name,
    plan_family: family as EntitlementManifest['plan_family'],
    hierarchy_order: 0,
    is_sales_only: draft.purchaseMode === 'contact_sales',
    features,
    synced_at: new Date().toISOString(),
  };
}

async function freeBaselineManifest(
  supabase: SupabaseClient,
  tenantId: string,
  family: 'recruiter' | 'individual' | 'institution',
): Promise<EntitlementManifest> {
  const defaultCode = family === 'recruiter' ? 'recruiter_free' : 'freemium';
  const { data: defaultPlan } = await supabase
    .from('subscription_plan_projections')
    .select('plan_id, projection')
    .eq('product_id', '912d5049-e195-46e9-a319-49e3502bf7e7')
    .order('staged_at', { ascending: false })
    .limit(20);
  let planRow: { id: string; plan_code: string; name: string; plan_family: string; hierarchy_order: number; entity_config: Record<string, unknown> } | null = null;
  for (const row of defaultPlan ?? []) {
    const draft = (row.projection as { bundle?: { draft?: { plan?: { code?: string; id?: string }; name?: string } } })?.bundle?.draft;
    if (draft?.plan?.code === defaultCode) {
      planRow = { id: draft.plan.id ?? row.plan_id, plan_code: defaultCode, name: draft.name ?? defaultCode,
        plan_family: family, hierarchy_order: 0, entity_config: {} };
      break;
    }
  }
  planRow = planRow || {
    id: defaultCode === 'recruiter_free' ? 'b0000000-0000-4000-8000-000000000010' : 'a0000000-0000-4000-8000-000000000001',
    plan_code: defaultCode,
    name: defaultCode === 'recruiter_free' ? 'Recruiter Free' : 'Freemium',
    plan_family: family,
    hierarchy_order: 0,
    entity_config: {},
  };
  const features: Record<string, FeatureEntitlement> = {};
  const featureRows = await readApplicationFeatureInventory(supabase);
  for (const raw of featureRows) {
    const def = applicationFeatureDefinition(raw) as { key: string; type: string; name: string; category: string; options?: string[] };
    const item: FeatureEntitlement = {
      enabled: false,
      feature_type: def.type as FeatureEntitlement['feature_type'],
      category: def.category,
      display_name: def.name,
    };
    if (def.type === 'enum') {
      item.options = enumOptions(def.options ?? []);
      item.value = null;
    } else if (def.type === 'numeric_limit') {
      item.limit = 0;
      if (def.key === 'active_job_posts') item.current_usage = 0;
      else if (def.key === 'recruiter_seats') item.current_usage = 1;
    } else if (def.type === 'metered') {
      item.allocated = 0; item.consumed = 0; item.remaining = 0; item.limit = null;
    }
    features[def.key] = item;
  }
  return {
    tenant_id: tenantId,
    is_subscribed: false,
    subscription_id: null,
    subscription_status: 'none',
    plan_id: planRow.id,
    plan_code: planRow.plan_code,
    plan_name: planRow.name,
    plan_family: family,
    hierarchy_order: planRow.hierarchy_order ?? planRow.display_order ?? 0,
    is_sales_only: planRow.entity_config?.recruitment?.purchase_mode === 'contact_sales',
    features,
    synced_at: new Date().toISOString(),
  };
}

/**
 * Lightweight numeric-limit resolver for hot paths.
 *
 * Hybrid resolution preserving Gen1 composition on top of Gen2 plan terms:
 * SP tenant overrides outrank everything (platform unlimited grants), then the
 * SSO plan limit (via the service-binding RPC resolved from the acting user's
 * memberships), then purchased numeric add-on grants (SP user_entitlements).
 * Returns null when no source grants the feature (callers fail closed).
 */
async function numericAddonGrants(supabase: SupabaseClient, tenantId: string): Promise<Map<string, number>> {
  const { data, error } = await supabase.rpc('get_addon_numeric_grants', { p_tenant_id: tenantId });
  if (error) throw new Error('Unable to resolve purchased numeric entitlements');
  return new Map((data || []).map((row: { feature_key: string; quantity: number | string }) => [row.feature_key, Number(row.quantity)]));
}

export interface NumericLimitResult {
  limit: number | null;
  enabled: boolean;
}

export async function getNumericLimit(
  env: PagesEnv,
  supabase: SupabaseClient,
  tenantId: string,
  userId: string,
  featureKey: string
): Promise<NumericLimitResult | null> {
  if (!/^[A-Za-z0-9_-]+$/.test(String(tenantId))) return null;
  if (!/^[A-Za-z0-9_]+$/.test(String(featureKey))) return null;

  const addons = await numericAddonGrants(supabase, tenantId);
  const withAddons = (limit: number | null) => limit === null ? null : Number(limit) + (addons.get(featureKey) || 0);

  // The entitlement tables key on feature_id (uuid → features.id), not feature_key.
  const { data: featDef } = await supabase
    .from('features')
    .select('id')
    .eq('feature_key', featureKey)
    .maybeSingle();
  if (!featDef?.id) return null;

  // Tenant override outranks the plan (deterministic, newest first)
  const { data: override } = await supabase
    .from('tenant_entitlement_overrides')
    .select('value_numeric, is_enabled')
    .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`)
    .eq('tenant_id', tenantId)
    .eq('feature_id', featDef.id)
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (override && (override.is_enabled ?? true)) {
    return { limit: withAddons(override.value_numeric ?? null), enabled: true };
  }

  const planLimit = await getSsoServiceNumericLimit(env, userId, featureKey);
  if (!planLimit) return null;
  return { limit: withAddons(planLimit.limit), enabled: planLimit.enabled };
}
