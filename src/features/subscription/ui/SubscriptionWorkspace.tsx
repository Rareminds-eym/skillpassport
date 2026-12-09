import { Shield, Sparkles, Calendar, HelpCircle } from 'lucide-react';
import { ROLE_DASHBOARD_MAP } from '@/features/auth/lib/roleBasedRouter';
import { ROUTES } from '@/shared/config/constants';
import { useUser, useUserRole } from '@/shared/model/authStore';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import toast from 'react-hot-toast';
import { z } from 'zod';
import { lifecycleOperation, lifecycleReferenceFields, type Catalog, type Current, type Discovery, type FeatureGrant, type LifecycleRequest } from '../api/subscriptionExecutionService';
import { useAcceptPromoOffer, useCatalogPurchaseContext, useCreditHistory, useCreditUsage, useCurrentSubscription, useHistoricalCreditPools, usePublishedCatalog, useSubscriptionAudit, useSubscriptionCheckout, useSubscriptionDiscovery, useSubscriptionExecution, type LoadState } from '../model/useSubscriptionExecution';
import SubscriptionCatalog, { SubscriptionCatalogFrame, SubscriptionAddOns } from './SubscriptionCatalog';
import { catalogFeatureValue, enumLabel, featureName, featureValue, formatPrice, handleTabKeyDown } from '../lib/subscriptionPresentation';
import styles from './SubscriptionWorkspace.module.css';

function ReadPanel<T>({ state, retry, children }: { state: LoadState<T>; retry: () => void; children: (value: T) => ReactNode }) {
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (state.status === 'error' && shown.current !== state.message) { shown.current = state.message; toast.error(state.message); }
    if (state.status !== 'error') shown.current = null;
  }, [state.status === 'error' ? state.message : null]);
  if (state.status === 'loading') return <p role="status" className={styles.notice}>Loading subscription details…</p>;
  if (state.status === 'error') return <div role="alert" className={styles.notice}><p>Couldn't load this section.</p><button onClick={retry}>Try reading again</button></div>;
  return <>{children(state.data)}</>;
}
function FeatureList({ features, value = featureValue }: { features: FeatureGrant[]; value?: (feature: FeatureGrant) => string }) {
  return <ul className={styles.features}>{features.map(feature => <li key={feature.key}>
    <span>{featureName(feature.key)}</span><strong>{value(feature)}</strong>
  </li>)}</ul>;
}
/** Display only the tax treatment supplied by the published owner policy. */
function taxLabel(tax: Catalog['tax'], taxInclusive: boolean) {
  const rate = (tax.rateBasisPoints / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  return taxInclusive ? `Includes ${rate}% ${tax.kind.toUpperCase()}` : `+${rate}% ${tax.kind.toUpperCase()}`;
}
/** Called once after owner-confirmed settlement; the page layer decides where the buyer goes next. */
type PaymentConfirmed = () => void;
type CatalogSelection = { managedSubscriptionId?: string; catalogMode?: 'upgrade' | 'renew' };
const progressMessages: Record<string, string> = {
  sdk: 'Connecting to Razorpay…', quote: 'Confirming your plan price…', order: 'Creating your payment order…',
  checkout: 'Complete payment in the Razorpay window. Your plan activates after payment is verified.',
  settlement: 'Verifying your payment and activating your plan…', status: 'Checking your existing payment…',
};

function CheckoutStatus({ checkout, onPaymentConfirmed }: { checkout: ReturnType<typeof useSubscriptionCheckout>; onPaymentConfirmed?: PaymentConfirmed }) {
  const { state } = checkout;
  const committed = state.status === 'committed';
  useEffect(() => { if (committed) onPaymentConfirmed?.(); }, [committed, onPaymentConfirmed]);

  const errorShown = useRef<string | null>(null);
  useEffect(() => {
    if (state.status === 'error' && errorShown.current !== state.message) {
      errorShown.current = state.message;
      toast.error(state.message);
    }
    if (state.status !== 'error') errorShown.current = null;
  }, [state.status === 'error' ? state.message : null]);

  const toastId = useRef<string | null>(null);
  useEffect(() => {
    if (state.status === 'pending') {
      const msg = progressMessages[state.stage] || 'Processing…';
      if (toastId.current) {
        toast.loading(msg, { id: toastId.current });
      } else {
        toastId.current = toast.loading(msg);
      }
    } else {
      if (toastId.current) {
        toast.dismiss(toastId.current);
        toastId.current = null;
      }
    }
  }, [state.status, state.status === 'pending' ? state.stage : undefined]);

  if (state.status === 'idle' && state.notice === 'released') return <div className={styles.notice} role="status">
    <p>No payment was taken. Your previous checkout never created a payment order, so it has been closed.</p>
    <p>You can choose a plan again.</p></div>;
  if (state.status === 'idle' || state.status === 'checking') return null;
  if (state.status === 'resumable') return <div className={styles.notice} role="status">
    <p>No payment was completed. You can resume your existing checkout.</p>
    <button onClick={() => void checkout.resumePayment()}>Resume payment</button></div>;
  if (state.status === 'expired') return <div className={styles.notice} role="status">
    <p>This checkout expired without a completed payment. You can choose a plan again.</p>
    <p>Starting again rechecks the payment status and keeps your previous checkout references.</p>
    <button onClick={() => void checkout.restartExpiredCheckout()}>Start again</button></div>;
  if (state.status === 'paid') return <div className={styles.notice} role="status">
    <p>Your payment was received. Confirm it to finish activating your plan.</p>
    <button onClick={() => void checkout.reconcileSettlement()}>Confirm payment</button></div>;
  if (state.status === 'quoted' && state.journal.quote) {
    const quote = state.journal.quote;
    return <div className={styles.notice} role="status"><h4>Continue your checkout</h4>
      <strong>{formatPrice(quote.amountMinor, quote.minorUnit, quote.currency)}</strong>
      <p>{new Date(quote.periodStartsAt).toLocaleDateString()} – {new Date(quote.periodEndsAt).toLocaleDateString()}</p>
      <p>Your price is confirmed. Complete payment to activate your plan.</p>
      <button onClick={() => void checkout.pay()}>Continue to payment</button>
      {state.journal.phase === 'quote' && <button onClick={checkout.cancelQuote}>Choose another plan</button>}</div>;
  }
  if (state.status === 'error') return <div className={styles.notice} role="alert"><p>{state.message}</p>
    {state.journal?.phase === 'quote'
      ? <><p>No payment order was requested. You can choose a plan again.</p><button onClick={checkout.cancelQuote}>Choose another plan</button></>
      : <p>Please check this checkout before starting another payment. Contact support if its status cannot be confirmed.</p>}
    {state.journal && <details><summary>Support references</summary><p>Quote: {state.journal.quoteOperationId} · Order: {state.journal.orderOperationId} · Settlement: {state.journal.settlementOperationId}</p></details>}
    {state.journal?.settlementRequest && state.journal.order && <><p>Your confirmation request is saved. Retry it without opening checkout or charging again.</p>
      <button onClick={() => void checkout.reconcileSettlement()}>Retry payment confirmation</button></>}
    {state.journal?.quote && state.journal.phase !== 'quote' && <><p>Check your existing payment before continuing. This check does not create an order or charge.</p>
      <button onClick={() => void checkout.checkPayment()}>Check payment status</button>
      <button onClick={() => void checkout.discardCheckout()}>Discard this checkout</button></>}
    {!state.journal && <button onClick={checkout.resetCheckout}>Start over</button>}</div>;
  if (state.status === 'committed') return <div className={styles.notice} role="status">
    <p>Payment confirmed. Your plan is active.</p>
    {onPaymentConfirmed ? <p>Taking you to your dashboard…</p> : <a href="/subscription/manage">View my subscription</a>}
  </div>;
  if (state.status !== 'pending') return <div className={styles.notice} role="alert">
    <p>Your checkout details are incomplete. Check your subscription before starting another payment.</p>
    <a href="/subscription/manage">Review subscription</a></div>;

  return <div className="sr-only" role="status"><p>{progressMessages[state.stage]}</p>
    {(state.stage === 'sdk' || state.stage === 'checkout') && <button onClick={checkout.stopCheckout}>
      {state.stage === 'sdk' ? 'Stop connecting' : 'Close payment window'}</button>}</div>;
}
function PlanPurchase({ plan, catalog, checkout, current, operations, allowRenewal = false, retryCatalog }: {
  allowRenewal?: boolean; plan: Catalog['plans'][number]; catalog: Catalog;
  checkout: ReturnType<typeof useSubscriptionCheckout>; current?: Current; operations?: Discovery['items'][number]['lifecycleOperations'];
  retryCatalog?: () => void;
}) {
  const user = useUser();
  const { role } = useUserRole();
  const dashboardRoute = role ? ROLE_DASHBOARD_MAP[role] : undefined;
  const isCurrentPlan = current?.state.planId === plan.plan.id;
  const isCancelled = current?.state.status === 'cancelled';
  const promoBlocksFreeAccess = catalog.eligiblePlanId != null && plan.purchaseMode === 'free';
  const canEnterDashboard = current && current.access !== 'suspended' && !promoBlocksFreeAccess;
  const purpose = current ? isCurrentPlan ? 'renew' : 'upgrade' : 'purchase';
  const permitted = !isCancelled && (!current || operations?.includes(purpose as 'renew' | 'upgrade'));
  // A payment click commits the server-owned promo snapshot before requesting a quote.
  const needsPromoAcceptance = (purpose === 'purchase' || purpose === 'upgrade') && catalog.eligiblePlanId === plan.plan.id && !catalog.offerAccepted;
  const [acceptState, acceptOffer] = useAcceptPromoOffer();
  const startingPayment = useRef(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const shownPaymentError = useRef<string | null>(null);
  useEffect(() => {
    const message = paymentError || (acceptState.status === 'error' ? acceptState.message : null);
    if (message && shownPaymentError.current !== message) { shownPaymentError.current = message; toast.error(message); }
    if (!message) shownPaymentError.current = null;
  }, [paymentError, acceptState.status === 'error' ? acceptState.message : null]);
  // The owner fixes the buyer subject per audience: individuals buy for themselves, institutions for their organization.
  const subject = current ? current.state.subject : catalog.subjectKind === 'user' ? { kind: 'user' as const, id: catalog.actorId }
    : catalog.subjectKind === 'organization' && user?.id === catalog.actorId && user.orgId ? { kind: 'organization' as const, id: user.orgId } : null;
  const currentCatalogPlan = current ? catalog.plans.find(value => value.plan.id === current.state.planId) : undefined;
  const currentPrice = currentCatalogPlan?.prices.find(value => value.quantityBasis === 'subscription');
  return <div className={styles.purchase}>
    {null}
    {promoBlocksFreeAccess ? <p>Complete payment for your promotional plan to continue.</p>
      : isCancelled && isCurrentPlan ? <section aria-label="Cancelled plan access">
      <p className="font-semibold">Cancelled plan</p>
      <p>{current.access === 'read_only' ? 'Your existing subscription information remains available in read-only mode.'
        : current.access === 'suspended' ? 'Dashboard access is unavailable for this cancelled subscription.'
          : 'Dashboard access follows the remaining terms of your cancelled subscription.'}</p>
      {canEnterDashboard && dashboardRoute && <a href={dashboardRoute} className="inline-flex justify-center w-full py-4 px-4 rounded-2xl font-semibold bg-emerald-700 text-white hover:bg-emerald-800">
        {current.access === 'read_only' ? 'View read-only dashboard' : 'Go to dashboard'}</a>}
      <a href="/subscription/manage" className="block mt-3 underline">Review cancelled subscription</a>
    </section> : isCurrentPlan && !allowRenewal ? <section aria-label="Current plan access"><p className="font-semibold">Current plan</p>
      {plan.purchaseMode === 'free' && <p>Free access is activated automatically after email verification.</p>}
      {plan.purchaseMode === 'free' && canEnterDashboard
        ? dashboardRoute ? <a href={dashboardRoute} className="inline-flex justify-center w-full py-4 px-4 rounded-2xl font-semibold bg-emerald-700 text-white hover:bg-emerald-800">Go to dashboard</a>
          : <p>Your dashboard is unavailable. Refresh your identity to continue.</p>
        : <a href="/subscription/manage" className="inline-flex justify-center w-full py-4 px-4 rounded-2xl font-semibold bg-slate-100 text-slate-900">Manage subscription</a>}
    </section> : !subject ? <p>Your selected organization context is unavailable. Refresh your identity before purchasing.</p>
      : plan.purchaseMode === 'free' ? <section aria-label="Free plan access">
        <p>{current ? 'Your dashboard access follows your existing subscription.' : 'Free access is activated automatically after email verification. Review your subscription if access is unavailable.'}</p>
        {!dashboardRoute ? <p>Your dashboard is unavailable. Refresh your identity to continue.</p>
          : canEnterDashboard ? <a href={dashboardRoute} className="inline-flex justify-center w-full py-4 px-4 rounded-2xl font-semibold bg-emerald-700 text-white hover:bg-emerald-800">
          {current.access === 'read_only' ? 'View read-only dashboard' : 'Go to dashboard'}</a>
          : <a href="/subscription/manage" className="inline-flex justify-center w-full py-4 px-4 rounded-2xl font-semibold bg-emerald-700 text-white hover:bg-emerald-800">Review subscription access</a>}
      </section>
        : plan.purchaseMode === 'contact_sales' ? <p>Contact our team to arrange your plan.</p>
          : !permitted ? <p>{isCancelled ? 'Contact support to restore or change your cancelled subscription.' : 'This change is unavailable for your configured role.'}</p>
            : plan.prices.length === 0 ? <p>Purchasing is unavailable until the purchase owner provides executable terms.</p>
              : plan.prices.map(price => <div key={price.id}>
                {price.quantityBasis === 'seat' ? <p>Seat quantity requires an owner agreement. Purchasing is unavailable until the purchase owner provides executable terms.</p>
                  : currentPrice && price.currency === currentPrice.currency && price.intervalUnit === currentPrice.intervalUnit && price.intervalCount === currentPrice.intervalCount && price.amountMinor < currentPrice.amountMinor
                    ? <p>Contact support to move to a lower plan.</p>
                    : price.amountMinor === 0 ? <p>Free activation requires configured duration and entry terms from the subscription owner.</p>
                    : <button disabled={checkout.state.status !== 'idle' || acceptState.status === 'pending'} onClick={async () => {
                      if (startingPayment.current) return;
                      startingPayment.current = true;
                      setPaymentError(null);
                      try {
                        if (needsPromoAcceptance) {
                          const accepted = await acceptOffer();
                          if (!accepted) return;
                          if (accepted.planId !== plan.plan.id || accepted.revisionId !== plan.revisionId || accepted.priceId !== price.id
                            || accepted.amountMinor !== price.amountMinor || accepted.currency !== price.currency
                            || accepted.minorUnit !== price.minorUnit || accepted.intervalUnit !== price.intervalUnit || accepted.intervalCount !== price.intervalCount) {
                            setPaymentError('Your plan price changed. Review the updated price before continuing.');
                            retryCatalog?.();
                            return;
                          }
                        }
                        await checkout.purchase({
                          kind: 'quote', purpose,
                          subscriptionId: current?.state.id ?? crypto.randomUUID(), subject, expectedVersion: current?.state.version ?? 0,
                          expectedRevisionId: current?.state.revisionId ?? plan.revisionId, revisionId: plan.revisionId, priceId: price.id,
                        });
                      } finally { startingPayment.current = false; }
                    }}>
                      Pay {formatPrice(price.amountMinor, price.minorUnit, price.currency)}</button>}
              </div>)}
  </div>;
}
function CatalogPrices({ plan, catalog }: { plan: Catalog['plans'][number]; catalog: Catalog }) {
  const salesPrice = plan.presentation.salesStartingPrice;
  if (plan.purchaseMode === 'contact_sales' && salesPrice) return <div className={styles.prices}>
    <strong>From {formatPrice(salesPrice.amountMinor, salesPrice.minorUnit, salesPrice.currency)}</strong>
    <span className={styles.billingPeriod}>/ {salesPrice.intervalUnit}</span>
    <span className={styles.tax}>{taxLabel(catalog.tax, plan.presentation.taxInclusive)}</span>
  </div>;
  if (plan.purchaseMode !== 'self_service') return <div className={styles.prices}>
    <strong>{plan.purchaseMode === 'free' ? 'Free' : 'Contact Sales'}</strong>
    <span className={styles.billingPeriod}>{plan.purchaseMode === 'free' ? 'No payment required' : 'Contact our team for pricing'}</span>
  </div>;
  return <ul className={styles.prices}>{plan.prices.map(price => <li key={price.id}>
    <strong>{plan.presentation.priceLabel === 'starting_at' ? 'From ' : ''}{formatPrice(price.amountMinor, price.minorUnit, price.currency)}</strong>
    <span className={styles.billingPeriod}>/ {price.intervalCount === 1 ? '' : `${price.intervalCount} `}{price.intervalUnit}{price.intervalCount === 1 ? '' : 's'}{price.quantityBasis === 'seat' ? ' · per seat' : ''}</span>
    {taxLabel(catalog.tax, plan.presentation.taxInclusive) && <span className={styles.tax}> {taxLabel(catalog.tax, plan.presentation.taxInclusive)}</span>}
    <small>For {price.audiences.map(audience => audience === 'individual' ? 'individuals' : enumLabel(audience)).join(', ')}</small></li>)}</ul>;
}
function PurchaseCatalog({ catalog, selectedRevisionId, qaPresentation = false, onPaymentConfirmed, managedSubscriptionId, catalogMode, retryCatalog }: { catalog: Catalog; selectedRevisionId?: string; qaPresentation?: boolean; onPaymentConfirmed?: PaymentConfirmed; retryCatalog?: () => void } & CatalogSelection) {
  const checkout = useSubscriptionCheckout(catalog);
  const user = useUser();
  const subject = catalog.subjectKind === 'user' ? { kind: 'user' as const, id: catalog.actorId }
    : catalog.subjectKind === 'organization' && user?.id === catalog.actorId && user.orgId ? { kind: 'organization' as const, id: user.orgId } : null;
  const [context, retryContext] = useCatalogPurchaseContext(catalog, subject, managedSubscriptionId);
  const purchase = (plan: Catalog['plans'][number]) => <ReadPanel state={context} retry={retryContext}>{value =>
    <PlanPurchase plan={plan} catalog={catalog} current={value.current ?? undefined} operations={value.operations} checkout={checkout} allowRenewal={catalogMode === 'renew'} retryCatalog={retryCatalog} />
  }</ReadPanel>;
  if (qaPresentation) return <><CheckoutStatus checkout={checkout} onPaymentConfirmed={onPaymentConfirmed} /><SubscriptionCatalog catalog={catalog} selectedRevisionId={selectedRevisionId}
    currentPlanId={context.status === 'ready' && context.data.current?.state.status !== 'cancelled' ? context.data.current?.state.planId : undefined}
    renderPrices={plan => <CatalogPrices plan={plan} catalog={catalog} />}
    renderPurchase={plan => <>{plan.purchaseMode === 'contact_sales' && <a className="flex items-center justify-center w-full py-4 px-4 rounded-2xl font-semibold bg-black text-white hover:bg-gray-900 transition-all shadow-lg hover:shadow-xl" href={ROUTES.CONTACT}>Talk to Sales</a>}{purchase(plan)}</>} /></>;
  return <><CheckoutStatus checkout={checkout} onPaymentConfirmed={onPaymentConfirmed} /><div className={styles.catalog}>{catalog.plans.map(plan => <article className={plan.revisionId === selectedRevisionId ? `${styles.plan} ${styles.selected}` : styles.plan} key={plan.revisionId}
    aria-current={plan.revisionId === selectedRevisionId ? 'true' : undefined}
    ref={plan.revisionId === selectedRevisionId ? node => node?.scrollIntoView?.({ block: 'center' }) : undefined}>
    {plan.revisionId === selectedRevisionId && <p className={styles.notice}>Your selected plan</p>}
    {plan.presentation.badge && <p className={styles.badge}>{plan.presentation.badge}</p>}
    <p className={styles.eyebrow}>{plan.plan.code} · Revision {plan.revisionNumber}</p><h3>{plan.name}</h3><p>For {plan.audiences.join(', ')}</p>
    <CatalogPrices plan={plan} catalog={catalog} />
    {plan.purchaseMode === 'contact_sales' && <a className={styles.sales} href={ROUTES.CONTACT}>Talk to Sales</a>}
    <FeatureList features={plan.features} value={feature => catalogFeatureValue(feature, plan)} />{purchase(plan)}
  </article>)}</div></>;
}
function PublishedPlans({ selectedRevisionId, qaPresentation = false, onPaymentConfirmed, managedSubscriptionId, catalogMode }: { selectedRevisionId?: string; qaPresentation?: boolean; onPaymentConfirmed?: PaymentConfirmed } & CatalogSelection) {
  const [state, retry] = usePublishedCatalog();
  return <section aria-label={qaPresentation ? "Published plans" : undefined} aria-labelledby={qaPresentation ? undefined : "published-plans"}>{!qaPresentation && <div className={styles.sectionHeading}><span>02 / Explore</span><h2 id="published-plans">Published plans</h2></div>}
    <ReadPanel state={state} retry={retry}>{catalog => <>
      {catalog.plans.length === 0 ? <p className={styles.notice}>{catalog.audience === null ? 'No plans are offered for your account type. Contact the subscription owner if this looks wrong.' : 'No published plans are available.'}</p> : <PurchaseCatalog key={`${catalog.actorId}:${catalog.productId}`} catalog={catalog} selectedRevisionId={selectedRevisionId} qaPresentation={qaPresentation} onPaymentConfirmed={onPaymentConfirmed} managedSubscriptionId={managedSubscriptionId} catalogMode={catalogMode} retryCatalog={retry} />}
    </>}</ReadPanel>
  </section>;
}
export function PaidSubscriptionChange({ current, operations, onPaymentConfirmed }: { current: Current; operations: Discovery['items'][number]['lifecycleOperations']; onPaymentConfirmed?: PaymentConfirmed }) {
  const [catalog, retry] = usePublishedCatalog();
  const checkout = useSubscriptionCheckout({ actorId: current.actorId, productId: current.state.productId });
  const [selected, setSelected] = useState(current.state.revisionId);
  return <section className={styles.actions}><h3>Renew or upgrade with payment</h3><ReadPanel state={catalog} retry={retry}>{data => {
    if (data.actorId !== current.actorId || data.productId !== current.state.productId) return <p role="alert">Published catalog scope differs.</p>;
    const plan = data.plans.find(value => value.revisionId === selected);
    return <><label>Plan<select value={selected} disabled={checkout.state.status !== 'idle'} onChange={event => setSelected(event.target.value)}>
      <option value="">Choose published terms</option>{data.plans.map(value => <option key={value.revisionId} value={value.revisionId}>{value.name} · Revision {value.revisionNumber}</option>)}</select></label>
      {plan && <PlanPurchase plan={plan} catalog={data} current={current} operations={operations} checkout={checkout} allowRenewal />}</>;
  }}</ReadPanel><CheckoutStatus checkout={checkout} onPaymentConfirmed={onPaymentConfirmed} /></section>;
}
function PoolHistory({ current, pool, recipientId, revisionId }: { current: Current; pool: Current['pools'][number]; recipientId: string; revisionId?: string }) {
  const [after, setAfter] = useState<string | null>(null);
  const [state, retry] = useCreditHistory(current, pool, recipientId, after, revisionId);
  return <ReadPanel state={state} retry={retry}>{history => <section aria-label="Credit allocation history">
    <h5>Credit history</h5>
    <p>You’ve been given {history.allocated.toLocaleString()} credits in total and used {history.consumed.toLocaleString()}.{history.expiredRemaining > 0 && <> {history.expiredRemaining.toLocaleString()} expired before use.</>}</p>
    {history.allocations.length === 0 ? <p>No credit history yet.</p> : <ul>{history.allocations.map(item => <li key={item.referenceId}>
      {new Date(item.allocatedAt).toLocaleDateString()} · {item.quantity.toLocaleString()} given · {item.consumed.toLocaleString()} used · {item.remaining.toLocaleString()} left{item.expiredRemaining > 0 && <> · {item.expiredRemaining.toLocaleString()} expired</>}
    </li>)}</ul>}
    <div className={styles.pagination}>{after && <button onClick={() => setAfter(null)}>Back to recent</button>}
      {history.nextCursor && <button onClick={() => setAfter(history.nextCursor)}>Load older</button>}</div>
  </section>}</ReadPanel>;
}
const activityLabels: Record<string, string> = {
  initialize: 'Subscription started', upgrade: 'Plan upgraded', renew: 'Plan renewed', downgrade: 'Plan changed',
  cancel: 'Subscription cancelled', expire: 'Subscription expired', payment_failed: 'Payment issue recorded',
  suspend: 'Subscription paused', reactivate: 'Subscription reactivated',
};
export function SubscriptionActivity({ current }: { current: Current }) {
  const [after, setAfter] = useState<string | null>(null);
  const [revisionId, setRevisionId] = useState<string | null>(null);
  const [state, retry] = useSubscriptionAudit(current, after);
  return <ReadPanel state={state} retry={retry}>{activity => <section aria-label="Subscription activity">
    <h3>Subscription activity</h3>
    {activity.items.length === 0 ? <p>Nothing here yet — no subscription changes have been recorded.</p> : <ol>{activity.items.map(item => <li key={item.operationId}>
      <strong>{activityLabels[item.operation] ?? 'Subscription change'}</strong>
      <small>{new Date(item.at).toLocaleString()}</small>
      {item.reason && <p>{item.reason}</p>}
      <button onClick={() => setRevisionId(item.revisionId)}>View credits from that time</button>
    </li>)}</ol>}
    <div className={styles.pagination}>{after && <button onClick={() => setAfter(null)}>First activity</button>}
      {activity.nextCursor && <button onClick={() => setAfter(activity.nextCursor)}>Next activity</button>}</div>
    {revisionId && <HistoricalPools key={revisionId} current={current} revisionId={revisionId} />}
  </section>}</ReadPanel>;
}
function HistoricalPools({ current, revisionId }: { current: Current; revisionId: string }) {
  const [state, retry] = useHistoricalCreditPools(current, revisionId);
  return <ReadPanel state={state} retry={retry}>{retained => <section aria-label="Historical credit pools">
    <h4>Credit pools from revision {retained.revisionId}</h4>
    {retained.pools.length === 0 ? <p>No credit pools were configured for this revision.</p>
      : retained.pools.map(pool => <CreditPool key={pool.key} current={current} pool={pool} revisionId={retained.revisionId} />)}
  </section>}</ReadPanel>;
}
function PoolUsage({ current, pool, recipientId }: { current: Current; pool: Current['pools'][number]; recipientId: string }) {
  const [state, retry] = useCreditUsage(current, pool, recipientId);
  const [showHistory, setShowHistory] = useState(false);
  const hasCredits = state.status === 'ready' && state.data.allocated > 0;
  return <><ReadPanel state={state} retry={retry}>{usage => {
    const usedPercent = usage.allocated > 0 ? Math.min(100, Math.round(usage.consumed / usage.allocated * 100)) : 0;
    const remainingPercent = 100 - usedPercent;
    return <div className={styles.usage}>
    {usage.allocated === 0 ? <>
      <p className={styles.usageEmptyTitle}>No credits used yet</p>
      <p>Your credits will appear here once you start using AI features.</p>
    </> : <>
      <div><strong>{usage.remaining.toLocaleString()}</strong><span>of {usage.allocated.toLocaleString()} credits left</span></div>
      <div className={styles.usageBar} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={remainingPercent} aria-valuetext={`${remainingPercent}% of credits left`} aria-label={`${remainingPercent}% of credits left`}><span style={{ width: `${remainingPercent}%` }} /></div>
      <p>{usage.consumed === 0 ? `You haven’t used any of your ${usage.allocated.toLocaleString()} credits yet.`
        : usage.remaining === 0 ? 'You’ve used all your credits for this period.'
        : `You’ve used ${usage.consumed.toLocaleString()} of ${usage.allocated.toLocaleString()} credits.${usedPercent >= 80 ? ' Running low.' : ''}`}</p>
    </>}
  </div>;}}</ReadPanel>
    {hasCredits && <button aria-expanded={showHistory} onClick={() => setShowHistory(value => !value)}>{showHistory ? 'Hide credit history' : 'Show credit history'}</button>}
    {showHistory && hasCredits && <PoolHistory current={current} pool={pool} recipientId={recipientId} />}</>;
}
export function CreditPool({ current, pool, revisionId }: { current: Current; pool: Current['pools'][number]; revisionId?: string }) {
  const [recipient, setRecipient] = useState('');
  const [selected, setSelected] = useState('');
  const [invalid, setInvalid] = useState(false);
  const managed = pool.recipient === 'managed_learner';
  return <article className={styles.pool}><h4>{featureName(pool.featureKey)}</h4>{pool.recipient !== 'subscriber' && <p>{enumLabel(pool.recipient)} credits</p>}
    {managed && <form onSubmit={event => {
      event.preventDefault(); const result = z.string().uuid().safeParse(recipient.trim());
      setInvalid(!result.success);
      if (!result.success) toast.error('Enter a valid learner identifier.');
      if (result.success) setSelected(result.data);
    }}>
      <label>Managed learner ID<input value={recipient} onChange={event => { setRecipient(event.target.value); setSelected(''); }} required /></label>
      <p>The subscription owner verifies the selected recipient. No learner is selected automatically.</p>
      <button>{revisionId ? 'Read learner history' : 'Read learner usage'}</button>
    </form>}
    {managed && !selected ? <p>Select a managed learner to read usage.</p>
      : revisionId ? <PoolHistory key={selected} current={current} pool={pool} recipientId={managed ? selected : current.state.subject.id} revisionId={revisionId} />
        : <PoolUsage key={selected} current={current} pool={pool} recipientId={managed ? selected : current.state.subject.id} />}
  </article>;
}
const referenceFields = ['targetRevisionId', 'quoteId', 'settlementId', 'approvalId'] as const;
const labels = { targetRevisionId: 'Target revision ID', quoteId: 'Quote ID', settlementId: 'Settlement ID', approvalId: 'Approval ID' };
function LifecycleForm({ current, operations, execution }: { current: Current; operations: Discovery['items'][number]['lifecycleOperations']; execution: ReturnType<typeof useSubscriptionExecution> }) {
  const [operation, setOperation] = useState<LifecycleRequest['request']['operation'] | ''>('');
  const [reason, setReason] = useState('');
  const [references, setReferences] = useState<Record<typeof referenceFields[number], string>>({ targetRevisionId: '', quoteId: '', settlementId: '', approvalId: '' });
  const [timing, setTiming] = useState<'immediate' | ''>('');
  const paid = operation === 'upgrade' || operation === 'renew';
  const applicableFields = operation ? lifecycleReferenceFields(operation) : [];
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const parsedOperation = lifecycleOperation.safeParse(operation);
    if (!parsedOperation.success || !operations.includes(parsedOperation.data)) { toast.error('Choose an authorized operation.'); return; }
    if (!reason.trim()) { toast.error('A reason is required.'); return; }
    const provided: Partial<Record<typeof referenceFields[number], string>> = {};
    for (const key of applicableFields) {
      if (references[key].trim()) {
        const value = z.string().uuid().safeParse(references[key].trim());
        if (!value.success) { toast.error(`${labels[key]} must be a valid identifier.`); return; }
        provided[key] = value.data;
      }
    }
    if (paid && (!provided.quoteId || !provided.settlementId)) { toast.error('Provide genuine quote and settlement references from the payment owner.'); return; }
    if (operation === 'downgrade' && (!provided.targetRevisionId || !timing)) { toast.error('Choose a genuine target revision and explicit timing.'); return; }
    void execution.submit({
      operation: parsedOperation.data, subscriptionId: current.state.id, subject: current.state.subject,
      expectedVersion: current.state.version, expectedRevisionId: current.state.revisionId, reason: reason.trim(), ...provided,
      ...(operation === 'downgrade' && timing ? { timing } : {})
    }, current);
  };
  if (current.state.status === 'cancelled' && !operations.includes('reactivate')) return <section className={styles.actions}>
    <h3>Cancelled subscription</h3><p>This subscription cannot be renewed through these actions. Reactivation within the paid period may be available — contact support to review your available options.</p>
    <a href={ROUTES.CONTACT}>Contact Support</a>
  </section>;
  return <section className={styles.actions}><h3>Request a subscription change</h3>
    <p>Available operations reflect your configured role permissions. State, payment and approval prerequisites are checked by the subscription owner when submitted.</p>
    {operations.length === 0 ? <p>No lifecycle operations are authorized for your role.</p> : <form onSubmit={submit}>
      <fieldset disabled={!execution.canSubmit}><legend>Change request</legend>
        <label>Operation<select value={operation} onChange={event => { const next = lifecycleOperation.safeParse(event.target.value); setOperation(next.success ? next.data : ''); setReferences({ targetRevisionId: '', quoteId: '', settlementId: '', approvalId: '' }); setTiming(''); }} required>
          <option value="">Choose an operation</option>{operations.map(value => <option key={value} value={value}>{value.replace(/_/g, ' ')}</option>)}
        </select></label>
        <label>Reason<textarea value={reason} maxLength={2000} onChange={event => setReason(event.target.value)} required /></label>
        <div className={styles.referenceGrid}>{applicableFields.map(key => <label key={key}>{labels[key]}<input value={references[key]} onChange={event => setReferences(value => ({ ...value, [key]: event.target.value }))}
          required={key !== 'approvalId'} /></label>)}</div>
        {operation === 'downgrade' && <label>Timing<select required value={timing} onChange={event => { const value = event.target.value; if (value === '' || value === 'immediate') setTiming(value); }}>
          <option value="">Unspecified — owner validates</option><option value="immediate">Immediate</option>
        </select></label>}
        <p>References must come from the relevant owner. This form does not create quotes, take payments, grant approval, or apply retention offers.</p>
        <button type="submit">Submit change request</button>
      </fieldset>
    </form>}
  </section>;
}
function CurrentSubscription({ row, context, execution }: { row: Discovery['items'][number]; context: Discovery; execution: ReturnType<typeof useSubscriptionExecution> }) {
  const [state, retry] = useCurrentSubscription(row, context);
  const [showActivity, setShowActivity] = useState(false);
  const [showAllFeatures, setShowAllFeatures] = useState(false);
  const [catalog] = usePublishedCatalog();
  const { role } = useUserRole();
  const dashboardRoute = role ? ROLE_DASHBOARD_MAP[role] : undefined;
  return <ReadPanel state={state} retry={retry}>{current => {
    const now = Date.now();
    const endsAt = current.state.periodEndsAt;
    const remainingDays = endsAt === null ? null : Math.max(0, Math.ceil((endsAt - now) / 86400000));
    const progress = endsAt === null || endsAt <= current.state.periodStartsAt ? 0
      : Math.min(100, Math.max(0, Math.round(((now - current.state.periodStartsAt) / (endsAt - current.state.periodStartsAt)) * 100)));
    const catalogPlan = catalog.status === 'ready' ? catalog.data.plans.find(plan => plan.revisionId === current.state.revisionId) : undefined;
    const price = catalogPlan?.prices[0];
    const visibleFeatures = showAllFeatures ? current.features : current.features.slice(0, 4);
    return <>
    <div className={styles.managementGrid}><div className={styles.managementPrimary}>
      <section className={styles.managementCard} aria-label="Usage Statistics"><h3>Usage Statistics</h3>
        {current.pools.length === 0 ? <p>No credit pools are configured.</p> : <div className={styles.pools}>{current.pools.map(pool => <CreditPool key={pool.key} current={current} pool={pool} />)}</div>}
      </section>
      <article className={styles.current}>
        <div className={styles.planCardTop}>
          <span className={styles.statusChip} data-state={current.state.status}>{current.state.status}</span>
          {remainingDays !== null && <span className={styles.remainingPill}>{remainingDays} days remaining</span>}
        </div>
        <p className={styles.eyebrow}>Current Plan · Revision {current.plan.revisionNumber}</p><h2>{current.plan.name}</h2>
        {price && <p className={styles.planPrice}>{formatPrice(price.amountMinor, price.minorUnit, price.currency)}<span>/{price.intervalUnit}</span></p>}
        <div className={styles.statuses}><span data-state={current.state.status}>{current.state.status}</span><span>{current.access.replace(/_/g, ' ')} access</span></div>
        <p>For {current.audience} · {current.state.subject.kind} subscription</p>
        {endsAt !== null && <><div className={styles.progressHead}><span>Subscription period</span><span>{progress}%</span></div>
          <div className={styles.progressTrack}><div className={styles.progressFill} style={{ width: `${progress}%` }} /></div></>}
        <div className={styles.featuresHead}><h3>Plan Features</h3><span>{current.features.length} included</span></div>
        <FeatureList features={visibleFeatures} />
        {current.features.length > 4 && <button type="button" className={styles.showMore} aria-expanded={showAllFeatures} onClick={() => setShowAllFeatures(value => !value)}>{showAllFeatures ? 'Show fewer features' : `Show ${current.features.length - 4} more features`}</button>}
      </article>
      <section className={styles.managementCard}><h3>Subscription Details</h3>
        <dl className={styles.dates}><dt>Start Date</dt><dd>{new Date(current.state.periodStartsAt).toLocaleDateString()}</dd><dt>End Date</dt><dd>{endsAt === null ? 'No expiry' : new Date(endsAt).toLocaleDateString()}</dd></dl>
        <div className={styles.autoRenewRow}>
          <span className={styles.payChip}>{current.state.renewalEnabled ? 'Enabled' : 'Not available'}</span>
          <span>{current.state.renewalEnabled ? 'Renews automatically at the end of the current period.' : 'Contact support for renewal details'}</span>
          <span className={styles.autoRenewNote}>{current.state.renewalEnabled ? '' : 'Unavailable'}</span>
        </div>
        {current.state.scheduledChange && <p>Scheduled revision {current.state.scheduledChange.revisionId} takes effect {new Date(current.state.scheduledChange.effectiveAt).toLocaleString()}.</p>}
      </section>
      <section className={styles.managementCard}><details><summary>Billing History</summary><p>No billing history is available yet.</p></details></section>
    </div><aside className={styles.managementSidebar} aria-label="Subscription management">
    <section className={styles.managementCard}><h3>Quick Actions</h3>
      <p>Your existing purchase keeps its original terms. For renewal or a plan change, use the actions below.</p>
      {dashboardRoute && <a className={`${styles.quickBtn} ${styles.quickBtnPrimary}`} href={dashboardRoute}>Go to Dashboard</a>}
      <a className={`${styles.quickBtn} ${styles.quickBtnAccent}`} href="/subscription/plans">Upgrade Plan</a>
      <a className={`${styles.quickBtn} ${styles.quickBtnLight}`} href="/subscription/plans">Renew Now</a>
    </section>
    <section className={styles.managementCard}><h3>Payment Information</h3>
      <p className={styles.payLabel}>Payment Status</p><span className={styles.payChip}>Not available</span>
      <p className={styles.payLabel}>Plan Price</p>
      {price ? <p className={styles.planPrice}>{formatPrice(price.amountMinor, price.minorUnit, price.currency)}<span>/{price.intervalUnit}</span></p> : <p>Unavailable</p>}
      <button type="button" className={styles.invoiceBtn} disabled title="Invoices are not available yet">Download Invoice</button>
    </section>
    <LifecycleForm key={current.state.id} current={current} operations={row.lifecycleOperations} execution={execution} />
    {current.state.status !== 'cancelled' && (row.lifecycleOperations.includes('renew') || row.lifecycleOperations.includes('upgrade')) && <PaidSubscriptionChange current={current} operations={row.lifecycleOperations} />}
    <section className={styles.managementCard}><h3>Need Help?</h3><p>Have questions about your subscription or billing?</p><a href={ROUTES.CONTACT}>Contact Support</a></section>
    </aside></div>
    <div className={styles.managementCard}><button aria-expanded={showActivity} onClick={() => setShowActivity(value => !value)}>{showActivity ? 'Hide subscription activity' : 'View subscription activity'}</button>
    {showActivity && <SubscriptionActivity current={current} />}</div>
  </>;}}</ReadPanel>;
}
function DiscoveredSubscriptions({ discovery, refresh, execution, selectedId, setSelectedId }: { discovery: Discovery; refresh: () => void; execution: ReturnType<typeof useSubscriptionExecution>; selectedId: string; setSelectedId: (id: string) => void }) {
  const selected = discovery.items.find(row => row.id === selectedId);
  return <>
    <div className={styles.sectionHeading}><h2>Your subscription</h2></div>
    <button onClick={refresh} disabled={execution.state.status === 'pending'}>Refresh subscriptions</button>
    {discovery.items.length === 0 ? <p className={styles.notice}>{discovery.nextCursor ? 'No authorized subscriptions on this page. Continue to the next page.' : 'No subscriptions were found for your authorized account.'}</p> : <label className={styles.selector}>Subscription<select value={selectedId} onChange={event => setSelectedId(event.target.value)} disabled={execution.state.status === 'pending'}>
      <option value="">Choose a subscription</option>{discovery.items.map(row => <option key={row.id} value={row.id}>{row.subject.kind} · {row.id} · {row.status}</option>)}
    </select></label>}
    {selected?.kind === 'uninitialized' && <div className={styles.notice} role="status"><h3>Subscription setup required</h3><p>This subscription has no initialized execution revision. Contact the subscription owner to complete setup. Historical purchases remain unchanged.</p></div>}
    {selected?.kind === 'initialized' && <CurrentSubscription key={selected.id} row={selected} context={discovery} execution={execution} />}
  </>;
}
function SubscriptionAccess() {
  const [cursor, setCursor] = useState<string>();
  const [selectedId, setSelectedId] = useState('');
  const [discovery, retry] = useSubscriptionDiscovery(cursor);
  // Land on the buyer's current subscription instead of an empty selector:
  // prefer the first initialized row, fall back to the first discovered row.
  useEffect(() => {
    if (discovery.status !== 'ready' || selectedId) return;
    const preferred = discovery.data.items.find(row => row.kind === 'initialized') ?? discovery.data.items[0];
    if (preferred) setSelectedId(preferred.id);
  }, [discovery, selectedId]);
  const execution = useSubscriptionExecution(discovery.status === 'ready' ? discovery.data : null);
  const executionShown = useRef<string | null>(null);
  useEffect(() => {
    const s = execution.state;
    const key = s.status === 'error' || s.status === 'blocked' ? `${s.status}:${'message' in s ? s.message : ''}:${'operationId' in s ? s.operationId : ''}` : s.status;
    if (executionShown.current === key) return;
    executionShown.current = key;
    if ((s.status === 'error' || s.status === 'blocked') && 'message' in s) toast.error(s.message);
    if (s.status === 'committed') toast.success('Change committed. Refresh subscriptions to read the authoritative state.');
  }, [execution.state]);
  return <><section><ReadPanel state={discovery} retry={retry}>{data => <>
    <DiscoveredSubscriptions key={cursor ?? 'first'} discovery={data} refresh={retry} execution={execution} selectedId={selectedId} setSelectedId={setSelectedId} />
    <div className={styles.pagination}>{cursor && <button onClick={() => { setSelectedId(''); setCursor(undefined); }}>First subscriptions</button>}
      {data.nextCursor && <button onClick={() => { setSelectedId(''); setCursor(data.nextCursor!); }}>Next subscriptions</button>}</div>
  </>}</ReadPanel></section>
    {(execution.state.status === 'error' || execution.state.status === 'blocked') && <div className={styles.notice} role="alert">
      <p>{execution.state.status === 'blocked' ? execution.state.message
        : execution.state.uncertain === false ? `${execution.state.message} Nothing was changed — you can submit the request again.`
        : `${execution.state.message} The outcome may be uncertain. Do not submit another request; ask the subscription owner to reconcile this operation.`}</p>
      {'operationId' in execution.state && <p>Operation ID: {execution.state.operationId}</p>}
      {execution.state.status === 'blocked' && execution.state.corrupt && <button onClick={execution.resetTracking}>Clear invalid tracking and start over</button>}
    </div>}
    {execution.state.status === 'pending' && <div className={styles.notice} role="status"><p>Submitting change request…</p></div>}
  </>;
}
/** `selectedRevisionId` only highlights a published revision; it never sets price or grants purchase. */
export default function SubscriptionWorkspace({ view = 'all', selectedRevisionId, catalogType, onPaymentConfirmed, managedSubscriptionId, catalogMode }: { view?: 'all' | 'catalog'; selectedRevisionId?: string; catalogType?: string; onPaymentConfirmed?: PaymentConfirmed } & CatalogSelection) {
  if (view === 'catalog') return <SubscriptionCatalogFrame type={catalogType}><PublishedPlans qaPresentation selectedRevisionId={selectedRevisionId} onPaymentConfirmed={onPaymentConfirmed} managedSubscriptionId={managedSubscriptionId} catalogMode={catalogMode} /></SubscriptionCatalogFrame>;
  return <SubscriptionManagement selectedRevisionId={selectedRevisionId} />;
}
function SubscriptionManagement({ selectedRevisionId }: { selectedRevisionId?: string }) {
  const [tab, setTab] = useState<'subscription' | 'addons'>('subscription');
  const user = useUser();
  const { role } = useUserRole();
  return <div className={`${styles.workspace} ${styles.managementPage}`}>
    <header className={styles.hero}><div className={styles.managementContainer}>
      <div className={styles.managementHeading}><div><h1>My Subscription</h1><div className={styles.managementIdentity}>{user?.email && <span>{user.email}</span>}{role && <span className={styles.managementRole}><Shield size={12} aria-hidden="true" />{role.replace(/_/g, ' ')}</span>}</div><p>Manage your subscription and billing</p></div>
        <span className={styles.managementIcon}><Shield aria-hidden="true" /></span></div>
      <div className={styles.managementTabs} role="tablist" aria-label="Manage subscription">
        <button id="management-subscription-tab" role="tab" tabIndex={tab === 'subscription' ? 0 : -1} onKeyDown={handleTabKeyDown} aria-selected={tab === 'subscription'} aria-controls="management-subscription-panel" onClick={() => setTab('subscription')}><Shield size={16} aria-hidden="true" /> Subscription</button>
        <button id="management-addons-tab" role="tab" tabIndex={tab === 'addons' ? 0 : -1} onKeyDown={handleTabKeyDown} aria-selected={tab === 'addons'} aria-controls="management-addons-panel" onClick={() => setTab('addons')}><Sparkles size={16} aria-hidden="true" /> Add-Ons</button>
      </div>
    </div></header>
    <div className={styles.managementContainer}>
      <div id="management-subscription-panel" role="tabpanel" aria-labelledby="management-subscription-tab" hidden={tab !== 'subscription'}>
        <SubscriptionAccess />
        <details className={styles.managementCard}><summary>Explore available plans</summary><PublishedPlans selectedRevisionId={selectedRevisionId} /></details>
      </div>
      {tab === 'addons' && <section id="management-addons-panel" role="tabpanel" aria-labelledby="management-addons-tab" className={styles.managementCard}><SubscriptionAddOns /></section>}
    </div>
  </div>;
}
