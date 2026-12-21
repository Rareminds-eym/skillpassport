import type { KeyboardEvent } from 'react';
import type { Catalog, FeatureGrant } from '../api/subscriptionExecutionService';

const acronyms = (text: string) => text.replace(/\b(ai|lte)\b/gi, word => word.toUpperCase());
export const featureName = (key: string) => acronyms(key.replace(/_/g, ' ').replace(/\b\w/g, character => character.toUpperCase()));
export const enumLabel = (value: string) => acronyms(value.replace(/_/g, ' ').replace(/^\w/, character => character.toUpperCase()));
export function featureValue(feature?: FeatureGrant) {
  if (!feature?.enabled) return 'Not included';
  if (feature.type === 'boolean') return 'Included';
  if (feature.type === 'enum') return feature.value === null ? 'No configured value' : enumLabel(feature.value);
  if (feature.limit.kind === 'finite') {
    const units: Record<string, string> = { assessment_attempts: 'attempt', course_lte_assignments: 'assignment', included_learner_capacity: 'learner', ai_credits: 'credit' };
    const unit = units[feature.key];
    return `${feature.limit.value.toLocaleString()}${unit ? ` ${unit}${feature.limit.value === 1 ? '' : 's'}` : ''}`;
  }
  if (feature.limit.kind === 'unlimited') return 'Unlimited';
  return feature.limit.kind === 'contract_required' ? 'Contract required' : 'Policy-based; amount not specified';
}

const creditRecipient = { subscriber: '', organization: ' per organization', managed_learner: ' per learner' };
const creditCadence = { activation: ' at activation', subscription_period: ' per subscription period', monthly: ' per month', yearly: ' per year' };
const courseLtePreviewLabel = { preview_only: 'Preview only', sample_listing: 'Sample listing only' };
export function catalogFeatureIsDisclosed(feature: FeatureGrant, plan: Catalog['plans'][number]) {
  return feature.enabled || (feature.key === 'course_lte_assignments' && plan.presentation.courseLtePreview !== undefined)
    || hasAddOnTerm(feature.key, plan);
}
function hasAddOnTerm(key: string, plan: Catalog['plans'][number]) {
  return plan.presentation.addOnFeatureKeys?.some(featureKey => featureKey === key) === true;
}
export function catalogFeatureValue(feature: FeatureGrant, plan: Catalog['plans'][number]) {
  const { courseLtePreview, assessmentQuotaPeriod } = plan.presentation;
  const disclosure = plan.presentation.featureDisclosures?.find(item => item.featureKey === feature.key);
  if (disclosure) return disclosure.description;
  if (hasAddOnTerm(feature.key, plan)) {
    return feature.enabled ? `${featureValue(feature)} · additional assignments by add-on` : 'Not included · add-on only';
  }
  if (feature.key === 'course_lte_assignments' && courseLtePreview) {
    return `${courseLtePreviewLabel[courseLtePreview]} · no assignments`;
  }
  if (feature.key === 'assessment_attempts' && assessmentQuotaPeriod) {
    const period = assessmentQuotaPeriod === 'billing_period' ? 'billing period' : 'subscription';
    return `${featureValue(feature)} per learner per ${period}`;
  }
  if (plan.purchaseMode === 'contact_sales' && feature.enabled && feature.type === 'numeric_limit' && feature.limit.kind === 'contract_required') {
    return 'Custom — agreed with Sales';
  }
  if (!feature.enabled || feature.type !== 'metered' || feature.limit.kind !== 'allocation_policy') return featureValue(feature);
  const yearlyBilling = plan.prices.length > 0 && plan.prices.every(price => price.intervalUnit === 'year' && price.intervalCount === 1);
  return plan.creditTerms.filter(term => term.featureKey === feature.key).map(term => {
    const recipient = creditRecipient[term.recipient];
    if (term.quantity.kind === 'contract_required') return `Custom${recipient} — agreed with Sales`;
    const amount = term.quantity.value;
    if (amount === 0) return '0 included';
    const cadence = term.cadence === 'subscription_period' && yearlyBilling ? creditCadence.yearly : creditCadence[term.cadence];
    const rollover = term.rollover === 'none' ? 'no rollover' : 'approved rollover';
    return `${amount.toLocaleString()} ${amount === 1 ? 'credit' : 'credits'}${recipient}${cadence} · ${rollover}`;
  }).join('; ');
}

/** Compare exact amounts only within the same currency, billing period and quantity basis.
 * Offers with multiple price choices retain their own position within the paid group.
 */
export function ascendingPlans(plans: Catalog['plans']) {
  const paid = plans.filter(plan => plan.purchaseMode === 'self_service');
  const groups = new Map<string, Catalog['plans']>();
  const basis = (plan: Catalog['plans'][number]) => {
    if (plan.prices.length !== 1) return plan.revisionId;
    const price = plan.prices[0];
    return JSON.stringify([price.currency, price.intervalUnit, price.intervalCount, price.quantityBasis]);
  };
  for (const plan of paid) {
    const key = basis(plan);
    groups.set(key, [...(groups.get(key) ?? []), plan]);
  }
  for (const group of groups.values()) group.sort((a, b) => {
    if (a.prices.length !== 1 || b.prices.length !== 1) return 0;
    const left = a.prices[0], right = b.prices[0];
    const precision = Math.max(left.minorUnit, right.minorUnit);
    const difference = BigInt(left.amountMinor) * 10n ** BigInt(precision - left.minorUnit)
      - BigInt(right.amountMinor) * 10n ** BigInt(precision - right.minorUnit);
    return difference < 0n ? -1 : difference > 0n ? 1 : 0;
  });
  const positions = new Map<string, number>();
  return [...plans.filter(plan => plan.purchaseMode === 'free'), ...paid.map(plan => {
    const key = basis(plan), index = positions.get(key) ?? 0;
    positions.set(key, index + 1);
    return groups.get(key)![index];
  }), ...plans.filter(plan => plan.purchaseMode === 'contact_sales')];
}


/** Keep validated minor units exact, including currencies with nonstandard precision. */
export function formatPrice(amount: number, precision: number, currency: string) {
  const digits = String(amount).padStart(precision + 1, '0');
  const whole = precision === 0 ? digits : digits.slice(0, -precision);
  const grouped = BigInt(whole).toLocaleString(currency === 'INR' ? 'en-IN' : 'en-US');
  const fraction = precision === 0 ? '' : digits.slice(-precision).replace(/0+$/, '');
  const fractional = fraction ? `.${fraction}` : '';
  return `${currency === 'INR' ? '₹' : `${currency} `}${grouped}${fractional}`;
}

/** Legacy management amounts are major-unit INR amounts, unlike catalog minor units. */
export function formatManagementPrice(amount: unknown) {
  if (amount === null || amount === undefined || amount === '') return 'Not available';
  const value = Number(amount);
  return Number.isFinite(value) && value >= 0 ? formatPrice(Math.round(value * 100), 2, 'INR') : 'Not available';
}

export function managementBillingLabel(cycle: unknown) {
  if (cycle === 'free') return 'No recurring billing';
  if (cycle === 'annual' || cycle === 'yearly') return '/year';
  if (cycle === 'monthly') return '/month';
  return 'Billing period unavailable';
}

export function monthlyPlanCost(amount: unknown, cycle: unknown): number | null {
  if (amount === null || amount === undefined || amount === '') return null;
  const value = Number(amount);
  if (!Number.isFinite(value) || value < 0) return null;
  if (cycle === 'free') return value === 0 ? 0 : null;
  if (cycle === 'monthly') return value;
  if (cycle === 'annual' || cycle === 'yearly') return value / 12;
  return null;
}

export function addOnCostSummary(entitlements: readonly { status: string; price_at_purchase?: unknown; billing_period?: unknown }[]) {
  let monthly = 0;
  for (const entitlement of entitlements) {
    if (!['active', 'grace_period'].includes(entitlement.status)) continue;
    const value = monthlyPlanCost(entitlement.price_at_purchase, entitlement.billing_period);
    if (value === null) return { monthly: null, annual: null };
    monthly += value;
  }
  return { monthly: Math.round(monthly * 100) / 100, annual: Math.round(monthly * 12 * 100) / 100 };
}

export function managementPaymentLabel(status: unknown, cycle: unknown, amount: unknown) {
  if (cycle === 'free' && amount !== null && amount !== undefined && amount !== '' && Number(amount) === 0) return 'No payment required';
  if (status === 'success' || status === 'paid' || status === 'completed') return 'Paid';
  if (status === 'pending') return 'Pending';
  if (status === 'failed') return 'Failed';
  if (status === 'refunded') return 'Refunded';
  return 'Not available';
}

/** Native buttons retain click behavior; arrow keys implement the horizontal tabs pattern. */
export function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
  const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
  if (!keys.includes(event.key)) return;
  const tabs = Array.from(event.currentTarget.closest('[role="tablist"]')!.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const current = tabs.indexOf(event.currentTarget);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
    : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
  event.preventDefault();
  tabs[next].focus();
  tabs[next].click();
}
