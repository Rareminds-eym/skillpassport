import type { SupabaseClient } from '@supabase/supabase-js';
import { apiError } from '../../../lib/response';

/** Read only catalog metadata, never client-supplied purchase flags. */
export function isSalesOnlyPlan(plan: { entity_config?: unknown }): boolean {
  const configs = plan.entity_config;
  if (!configs || typeof configs !== 'object') return false;
  return Object.values(configs).some(config =>
    config && typeof config === 'object' && config.purchase_mode === 'contact_sales',
  );
}

class CatalogPlanError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

/** Resolve one authoritative plan for order creation and every fulfillment path. */
export async function requireSelfServePlan(supabase: SupabaseClient, reference: {
  plan_id?: unknown; plan_code?: unknown; plan_name?: unknown;
}) {
  const wantedId = typeof reference.plan_id === 'string' && reference.plan_id ? reference.plan_id : null;
  const wantedCode = typeof reference.plan_code === 'string' && reference.plan_code ? reference.plan_code : null;
  const wantedName = typeof reference.plan_name === 'string' && reference.plan_name ? reference.plan_name : null;
  if (!wantedId && !wantedCode && !wantedName) throw new CatalogPlanError(400, 'VALIDATION_ERROR', 'A catalog plan is required.');
  const { data: rows, error } = await supabase
    .from('subscription_plan_projections')
    .select('plan_id, projection')
    .eq('product_id', '912d5049-e195-46e9-a319-49e3502bf7e7')
    .order('staged_at', { ascending: false })
    .limit(100);
  if (error) throw new CatalogPlanError(503, 'CATALOG_UNAVAILABLE', 'Unable to verify plan availability.');
  const seen = new Set<string>();
  for (const row of rows ?? []) {
    const draft = (row.projection as { bundle?: { draft?: { plan?: { id?: string; code?: string }; name?: string; purchaseMode?: string } } })?.bundle?.draft;
    const id = draft?.plan?.id ?? row.plan_id;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const matches = (wantedId && id === wantedId) || (wantedCode && draft?.plan?.code === wantedCode) || (wantedName && draft?.name === wantedName);
    if (!matches) continue;
    const plan = {
      id,
      plan_code: draft?.plan?.code ?? null,
      name: draft?.name ?? null,
      purchaseMode: draft?.purchaseMode ?? null,
      business_type: undefined as string | undefined,
      applicable_entities: undefined as string[] | undefined,
      entity_config: {},
      pricing_matrix: null,
      base_features: [],
    };
    if (plan.purchaseMode === 'contact_sales') {
      throw new CatalogPlanError(400, 'CONTACT_SALES_REQUIRED', 'This plan requires an agreed sales proposal before activation.');
    }
    return plan;
  }
  throw new CatalogPlanError(404, 'NOT_FOUND', 'Plan not found or inactive.');
}

export function catalogPlanErrorResponse(error: unknown, request: Request): Response | null {
  return error instanceof CatalogPlanError ? apiError(error.status, error.code, error.message, request) : null;
}
