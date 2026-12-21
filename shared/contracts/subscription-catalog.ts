import { z } from 'zod';

export const catalogViewHeader = 'X-Subscription-Catalog-View';
export const creditTermsView = 'credit-terms';
export const featureTermsView = 'credit-terms-v2';

export const learningPresentationFields = {
  courseLtePreview: z.enum(['preview_only', 'sample_listing']).optional(),
  assessmentQuotaPeriod: z.enum(['billing_period', 'subscription']).optional(),
  addOnFeatureKeys: z.array(z.enum(['institution_recruiter_access', 'lms_api_integration', 'course_lte_assignments']))
    .min(1).max(3).refine(keys => new Set(keys).size === keys.length).optional(),
  featureDisclosures: z.array(z.object({
    featureKey: z.string().min(1), description: z.string().trim().min(1).max(200),
  }).strict()).min(1).refine(items => new Set(items.map(item => item.featureKey)).size === items.length).optional(),
};

export function learningPresentationMatchesFeatures(plan: {
  presentation: { courseLtePreview?: string; assessmentQuotaPeriod?: string; addOnFeatureKeys?: readonly string[];
    featureDisclosures?: readonly { featureKey: string }[] };
  features: ReadonlyArray<{ key: string; type: string; enabled: boolean; limit?: { kind: string; value?: number } }>;
}) {
  if (plan.presentation.featureDisclosures?.some(({ featureKey }) =>
    !plan.features.some(feature => feature.key === featureKey && feature.enabled))) return false;
  if (plan.presentation.courseLtePreview && !plan.features.some(feature => feature.key === 'course_lte_assignments'
    && feature.type === 'numeric_limit' && !feature.enabled && feature.limit?.kind === 'finite' && feature.limit.value === 0)) return false;
  if (plan.presentation.addOnFeatureKeys?.some(key => !plan.features.some(feature => feature.key === key
    && (key === 'course_lte_assignments'
      ? feature.type === 'numeric_limit' && feature.enabled && feature.limit?.kind === 'finite' && (feature.limit.value ?? 0) > 0
      : feature.type === 'enum' && !feature.enabled)))) return false;
  return !plan.presentation.assessmentQuotaPeriod || plan.features.some(feature => feature.key === 'assessment_attempts'
    && feature.type === 'numeric_limit' && feature.enabled && feature.limit?.kind === 'finite' && (feature.limit.value ?? 0) > 0);
}

export const salesStartingPriceSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  minorUnit: z.number().int().min(0).max(20),
  amountMinor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  intervalUnit: z.enum(['month', 'year']),
}).strict();

export function salesStartingPriceMatchesOffer(plan: {
  purchaseMode: string; prices: readonly unknown[];
  presentation: { priceLabel: string; salesStartingPrice?: z.infer<typeof salesStartingPriceSchema> };
}) {
  return plan.presentation.salesStartingPrice === undefined
    || (plan.purchaseMode === 'contact_sales' && plan.prices.length === 0 && plan.presentation.priceLabel === 'starting_at');
}

export const catalogCreditTermSchema = z.object({
  featureKey: z.string().min(1).refine(key => key === key.trim()),
  recipient: z.enum(['subscriber', 'organization', 'managed_learner']),
  quantity: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('finite'), value: z.number().int().nonnegative().max(2147483647) }).strict(),
    z.object({ kind: z.literal('contract_required') }).strict(),
  ]),
  cadence: z.enum(['activation', 'subscription_period', 'monthly', 'yearly']),
  rollover: z.enum(['none', 'approved']),
}).strict();

export function creditTermsMatchFeatures(plan: {
  features: ReadonlyArray<{ key: string; type: string; enabled: boolean; limit?: { kind: string } }>;
  creditTerms: ReadonlyArray<z.infer<typeof catalogCreditTermSchema>>;
}) {
  const features = new Set(plan.features.filter(feature =>
    feature.type === 'metered' && feature.enabled && feature.limit?.kind === 'allocation_policy'
  ).map(feature => feature.key));
  const disclosed = new Set(plan.creditTerms.map(term => term.featureKey));
  return features.size === disclosed.size && [...disclosed].every(key => features.has(key));
}
