import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { catalogCreditTermSchema, catalogViewHeader, creditTermsMatchFeatures, creditTermsView, featureTermsView, learningPresentationFields, learningPresentationMatchesFeatures, salesStartingPriceMatchesOffer, salesStartingPriceSchema } from '../../../shared/contracts/subscription-catalog';
import { checkPromoEligibility, computePromoPriceAdjustmentMinor, getAcceptedOfferSnapshot, getStoredReferralCodeAndRole, isDidacAllowedPlan, isSupportedPromoRole, readPromoCodeRow, type PromoOfferSnapshot, type PromoRedemptionResult } from '../../api/payments/lib/promoCode';
import { getServiceClient } from '../supabase';
import { applicationFeatureDefinition, catalogInventoryDatabase, readApplicationFeatureInventory } from './catalog-inventory';
import { OWNER_PAGE_SIZE, subscriptionConsumerEndpoint, subscriptionFailure, subscriptionResponseHeaders } from './current-subscription';
import { readApplicationPlanProjections } from './publication';
import { atSubscriptionReadStage, readThroughSubscription, SubscriptionReadDenied } from './read-cache';

const reference = z.string().uuid().transform(value => value.toLowerCase());
const text = z.string().min(1).refine(value => value === value.trim());
const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const subject = z.object({ kind: z.enum(['user', 'organization']), id: reference }).strict();
const operation = z.enum(['upgrade', 'renew', 'downgrade', 'cancel', 'expire', 'payment_failed', 'suspend', 'reactivate']);
const binding = z.object({
  id: reference, planId: reference, productId: reference, subject,
  status: z.enum(['active', 'pending', 'paused', 'cancelled', 'expired', 'grace_period']),
  kind: z.enum(['initialized', 'uninitialized']), revisionId: reference.nullable(), version: integer.min(1).nullable(),
  lifecycleOperations: z.array(operation).max(operation.options.length).refine(items => new Set(items).size === items.length),
}).strict().superRefine((value, context) => {
  if (value.kind === 'initialized' ? value.revisionId === null || value.version === null
    : value.revisionId !== null || value.version !== null || value.lifecycleOperations.length > 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Incomplete execution binding' });
  }
});
const discovery = z.object({
  schemaVersion: z.literal(1), actorId: reference, productId: reference,
  items: z.array(binding).max(50), nextCursor: reference.nullable()
}).strict();
const audiences = z.array(text).min(1).max(200).refine(items => new Set(items).size === items.length);
const limit = z.discriminatedUnion('kind', [z.object({ kind: z.literal('finite'), value: integer }).strict(),
z.object({ kind: z.literal('unlimited') }).strict(), z.object({ kind: z.literal('contract_required') }).strict()]);
const feature = z.discriminatedUnion('type', [
  z.object({ key: text, type: z.literal('boolean'), enabled: z.boolean() }).strict(),
  z.object({ key: text, type: z.literal('numeric_limit'), enabled: z.boolean(), limit }).strict(),
  z.object({
    key: text, type: z.literal('metered'), enabled: z.boolean(), limit: z.union([
      limit, z.object({ kind: z.literal('allocation_policy') }).strict(),
    ])
  }).strict(),
  z.object({ key: text, type: z.literal('enum'), enabled: z.boolean(), value: text.nullable() }).strict(),
]);
const publishedSubscriptionPlanShape = {
  plan: z.object({ id: reference, code: z.string().regex(/^pln_[0-9a-f]{32}$/), productId: reference }).strict(),
  revisionId: reference, revisionNumber: integer.min(1), name: text, audiences,
  purchaseMode: z.enum(['free', 'self_service', 'contact_sales']),
  prices: z.array(z.object({
    id: reference, currency: z.string().regex(/^[A-Z]{3}$/), minorUnit: integer,
    amountMinor: integer, intervalUnit: z.enum(['month', 'year']), intervalCount: integer.min(1),
    quantityBasis: z.enum(['subscription', 'seat']), audiences
  }).strict()).max(1000),
  features: z.array(feature).max(1000).refine(items => new Set(items.map(item => item.key)).size === items.length),
};
function freeOfferHasNoPrice(value: { purchaseMode: string; prices: unknown[] }, context: z.RefinementCtx) {
  if (value.purchaseMode === 'free' && value.prices.length !== 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['prices'], message: 'Free offer cannot contain checkout prices' });
  }
}
export const publishedSubscriptionPlanSchema = z.object(publishedSubscriptionPlanShape).strict().superRefine(freeOfferHasNoPrice);
/** Display terms from the owner's immutable published configuration; never inferred from names or prices. */
export const publishedPresentationSchema = z.object({
  priceLabel: z.enum(['exact', 'starting_at']), taxInclusive: z.boolean(),
  salesStartingPrice: salesStartingPriceSchema.optional(),
  ...learningPresentationFields,
  badge: z.string().min(1).max(200).refine(value => value === value.trim()).nullable(),
  // Owner card copy for offers such as Hybrid; null when the published configuration has none.
  copy: z.object({ tagline: text, positioning: text, description: text, priceText: text, termsNote: text,
    highlights: z.array(text).min(1).max(12) }).strict().nullable()
}).strict();
export const catalogTaxSchema = z.object({
  kind: z.literal('gst'), rateBasisPoints: integer.min(1).max(10000),
  priceDisplay: z.enum(['exclusive', 'inclusive'])
}).strict();
const listedPlan = z.object({ ...publishedSubscriptionPlanShape, presentation: publishedPresentationSchema }).strict();
const listedPlanSchema = listedPlan.superRefine(freeOfferHasNoPrice)
  .refine(salesStartingPriceMatchesOffer, { path: ['presentation', 'salesStartingPrice'] })
  .refine(learningPresentationMatchesFeatures, { path: ['presentation'] });
const listedPlanWithCreditTerms = listedPlan.extend({ creditTerms: z.array(catalogCreditTermSchema).max(1000) })
  .superRefine(freeOfferHasNoPrice).refine(salesStartingPriceMatchesOffer, { path: ['presentation', 'salesStartingPrice'] })
  .refine(learningPresentationMatchesFeatures, { path: ['presentation'] })
  .refine(creditTermsMatchFeatures, { path: ['creditTerms'] });
function taxDisplayMatches(value: { tax: { priceDisplay: string }; plans: { presentation: { taxInclusive: boolean } }[] }, context: z.RefinementCtx) {
  if (value.plans.some(plan => plan.presentation.taxInclusive !== (value.tax.priceDisplay === 'inclusive'))) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['plans'], message: 'Plan tax display differs from the tax policy' });
  }
}
/** Super-administrator view: every published, available offer, across audiences. */
export const administrationCatalogSchema = z.object({ schemaVersion: z.literal(1), actorId: reference, productId: reference,
  tax: catalogTaxSchema, plans: z.array(listedPlanSchema).max(50), nextCursor: reference.nullable() }).strict().superRefine(taxDisplayMatches);
// `audience` is the single owner audience this actor may browse (null: none); every listed plan must serve it.
const catalogPage = z.object({
  schemaVersion: z.literal(1), actorId: reference, productId: reference, audience: text.nullable(),
  subjectKind: z.enum(['user', 'organization']).nullable(), tax: catalogTaxSchema,
  plans: z.array(listedPlanSchema).max(50),
  nextCursor: reference.nullable()
}).strict();
function validateCatalogScope(value: z.infer<typeof catalogPage>, context: z.RefinementCtx) {
  if ((value.audience === null) !== (value.subjectKind === null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['subjectKind'], message: 'Buyer subject must accompany the audience' });
  }
  if (value.plans.some(plan => value.audience === null || !plan.audiences.includes(value.audience))) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['plans'], message: 'Listed plan is outside the actor audience' });
  }
  taxDisplayMatches(value, context);
}
const catalog = catalogPage.superRefine(validateCatalogScope);
const catalogWithCreditTerms = catalogPage.extend({ plans: z.array(listedPlanWithCreditTerms).max(50) })
  .superRefine(validateCatalogScope);
export function readCursor(request: Request) {
  const parameters = [...new URL(request.url).searchParams];
  if (parameters.length === 0) return { valid: true as const, cursor: null };
  if (parameters.length !== 1 || parameters[0][0] !== 'cursor') return { valid: false as const };
  const cursor = reference.safeParse(parameters[0][1]);
  return cursor.success ? { valid: true as const, cursor: cursor.data } : { valid: false as const };
}
export function pageScope(actorId: string, productId: string, page: { actorId: string; productId: string; nextCursor: string | null }, after: string | null,
  ids: readonly string[]) {
  const nextCursor = page.nextCursor;
  if (page.actorId !== actorId || page.productId !== productId || new Set(ids).size !== ids.length
    || ids.some((id, index) => (after !== null && id <= after) || (index > 0 && id <= ids[index - 1]))
    || (nextCursor !== null && ((after !== null && nextCursor <= after) || ids.some(id => id > nextCursor)))
    // A null cursor ends the list only on a short page. The owner always sends a cursor
    // after a full page, so a full page without one means the list was cut short.
    || (nextCursor === null && ids.length >= OWNER_PAGE_SIZE)) throw new Error('Subscription page owner scope differs');
}

export const subscriptionDiscoveryEndpoint = subscriptionConsumerEndpoint('GET', async context => {
  const input = readCursor(context.request);
  if (!input.valid) return subscriptionFailure(400);
  const page = await readThroughSubscription(catalogInventoryDatabase(context.env), context, 'discovery', { cursor: input.cursor }, async () => {
    const raw = await context.env.SSO_SERVICE!.listSubscriptionExecutions(context.token, context.productId, input.cursor);
    if (z.object({ kind: z.literal('forbidden') }).strict().safeParse(raw).success) throw new SubscriptionReadDenied();
    return raw;
  }, raw => {
    const page = discovery.parse(raw);
    pageScope(context.actorId, context.productId, page, input.cursor, page.items.map(item => item.id));
    if (page.items.some(item => item.productId !== context.productId
      || (item.subject.kind === 'user' ? item.subject.id !== context.actorId : item.subject.id !== context.organizationId))) {
      throw new Error('Discovery subject differs');
    }
    return page;
  });
  return Response.json(page, { headers: subscriptionResponseHeaders });
}, 'discovery');

/**
 * Best-effort: SkillPassport remains the sole authority on promo validity, role eligibility and
 * quota. This just names the one plan DIDAC makes this role eligible for and the plain, bounded
 * additive adjustment to apply to its one price serving this buyer's audience â€” SSO independently
 * derives the real published price itself and enforces its own fixed safety cap; no secret or
 * signature is involved. Any failure, ambiguity or ineligibility here just means no discount is
 * attempted â€” the caller falls back to the plain, already-fetched catalog page.
 */
interface CatalogPromoAdjustment { planId: string; priceAdjustmentMinor: number }
/** Richer version of CatalogPromoAdjustment carrying everything an Accepted_Offer_Snapshot (PRD R17) needs. */
export interface EligiblePromoOffer extends CatalogPromoAdjustment {
  revisionId: string; revisionNumber: number; priceId: string;
  currency: string; minorUnit: number; intervalUnit: 'month' | 'year'; intervalCount: number;
  baseAmountMinor: number;
}
async function findEligiblePromoOffer(
  env: Parameters<typeof getServiceClient>[0],
  actorId: string, page: z.infer<typeof catalog>,
): Promise<EligiblePromoOffer | null> {
  if (page.audience === null) return null;
  try {
    const supabase = getServiceClient(env);
    const { referralCode, role } = await getStoredReferralCodeAndRole(supabase, actorId);
    if (!referralCode || !role) return null;
    return eligiblePromoOfferFrom(page, role, await checkPromoEligibility(supabase, role, referralCode));
  } catch {
    return null;
  }
}

/** The plan and price a promo eligibility result selects on this page (no IO). */
function eligiblePromoOfferFrom(page: z.infer<typeof catalog>, role: string, eligibility: PromoRedemptionResult | null): EligiblePromoOffer | null {
  if (page.audience === null) return null;
  try {
    if (!eligibility) return null;
    const eligiblePlan = page.plans.find(plan => isDidacAllowedPlan(role, { plan_code: plan.plan.code, name: plan.name }, eligibility.targetPlanCode));
    if (!eligiblePlan) return null;
    const matchedPrices = eligiblePlan.prices.filter(price => price.audiences.includes(page.audience as string));
    if (matchedPrices.length !== 1) return null;
    const price = matchedPrices[0];
    // Two mutually exclusive pricing modes (promo_codes_pricing_mode_exclusive_check, DB-enforced):
    // a fixed promotional price (this code locks the plan to an exact amount, e.g. "â‚¹399",
    // regardless of its live base price), or the original plain additive top-up on top of
    // whatever the plan's live price currently is. A zero/no-op adjustment means "apply nothing".
    const priceAdjustmentMinor = computePromoPriceAdjustmentMinor({
      fixedPriceMinor: eligibility.fixedPriceMinor,
      priceAdjustment: eligibility.priceAdjustment,
      baseAmountMinor: price.amountMinor,
      minorUnit: price.minorUnit,
    });
    if (priceAdjustmentMinor === null) return null;
    return {
      planId: eligiblePlan.plan.id, priceAdjustmentMinor,
      revisionId: eligiblePlan.revisionId, revisionNumber: eligiblePlan.revisionNumber, priceId: price.id,
      currency: price.currency, minorUnit: price.minorUnit, intervalUnit: price.intervalUnit, intervalCount: price.intervalCount,
      baseAmountMinor: price.amountMinor,
    };
  } catch {
    return null;
  }
}

/**
 * Explicit-acceptance support (PRD R16): re-derives, fresh, the one live offer this actor is
 * currently eligible for â€” always the CURRENT live terms, never anything client-supplied â€” so
 * that accepting an offer always snapshots exactly what is live at the moment of acceptance.
 * Fetches its own plain (unadjusted) first catalog page; never trusts a caller-supplied page.
 */
export async function fetchAcceptableOffer(context: { env: unknown; request: Request; token: string; actorId: string; productId: string }):
  Promise<Omit<PromoOfferSnapshot, 'acceptedAt'> | null> {
  try {
    const env = context.env as Parameters<typeof getServiceClient>[0] & { SSO_SERVICE?: { listPublishedSubscriptionPlans: typeof fetch } };
    const database = catalogInventoryDatabase(context.env as Parameters<typeof catalogInventoryDatabase>[0]);
    const features = (await readApplicationFeatureInventory(database)).map(item => {
      const { key, type, ...rest } = applicationFeatureDefinition(item);
      return { key, type, ...('options' in rest ? { options: rest.options } : {}) };
    });
    if (!(env as any).SSO_SERVICE) return null;
    let cursor: string | null = null;
    let offer: EligiblePromoOffer | null = null;
    const seen = new Set<string>();
    do {
      const raw = await (env as any).SSO_SERVICE.listPublishedSubscriptionPlans(context.token, context.productId, features, cursor);
      if (z.object({ kind: z.literal('forbidden') }).strict().safeParse(raw).success) return null;
      const page = catalog.parse(raw);
      pageScope(context.actorId, context.productId, page, cursor, page.plans.map(item => item.plan.id));
      await verifyPublishedTermsAgainstProjections(database, page.plans, context.productId);
      offer = await findEligiblePromoOffer(env, context.actorId, page);
      if (offer) break;
      if (page.nextCursor && seen.has(page.nextCursor)) return null;
      if (page.nextCursor) seen.add(page.nextCursor);
      cursor = page.nextCursor;
    } while (cursor);
    if (!offer) return null;
    return {
      planId: offer.planId, revisionId: offer.revisionId, revisionNumber: offer.revisionNumber, priceId: offer.priceId,
      currency: offer.currency, minorUnit: offer.minorUnit, intervalUnit: offer.intervalUnit, intervalCount: offer.intervalCount,
      amountMinor: offer.baseAmountMinor + offer.priceAdjustmentMinor,
    };
  } catch {
    return null;
  }
}

/** Locally overrides the accepted plan's matched price with the exact, immutable accepted amount â€” no further SSO round-trip or live recompute. */
function applyAcceptedOfferToPage<T extends z.infer<typeof catalog>>(page: T, offer: PromoOfferSnapshot): T {
  let applied = false;
  const plans = page.plans.map(plan => {
    if (plan.plan.id !== offer.planId || plan.revisionId !== offer.revisionId) return plan;
    const prices = plan.prices.map(price => {
      if (applied || price.id !== offer.priceId) return price;
      applied = true;
      return { ...price, amountMinor: offer.amountMinor };
    });
    return { ...plan, prices };
  });
  return { ...page, plans };
}

export const publishedSubscriptionCatalogEndpoint = subscriptionConsumerEndpoint('GET', async context => {
  const input = readCursor(context.request);
  if (!input.valid) return subscriptionFailure(400);
  const view = context.request.headers.get(catalogViewHeader);
  if (view !== null && view !== creditTermsView && view !== featureTermsView) return subscriptionFailure(400);
  const database = catalogInventoryDatabase(context.env);
  const validateScope = <T extends z.infer<typeof catalog>>(page: T) => {
    pageScope(context.actorId, context.productId, page, input.cursor, page.plans.map(item => item.plan.id));
    return page;
  };
  const cacheInput = view === null ? { cursor: input.cursor } : { cursor: input.cursor, view };
  // The promo state depends only on the signed actor, so it is read while the catalog loads.
  // Promo reads fail soft (no promo). Unlike before, the referral code and role are read once,
  // so a transient failure of that read shows full prices instead of retrying it for eligibility.
  const promoState = readCatalogPromoState(context.env as Parameters<typeof getServiceClient>[0], context.actorId);
  const page = await readThroughSubscription(database, context, 'catalog', cacheInput, async () => {
    const inventory = await atSubscriptionReadStage('feature-inventory', () => readApplicationFeatureInventory(database));
    const features = await atSubscriptionReadStage('feature-inventory', () => inventory.map(item => {
      const { key, type, ...rest } = applicationFeatureDefinition(item);
      return { key, type, ...('options' in rest ? { options: rest.options } : {}) };
    }));
    const owner = context.env.SSO_SERVICE!;
    const raw = view === null
      ? await owner.listPublishedSubscriptionPlans(context.token, context.productId, features, input.cursor)
      : await owner.listPublishedSubscriptionPlans(context.token, context.productId, features, input.cursor, undefined, undefined, true);
    if (z.object({ kind: z.literal('forbidden') }).strict().safeParse(raw).success) throw new SubscriptionReadDenied();
    const page = await atSubscriptionReadStage('owner-payload', () => validateScope(catalog.parse(raw)));
    return atSubscriptionReadStage('projection', async () => {
      const projections = await verifyPublishedTermsAgainstProjections(database, page.plans, context.productId, inventory);
      if (view === null) return { ...page, plans: page.plans.map(plan => {
        const { salesStartingPrice: _displayOnly, courseLtePreview: _preview, assessmentQuotaPeriod: _period,
          addOnFeatureKeys: _addOnFeatures, featureDisclosures: _disclosures, ...presentation } = plan.presentation;
        return { ...plan, presentation };
      }) };
      if (page.audience === null) return page;
      const audience = page.audience;
      const plans = page.plans.map(plan => {
        const rules = projections.get(plan.revisionId)!.projection.bundle.includedCredits.rules;
        const { featureDisclosures: _disclosures, ...olderPresentation } = plan.presentation;
        const presentation = view === featureTermsView ? plan.presentation : olderPresentation;
        return { ...plan, presentation, creditTerms: rules.filter(rule => rule.audiences.includes(audience)).map(rule => ({
          featureKey: rule.featureKey, recipient: rule.recipient, quantity: rule.quantity,
          cadence: rule.cadence.kind, rollover: rule.rollover.kind,
        })) };
      });
      return { ...page, plans };
    });
  }, raw => validateScope((view === null ? catalog : catalogWithCreditTerms).parse(raw)));
  // R16/R17: once an offer has been explicitly accepted, the catalog must show the exact,
  // immutable accepted price forever â€” never recompute a fresh live adjustment for it again.
  const promo = await promoState;
  if (!promo) return Response.json({ ...page, eligiblePlanId: null, offerAccepted: false }, { headers: subscriptionResponseHeaders });
  const { accepted } = promo;
  if (accepted) {
    const acceptedPlan = page.plans.find(plan => plan.plan.id === accepted.offer.planId);
    if (acceptedPlan && (acceptedPlan.revisionId !== accepted.offer.revisionId || !acceptedPlan.prices.some(price => price.id === accepted.offer.priceId))) {
      return Response.json({ error: 'Your accepted offer revision is no longer available. Contact support before paying.' }, { status: 409, headers: subscriptionResponseHeaders });
    }
    return Response.json({ ...applyAcceptedOfferToPage(page, accepted.offer), eligiblePlanId: accepted.offer.planId, offerAccepted: true },
      { headers: subscriptionResponseHeaders });
  }

  // Server-to-server only: SkillPassport decides the promo discount itself, from its own stored
  // referralCode/role/quota state â€” the browser never sees or supplies this value.
  const adjustment = promo.role && page.audience !== null ? eligiblePromoOfferFrom(page, promo.role, await promo.eligibility) : null;
  if (!adjustment) return Response.json({ ...page, eligiblePlanId: null, offerAccepted: false }, { headers: subscriptionResponseHeaders });

  const adjustedPage = applyAcceptedOfferToPage(page, {
    ...adjustment, amountMinor: adjustment.baseAmountMinor + adjustment.priceAdjustmentMinor, acceptedAt: '',
  });
  return Response.json({ ...adjustedPage, eligiblePlanId: adjustment.planId, offerAccepted: false }, { headers: subscriptionResponseHeaders });
}, 'catalog');

/**
 * The actor's promo state for the catalog: referral code and role, the accepted offer, and a
 * read-only eligibility preview. One promo_codes read serves both checks. Null when the service
 * client is unavailable (no promo, as before). Never rejects.
 */
async function readCatalogPromoState(env: Parameters<typeof getServiceClient>[0], actorId: string) {
  let supabase: ReturnType<typeof getServiceClient>;
  try { supabase = getServiceClient(env); } catch { return null; }
  try {
    const none = { role: null, accepted: null, eligibility: Promise.resolve(null) };
    const { referralCode, role } = await getStoredReferralCodeAndRole(supabase, actorId).catch(() => ({ referralCode: '', role: null }));
    // Both promo checks return null for an unsupported role without reading anything.
    if (!referralCode || !role || !isSupportedPromoRole(role)) return none;
    const promoRow = readPromoCodeRow(supabase, referralCode);
    const accepted = await getAcceptedOfferSnapshot(supabase, actorId, role, referralCode, promoRow);
    // The eligibility preview (read-only quota counts) is read only when no offer is accepted, as
    // before, and starts now so it also overlaps the catalog load. It is unused if the page has no audience.
    const eligibility = accepted ? Promise.resolve(null)
      : checkPromoEligibility(supabase, role, referralCode, promoRow).catch(() => null);
    return { role, accepted, eligibility };
  } catch {
    return { role: null, accepted: null, eligibility: Promise.resolve(null) };
  }
}

/** Every surface shows terms the application independently stored for the same revision (single catalog source). */
export async function verifyPublishedTermsAgainstProjections(database: SupabaseClient, plans: readonly z.infer<typeof listedPlanSchema>[], productId: string,
  inventory?: Awaited<ReturnType<typeof readApplicationFeatureInventory>>) {
  if (plans.some(terms => terms.plan.productId !== productId)) throw new Error('Published product differs');
  const projections = plans.length ? await readApplicationPlanProjections(database,
    plans.map(terms => ({ planId: terms.plan.id, revisionId: terms.revisionId })), productId, inventory)
    : new Map<string, never>();
  for (const terms of plans) {
    const stored = projections.get(terms.revisionId)!;
    const { id, schemaVersion: _, ...draft } = stored.projection.bundle.draft;
    const projected = publishedSubscriptionPlanSchema.parse({ ...draft, revisionId: id });
    // Both objects use the same strict schema/key order; compare all declared commercial terms.
    // Presentation is owner display configuration and is not part of the application projection.
    const { presentation: _presentation, ...commercial } = terms;
    if (JSON.stringify(projected) !== JSON.stringify(publishedSubscriptionPlanSchema.parse(commercial))) throw new Error('Published application projection differs');
  }
  return projections;
}
