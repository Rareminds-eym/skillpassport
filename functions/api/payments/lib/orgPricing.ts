/**
 * Server-side organization order pricing.
 *
 * Organization checkout must never trust a client-supplied amount: the
 * expected Razorpay amount (paise) is derived here from the authoritative
 * catalog row (`plans_cache.pricing_matrix`) the same way the legacy
 * frontend computed it — per-seat price × seats × volume-discount tier ×
 * 18% GST (see `calculateBulkPricing`/`calculateVolumeDiscount` in
 * `src/entities/organization/api/organizationSubscriptionService.ts`).
 * Keeping the tiers/GST here makes this file the single server source of
 * truth; if the commercial formula changes, change it here and in the
 * frontend display code together.
 */

export type OrgBillingCycle = 'monthly' | 'annual';

/** Normalize client billing-cycle spellings to the two supported cycles. */
export function normalizeOrgBillingCycle(value: unknown): OrgBillingCycle | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'monthly') return 'monthly';
  if (normalized === 'annual' || normalized === 'yearly') return 'annual';
  return null;
}

/** Volume-discount tiers by seat count (percent). Mirrors the frontend rule. */
export function orgVolumeDiscountPercentage(seatCount: number): number {
  if (seatCount >= 500) return 30;
  if (seatCount >= 100) return 20;
  if (seatCount >= 50) return 10;
  return 0;
}

const GST_MULTIPLIER = 1.18;

function finiteAmount(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

type PricingMatrix = Record<string, unknown>;

function periodPriceRupees(
  pricingMatrix: PricingMatrix,
  organizationType: string | undefined,
  cycle: OrgBillingCycle,
): number | null {
  const key = cycle === 'annual' ? 'yearly' : 'monthly';
  const entityPricing = (organizationType ? pricingMatrix[organizationType] : undefined) ?? pricingMatrix.all;
  if (entityPricing && typeof entityPricing === 'object') {
    const entry = entityPricing as Record<string, unknown>;
    return finiteAmount(entry[key] ?? (cycle === 'annual' ? entry.annual : undefined));
  }
  // Some org catalog rows carry per-seat prices at the top level
  // (`{ monthly: …, annual: … }`) instead of per-entity entries.
  return finiteAmount(pricingMatrix[key] ?? (cycle === 'annual' ? pricingMatrix.annual : undefined));
}

/**
 * Expected Razorpay amount in paise for an organization order, or null when
 * the catalog row carries no usable positive price for the cycle (callers
 * must reject the order rather than guess a price).
 */
export function expectedOrgOrderAmountPaise(
  plan: { pricing_matrix?: unknown },
  organizationType: string | undefined,
  cycle: OrgBillingCycle,
  seatCount: number,
): number | null {
  if (!Number.isSafeInteger(seatCount) || seatCount <= 0) return null;
  const pricingMatrix = plan.pricing_matrix;
  if (!pricingMatrix || typeof pricingMatrix !== 'object') return null;
  const perSeatRupees = periodPriceRupees(pricingMatrix as PricingMatrix, organizationType, cycle);
  if (perSeatRupees === null || perSeatRupees <= 0) return null;
  const subtotalRupees = perSeatRupees * seatCount;
  const afterDiscountRupees = subtotalRupees * (1 - orgVolumeDiscountPercentage(seatCount) / 100);
  const paise = Math.round(afterDiscountRupees * GST_MULTIPLIER * 100);
  return paise > 0 ? paise : null;
}
