import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { payIssuedSubscriptionOrder, prepareSubscriptionCheckout } from '../api/razorpayService';
import { subscriptionExecutionService as api, SubscriptionRejection, SubscriptionRequestError, commerceQuoteRequest, commerceQuoteSchema, commerceSettlementRequest, contractActivationRequest, issuedOrderSchema, type Catalog, type CommerceIntent, type CommerceSettlementRequest, type ContractActivationRequest, type CreditHistory, type Current, type Discovery, type HistoricalCreditPools, type LifecycleRequest, type SubscriptionAudit, type Usage } from '../api/subscriptionExecutionService';

export type LoadState<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; data: T };
export const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'Subscription request failed.';

function useRead<T>(read: (signal: AbortSignal) => Promise<T>): [LoadState<T>, () => void] {
  const [state, setState] = useState<LoadState<T>>({ status: 'loading' });
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setState({ status: 'loading' });
    void read(controller.signal).then(data => { if (active) setState({ status: 'ready', data }); }, error => {
      if (active) setState({ status: 'error', message: errorMessage(error) });
    });
    return () => { active = false; controller.abort(); };
  }, [read, revision]);
  return [state, useCallback(() => setRevision(value => value + 1), [])];
}

export function useSubscriptionDiscovery(cursor?: string) {
  return useRead(useCallback(signal => api.discover(signal, cursor), [cursor]));
}
/** PRD R16/R17: the only call that ever commits promo quota — explicit, user-triggered, never automatic. */
export function useAcceptPromoOffer() {
  const [state, setState] = useState<{ status: 'idle' | 'pending' | 'error'; message?: string }>({ status: 'idle' });
  const accept = useCallback(async (signal?: AbortSignal) => {
    setState({ status: 'pending' });
    try { const offer = await api.acceptPromoOffer(signal); setState({ status: 'idle' }); return offer; }
    catch (error) { setState({ status: 'error', message: errorMessage(error) }); return false; }
  }, []);
  return [state, accept] as const;
}
// Bounded page budget, matching the subscription owner boundary.
const MAX_PAGES = 100;

/** Every published catalog page, merged. The owner cursor advances over scanned records
 * (including offers filtered out for this buyer), so later pages may be empty. */
export async function readPublishedCatalog(signal: AbortSignal): Promise<Catalog> {
  return completeCatalog(await api.catalog(signal), signal);
}

/** Read the pages after `first`; each must keep the first page's scope, tax and promo offer. */
type CatalogPage = Awaited<ReturnType<typeof api.catalog>>;
type CatalogScope = Pick<Catalog, 'actorId' | 'productId' | 'subjectKind'>;
async function completeCatalog(first: CatalogPage, signal: AbortSignal): Promise<Catalog> {
  const plans = [...first.plans];
  let eligiblePlanId: string | null = first.eligiblePlanId ?? null;
  let offerAccepted = first.offerAccepted === true;
  const ids = new Set(plans.map(plan => plan.plan.id));
  const cursors = new Set<string>();
  for (let cursor = first.nextCursor; cursor !== null;) {
    if (cursors.has(cursor) || cursors.size >= MAX_PAGES - 1) throw new Error('Published catalog pagination did not complete.');
    cursors.add(cursor);
    const page = await api.catalog(signal, cursor);
    if (page.actorId !== first.actorId || page.productId !== first.productId
      || page.audience !== first.audience || page.subjectKind !== first.subjectKind
      || JSON.stringify(page.tax) !== JSON.stringify(first.tax)) throw new Error('Published catalog scope differs.');
    if (page.nextCursor !== null && page.nextCursor <= cursor) throw new Error('Published catalog cursor did not advance.');
    if (page.eligiblePlanId !== null) {
      if (eligiblePlanId !== null && eligiblePlanId !== page.eligiblePlanId) throw new Error('Promo offer changed while loading. Please refresh.');
      eligiblePlanId = page.eligiblePlanId ?? null;
      offerAccepted = page.offerAccepted === true;
    }
    for (const plan of page.plans) {
      if (ids.has(plan.plan.id)) throw new Error('Published catalog repeated a plan.');
      ids.add(plan.plan.id);
      plans.push(plan);
    }
    cursor = page.nextCursor;
  }
  return { ...first, plans, nextCursor: null, eligiblePlanId, offerAccepted };
}

/** Every discovery page for the signed-in actor, merged; pages must keep one scope and advance. */
async function readDiscovery(signal: AbortSignal): Promise<Discovery> {
  const first = await api.discover(signal);
  const items = [...first.items];
  const ids = new Set(items.map(row => row.id));
  const cursors = new Set<string>();
  for (let cursor = first.nextCursor; cursor !== null;) {
    if (cursors.has(cursor) || cursors.size >= MAX_PAGES - 1) throw new Error('Subscription discovery did not advance.');
    cursors.add(cursor);
    const page = await api.discover(signal, cursor);
    if (page.actorId !== first.actorId || page.productId !== first.productId) throw new Error('Subscription account scope differs.');
    for (const row of page.items) {
      if (ids.has(row.id)) throw new Error('Subscription discovery repeated a record.');
      ids.add(row.id);
      items.push(row);
    }
    cursor = page.nextCursor;
  }
  return { ...first, items, nextCursor: null };
}

export function usePublishedCatalog() {
  return useRead<Catalog>(readPublishedCatalog);
}
export function useCurrentSubscription(row: Discovery['items'][number], context: Discovery) {
  return useRead<Current>(useCallback(signal => api.current(row, context, signal), [row, context]));
}

type Subject = Current['state']['subject'];
export type PurchaseContext = { current: Current | null; operations: Discovery['items'][number]['lifecycleOperations'] };

/** The owner fixes the buyer per audience: individuals buy for themselves, institutions for their organization. */
export function purchaseSubject(catalog: CatalogScope, user: { id?: string; orgId?: string } | null): Subject | null {
  if (catalog.subjectKind === 'user') return { kind: 'user', id: catalog.actorId };
  if (catalog.subjectKind === 'organization' && user?.id === catalog.actorId && user.orgId) return { kind: 'organization', id: user.orgId };
  return null;
}

/** Resolve the buyer's live subscription before choosing purchase, renewal or upgrade.
 * Uses only the catalog scope (actor, product, subject kind), which every later page must repeat. */
async function readPurchaseContext(catalog: CatalogScope, discovery: Discovery, subject: Subject | null,
  selectedSubscriptionId: string | undefined, signal: AbortSignal): Promise<PurchaseContext> {
  if (!subject) throw new Error('Your purchasing account is unavailable. Refresh your identity before purchasing.');
  if (discovery.actorId !== catalog.actorId || discovery.productId !== catalog.productId) throw new Error('Subscription account scope differs.');
  const owned = discovery.items.filter(row => row.subject.kind === subject.kind && row.subject.id === subject.id);
  const matches = owned.filter(row => row.status !== 'cancelled' && row.status !== 'expired');
  const cancelled = owned.filter(row => row.status === 'cancelled');
  if (!selectedSubscriptionId && matches.length > 1) throw new Error('Multiple current subscriptions need review before another payment.');
  // A cancelled contract is still an owned record with an access policy. It
  // must not disappear and turn an unsupported renewal into a new purchase.
  const candidates = matches.length ? matches : cancelled;
  if (!selectedSubscriptionId && candidates.length > 1) throw new Error('Multiple cancelled subscriptions need review before another payment.');
  // A URL may select a record, but only the owner's subject-scoped discovery
  // can authorize it. Never turn a missing selection into another purchase.
  const row = selectedSubscriptionId ? [...matches, ...cancelled].find(item => item.id === selectedSubscriptionId) : candidates[0];
  if (selectedSubscriptionId && !row) throw new Error('The selected subscription is no longer available for this account. Return to Manage Subscription and refresh.');
  if (!row) return { current: null, operations: [] };
  if (row.kind !== 'initialized') throw new Error('Your current subscription needs setup before it can be upgraded. Contact support before paying.');
  const current = await api.current(row, catalog, signal);
  return { current, operations: current.state.status === 'cancelled' ? [] : row.lifecycleOperations };
}

/** Settle a read into a LoadState setter unless the effect that started it was cleaned up. */
function settleInto<T>(set: (state: LoadState<T>) => void, isActive: () => boolean) {
  return [
    (data: T) => { if (isActive()) set({ status: 'ready', data }); },
    (error: unknown) => { if (isActive()) set({ status: 'error', message: errorMessage(error) }); },
  ] as const;
}

/**
 * Plans page data. The catalog and the buyer's subscriptions are read in parallel. The
 * current-subscription read starts once discovery and the FIRST catalog page are in (it only
 * needs the catalog scope), so it overlaps the remaining catalog pages. A change of user or
 * selected subscription redoes only that last step; the catalog stays loaded. One retry
 * re-reads everything.
 */
export function usePurchaseCatalog(user: { id?: string; orgId?: string } | null, selectedSubscriptionId?: string) {
  const [catalog, setCatalog] = useState<LoadState<Catalog>>({ status: 'loading' });
  const [scope, setScope] = useState<LoadState<{ catalog: CatalogScope; discovery: Discovery }>>({ status: 'loading' });
  const [context, setContext] = useState<LoadState<PurchaseContext>>({ status: 'loading' });
  const [revision, setRevision] = useState(0);
  const [contextRevision, setContextRevision] = useState(0);
  const userId = user?.id, orgId = user?.orgId;
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setCatalog({ status: 'loading' });
    setScope({ status: 'loading' });
    const firstPage = api.catalog(controller.signal);
    const discoveryRead = readDiscovery(controller.signal);
    firstPage.then(first => completeCatalog(first, controller.signal)).then(...settleInto(setCatalog, () => active));
    Promise.all([firstPage, discoveryRead]).then(([first, discovery]) => ({ catalog: first, discovery }))
      .then(...settleInto(setScope, () => active));
    return () => { active = false; controller.abort(); };
  }, [revision]);
  useEffect(() => {
    if (scope.status !== 'ready') { setContext(scope.status === 'error' ? scope : { status: 'loading' }); return; }
    const controller = new AbortController();
    let active = true;
    setContext({ status: 'loading' });
    const { catalog: first, discovery } = scope.data;
    readPurchaseContext(first, discovery, purchaseSubject(first, { id: userId, orgId }), selectedSubscriptionId, controller.signal)
      .then(...settleInto(setContext, () => active));
    return () => { active = false; controller.abort(); };
  }, [scope, userId, orgId, selectedSubscriptionId, contextRevision]);
  const retry = useCallback(() => setRevision(value => value + 1), []);
  // A failed /current read retries alone; a failed catalog or discovery read retries everything.
  const scopeFailed = scope.status === 'error';
  const retryContext = useCallback(() => scopeFailed ? retry() : setContextRevision(value => value + 1), [scopeFailed, retry]);
  return { catalog, context, retry, retryContext };
}
export function useCreditUsage(current: Current, pool: Current['pools'][number], recipientId: string) {
  return useRead<Usage>(useCallback(signal => api.usage(current, pool, recipientId, signal), [current, pool, recipientId]));
}
export function useCreditHistory(current: Current, pool: Current['pools'][number], recipientId: string, after: string | null, revisionId?: string) {
  return useRead<CreditHistory>(useCallback(signal => api.history(current, pool, recipientId, after, signal, revisionId), [current, pool, recipientId, after, revisionId]));
}
export function useHistoricalCreditPools(current: Current, revisionId: string) {
  return useRead<HistoricalCreditPools>(useCallback(signal => api.historicalPools(current, revisionId, signal), [current, revisionId]));
}
export function useSubscriptionAudit(current: Current, after: string | null) {
  return useRead<SubscriptionAudit>(useCallback(signal => api.audit(current, after, signal), [current, after]));
}

type WriteState = { status: 'idle' } | { status: 'checking' } | { status: 'blocked'; message: string; corrupt?: boolean } | { status: 'pending'; operationId: string }
  | { status: 'error'; operationId: string; message: string; uncertain?: boolean } | { status: 'committed'; operationId: string };
/** The server definitely rejected this request (HTTP answer received): the
 * operation was not acknowledged as committed, so clearing the journal and
 * allowing a fresh retry is safe — the server version check rejects a retry
 * whose operation had in fact landed. Transport failures stay uncertain. */
const definitiveFailure = (error: unknown) => error instanceof SubscriptionRejection || error instanceof SubscriptionRequestError;
// subscriptionId/expectedVersion are optional so journals written before
// restore revalidation existed still parse (see the restore effect below).
const trackedOperation = z.object({ version: z.literal(1), operationId: z.string().uuid(),
  subscriptionId: z.string().uuid().optional(), expectedVersion: z.number().int().positive().optional() }).strict();
/** This same-tab journal tracks uncertainty only; it never grants authority or substitutes a receipt. */
export function useSubscriptionExecution(scope: Pick<Discovery, 'actorId' | 'productId'> | null) {
  const key = scope ? `subscription:lifecycle:${scope.actorId}:${scope.productId}` : null;
  const [saved, setSaved] = useState<{ key: string | null; state: WriteState }>({ key: null, state: { status: 'checking' } });
  const state: WriteState = key === saved.key && key !== null ? saved.state : { status: 'checking' };
  const locked = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const activeKey = useRef<string | null>(null);
  const update = (writeKey: string, next: WriteState) => { if (activeKey.current === writeKey) setSaved({ key: writeKey, state: next }); };
  useEffect(() => {
    activeKey.current = key; locked.current = true;
    if (key) {
      try {
        const raw = sessionStorage.getItem(key);
        if (raw !== null) {
          const pending = trackedOperation.parse(JSON.parse(raw));
          // Revalidate against the fresh server read passed in scope (the same
          // approach as checkout recovery): if the tracked subscription is in
          // the discovery result, its current version settles the outcome —
          // unchanged means the previous attempt never committed, changed
          // means state has moved on. Either way the stale lock clears and a
          // retry is protected by the server version check. Only when the
          // subscription cannot be found do we stay locked for reconciliation.
          const items = scope?.items ?? [];
          const row = pending.subscriptionId ? items.find(item => item.id === pending.subscriptionId)
            : items.length === 1 ? items[0] : undefined;
          if (row) {
            try { sessionStorage.removeItem(key); } catch { /* in-memory unlock below still applies */ }
            locked.current = false; setSaved({ key, state: { status: 'idle' } });
          } else {
            setSaved({ key, state: { status: 'error', operationId: pending.operationId, message: 'A previous request needs owner reconciliation.', uncertain: true } });
          }
        } else {
          locked.current = false; setSaved({ key, state: { status: 'idle' } });
        }
      } catch {
        setSaved({ key, state: { status: 'blocked', corrupt: true, message: 'Operation tracking is unavailable or invalid. Resolve tracking before submitting a change.' } });
      }
    }
    return () => { activeKey.current = null; controller.current?.abort(); };
    // Scope is read once when the journal is restored; the owner reads that
    // feed scope are fetched fresh before this hook is given a scope.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const submit = async (request: LifecycleRequest['request'], current: Current) => {
    const retryable = state.status === 'idle' || (state.status === 'error' && state.uncertain === false);
    if (locked.current || !key || !retryable || current.actorId !== scope?.actorId || current.state.productId !== scope.productId) return;
    locked.current = true;
    const operationId = crypto.randomUUID();
    try {
      // Recheck immediately before writing; another mounted view may have stored an intent.
      if (sessionStorage.getItem(key) !== null || sessionStorage.getItem(`subscription:commerce:${scope.actorId}:${scope.productId}`) !== null) throw new Error('An operation is already tracked');
      const value = JSON.stringify(trackedOperation.parse({ version: 1, operationId, subscriptionId: request.subscriptionId, expectedVersion: request.expectedVersion }));
      sessionStorage.setItem(key, value);
      if (sessionStorage.getItem(key) !== value) throw new Error('Operation tracking was not saved');
    } catch {
      locked.current = false;
      update(key, { status: 'blocked', message: 'Operation tracking could not be saved. No request was sent; reconcile any existing tracked operation.' });
      return;
    }
    update(key, { status: 'pending', operationId });
    controller.current = new AbortController();
    try {
      await api.lifecycle({ operationId, request }, current, controller.current.signal);
      // Remove only our own reference after a validated owner acknowledgement.
      const raw = sessionStorage.getItem(key);
      if (raw === null || trackedOperation.parse(JSON.parse(raw)).operationId !== operationId) throw new Error('Operation tracking changed; owner reconciliation is required');
      sessionStorage.removeItem(key);
      update(key, { status: 'committed', operationId });
    } catch (error) {
      if (definitiveFailure(error)) {
        // The server answered and did not acknowledge a commit: clear only our
        // own journal entry and unlock so the user can retry right away.
        try {
          const raw = sessionStorage.getItem(key);
          if (raw !== null && trackedOperation.parse(JSON.parse(raw)).operationId === operationId) sessionStorage.removeItem(key);
        } catch { /* in-memory unlock below still applies */ }
        locked.current = false;
        update(key, { status: 'error', operationId, message: errorMessage(error), uncertain: false });
      } else {
        update(key, { status: 'error', operationId, message: errorMessage(error), uncertain: true });
      }
    }
  };
  // Exit for the blocked (corrupt/unavailable tracking) state only: a valid
  // tracked operation still requires owner reconciliation and is not cleared.
  const resetTracking = () => {
    if (!key || state.status !== 'blocked' || !state.corrupt) return;
    try { sessionStorage.removeItem(key); } catch { /* storage unavailable: in-memory reset still applies */ }
    locked.current = false;
    update(key, { status: 'idle' });
  };
  const canSubmit = state.status === 'idle' || (state.status === 'error' && state.uncertain === false);
  return { state, submit, resetTracking, canSubmit };
}

const checkoutJournal = z.object({
  version: z.literal(1), quoteOperationId: z.string().uuid(), orderOperationId: z.string().uuid(),
  settlementOperationId: z.string().uuid(), phase: z.enum(['quote', 'order_requested']).optional(), intent: commerceQuoteRequest, quote: commerceQuoteSchema.optional(),
  order: issuedOrderSchema.optional(), paymentId: z.string().regex(/^pay_[A-Za-z0-9]+$/).optional(),
  settlementRequest: commerceSettlementRequest.optional()
}).strict().superRefine((journal, context) => {
  if (journal.phase === 'quote' && (journal.order || journal.paymentId || journal.settlementRequest)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Quote-only tracking contains payment evidence.' });
  }
  if (journal.settlementRequest && (!journal.quote || !journal.order
    || (journal.paymentId !== undefined && (!('paymentId' in journal.settlementRequest) || journal.settlementRequest.paymentId !== journal.paymentId)))) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Tracked settlement request differs from retained payment evidence.' });
  }
});
type CheckoutJournal = z.infer<typeof checkoutJournal>;
type CheckoutState = { status: 'checking' } | { status: 'committed' } | { status: 'idle'; notice?: 'released' }
  | { status: 'pending'; stage: 'sdk' | 'quote' | 'order' | 'checkout' | 'settlement' | 'status' }
  | { status: 'quoted' | 'resumable' | 'paid' | 'expired'; journal: CheckoutJournal }
  | { status: 'error'; message: string; journal?: CheckoutJournal };
/** Durable references precede every mutation; only matching owner settlement clears them. */
export function useSubscriptionCheckout(scope: Pick<Catalog, 'actorId' | 'productId'>) {
  const key = `subscription:commerce:${scope.actorId}:${scope.productId}`;
  const lifecycleKey = `subscription:lifecycle:${scope.actorId}:${scope.productId}`;
  const [saved, setSaved] = useState<{ key: string; state: CheckoutState }>({ key, state: { status: 'checking' } });
  const state: CheckoutState = saved.key === key ? saved.state : { status: 'checking' };
  const active = useRef<string | null>(null), busy = useRef(false), controller = useRef<AbortController | null>(null);
  const update = (next: CheckoutState) => { if (active.current === key) setSaved({ key, state: next }); };
  useEffect(() => {
    active.current = key; busy.current = false;
    controller.current = new AbortController();
    const hydrate = async () => {
      const fromRecovery = (recovery: Extract<Awaited<ReturnType<typeof api.recovery>>, { pending: true }>) => checkoutJournal.parse({
        version: 1, quoteOperationId: recovery.quoteOperationId,
        orderOperationId: recovery.orderOperationId ?? crypto.randomUUID(),
        settlementOperationId: recovery.settlementOperationId ?? crypto.randomUUID(),
        phase: recovery.phase, intent: recovery.intent, quote: recovery.quote,
        ...(recovery.order ? { order: recovery.order } : {}),
        ...(recovery.paymentId ? { paymentId: recovery.paymentId } : {}),
        ...(recovery.settlementRequest ? { settlementRequest: recovery.settlementRequest } : {}),
      });
      const stateFor = (journal: CheckoutJournal): CheckoutState => journal.phase === 'quote' && journal.quote
        ? { status: 'quoted', journal }
        : { status: 'error', message: journal.phase === 'quote'
          ? 'The quote request was interrupted before payment started.'
          : 'Your previous checkout was interrupted. Check its payment status before continuing.', journal };
      try {
        const raw = sessionStorage.getItem(key);
        if (raw !== null) {
          try {
            const journal = checkoutJournal.parse(JSON.parse(raw));
            const restored: CheckoutState = stateFor(journal);
            if (restored.status !== 'error') { if (active.current === key) setSaved({ key, state: restored }); return; }
            // Error journals are revalidated against the server: settled/abandoned
            // checkouts clear automatically instead of showing stale banners forever.
            const recovery = await api.recovery(controller.current.signal).catch(() => null);
            if (active.current !== key) return;
            if (recovery?.pending && recovery.quoteOperationId === journal.quoteOperationId) { setSaved({ key, state: restored }); return; }
            if (recovery === null) { setSaved({ key, state: restored }); return; } // server unreachable: keep the lock
            sessionStorage.removeItem(key);
            if (!recovery?.pending) { setSaved({ key, state: { status: 'idle' } }); return; }
            const serverJournal = fromRecovery(recovery);
            store(serverJournal, null);
            setSaved({ key, state: stateFor(serverJournal) });
            return;
          } catch { sessionStorage.removeItem(key); /* corrupt journal: fall through to server recovery */ }
        }
        // Server-side recovery: the operations log is authoritative across tabs/devices
        // and storage clears. Any failure here leaves the buyer idle (never locked out).
        const recovery = await api.recovery(controller.current.signal).catch(() => null);
        if (!recovery?.pending || active.current !== key) { if (active.current === key) setSaved({ key, state: { status: 'idle' } }); return; }
        const journal = fromRecovery(recovery);
        store(journal, null);
        setSaved({ key, state: stateFor(journal) });
      } catch { if (active.current === key) setSaved({ key, state: { status: 'idle' } }); }
    };
    void hydrate();
    return () => { active.current = null; controller.current?.abort(); };
  }, [key]);
  const store = (journal: CheckoutJournal, previous: CheckoutJournal | null) => {
    const raw = sessionStorage.getItem(key);
    if (previous === null ? raw !== null : raw !== JSON.stringify(previous)) throw new Error('Checkout tracking changed; reconcile with the owner.');
    if (sessionStorage.getItem(lifecycleKey) !== null) throw new Error('A lifecycle operation needs reconciliation before checkout.');
    const serialized = JSON.stringify(checkoutJournal.parse(journal));
    sessionStorage.setItem(key, serialized);
    if (sessionStorage.getItem(key) !== serialized) throw new Error('Checkout tracking could not be saved.');
  };
  const confirm = async (journal: CheckoutJournal, signal: AbortSignal) => {
    if (!journal.quote || !journal.order || !journal.settlementRequest) throw new Error('Payment references require owner reconciliation.');
    if (journal.quote.actorId !== scope.actorId || journal.quote.productId !== scope.productId) throw new Error('Checkout scope differs.');
    update({ status: 'pending', stage: 'settlement' });
    await api.settle(journal.settlementOperationId, journal.quote, journal.order, journal.settlementRequest, signal);
    if (sessionStorage.getItem(key) !== JSON.stringify(journal)) throw new Error('Checkout tracking changed; reconcile the payment.');
    sessionStorage.removeItem(key);
    update({ status: 'committed' });
  };
  const quote = async (intent: CommerceIntent, checkoutImmediately = false) => {
    if (busy.current || state.status !== 'idle') return;
    busy.current = true;
    let journal: CheckoutJournal | undefined;
    controller.current = new AbortController();
    try {
      journal = checkoutJournal.parse({
        version: 1, quoteOperationId: crypto.randomUUID(), orderOperationId: crypto.randomUUID(),
        settlementOperationId: crypto.randomUUID(), phase: 'quote', intent
      });
      store(journal, null);
      if (checkoutImmediately) {
        update({ status: 'pending', stage: 'sdk' });
        await prepareSubscriptionCheckout(controller.current.signal);
      }
      update({ status: 'pending', stage: 'quote' });
      const ownerQuote = await api.quote(journal.quoteOperationId, intent, scope, controller.current.signal);
      const next = { ...journal, quote: ownerQuote }; store(next, journal); journal = next;
      if (checkoutImmediately) await processPayment(journal, controller.current.signal);
      else update({ status: 'quoted', journal });
    } catch (error) { update({ status: 'error', message: errorMessage(error), journal }); }
    finally { busy.current = false; }
  };
  async function processPayment(original: CheckoutJournal, signal: AbortSignal) {
    let journal = original;
    try {
      const ownerQuote = journal.quote;
      if (!ownerQuote) throw new Error('Validated pricing is required before payment.');
      update({ status: 'pending', stage: 'sdk' });
      await prepareSubscriptionCheckout(signal);
      // Persist uncertainty before sending the order request, including response loss.
      const requested: CheckoutJournal = { ...journal, phase: 'order_requested' };
      store(requested, journal); journal = requested; update({ status: 'pending', stage: 'order' });
      const order = await api.order(journal.orderOperationId, ownerQuote, signal);
      const ordered = { ...journal, order }; store(ordered, journal); journal = ordered;
      await completePayment(journal, signal);
    } catch (error) { update({ status: 'error', message: errorMessage(error), journal }); }
  }
  async function completePayment(original: CheckoutJournal, signal: AbortSignal) {
    let journal = original;
    try {
      if (!journal.quote || !journal.order) throw new Error('Tracked order is unavailable.');
      const q = journal.quote;
      update({ status: 'pending', stage: 'checkout' });
      const proof = await payIssuedSubscriptionOrder(journal.order.order, 'Subscription payment', signal, q.validUntil);
      // A previously reserved reconciliation must retain its exact request identity.
      const settlementRequest = journal.settlementRequest ?? commerceSettlementRequest.parse({
        kind: 'settle',
        subscriptionId: q.subscriptionId, subject: q.subject, expectedVersion: q.stateVersion,
        expectedRevisionId: q.expectedRevisionId, quoteId: q.id, paymentId: proof.razorpay_payment_id
      });
      const payable = { ...journal, ...('paymentId' in settlementRequest ? { paymentId: proof.razorpay_payment_id } : {}), settlementRequest };
      store(payable, journal); journal = payable;
      await confirm(journal, signal);
    } catch (error) {
      const isDismissal = error instanceof Error && error.message.toLowerCase().includes('dismissed');
      if (isDismissal && journal && !journal.paymentId && !journal.settlementRequest) {
        try {
          update({ status: 'pending', stage: 'status' });
          const result = await inspectCheckout(journal, signal);
          journal = result.journal;
          if (result.status === 'unpaid' && journal.order && journal.quote) {
            // Void the unpaid order on the server as well. Without this the open-checkout
            // fence rejects a fresh purchase until this quote expires. The owner refuses
            // the void if a capture appeared meanwhile, which keeps this checkout locked.
            await api.voidOrder(journal.orderOperationId, journal.quote, signal);
          }
          if (result.status === 'unpaid' || result.status === 'expired' || result.status === 'not_issued') {
            release(journal);
            update({ status: 'idle' });
            return;
          }
          if (result.status === 'paid') {
            update({ status: 'paid', journal });
            return;
          }
        } catch {
          // If status inspection fails, fall back to default error
        }
      }
      update({ status: 'error', message: errorMessage(error), journal });
    }
  }
  const pay = async () => {
    if (busy.current || state.status !== 'quoted' || !state.journal.quote) return;
    busy.current = true; controller.current = new AbortController();
    try { await processPayment(state.journal, controller.current.signal); }
    finally { busy.current = false; }
  };
  const purchase = (intent: CommerceIntent) => quote(intent, true);
  async function inspectCheckout(journal: CheckoutJournal, signal: AbortSignal) {
    if (!journal.quote) throw new Error('Checkout references are unavailable. Contact support.');
    const result = await api.checkoutStatus(journal.orderOperationId, journal.quote, signal);
    if (!('issued' in result)) {
      // No provider order exists for this reservation, so no payment can be attached to it.
      if (journal.order || journal.paymentId || journal.settlementRequest) throw new Error('Saved payment evidence differs from the payment status. Contact support.');
      return { status: result.status, journal };
    }
    if (journal.order && result.issued.order.id !== journal.order.order.id) throw new Error('Payment order changed. Contact support.');
    if ((result.status === 'unpaid' || result.status === 'expired') && (journal.paymentId || journal.settlementRequest && 'paymentId' in journal.settlementRequest)) {
      throw new Error('Saved payment evidence differs from the payment status. Contact support.');
    }
    const tracked = { ...journal, order: result.issued };
    store(tracked, journal);
    return { status: result.status, journal: tracked };
  }
  /** Archive exact references, then release the active lock. No order or charge is created here. */
  const release = (journal: CheckoutJournal) => {
    const serialized = JSON.stringify(journal);
    if (sessionStorage.getItem(key) !== serialized || sessionStorage.getItem(lifecycleKey) !== null) {
      throw new Error('Checkout tracking changed; reconcile with the owner.');
    }
    const archiveKey = key + ':archive:' + journal.quoteOperationId;
    const archived = sessionStorage.getItem(archiveKey);
    if (archived !== null && archived !== serialized) throw new Error('Archived checkout evidence differs. Contact support.');
    sessionStorage.setItem(archiveKey, serialized);
    if (sessionStorage.getItem(archiveKey) !== serialized || sessionStorage.getItem(key) !== serialized) {
      throw new Error('Checkout evidence could not be archived. The existing checkout remains protected.');
    }
    sessionStorage.removeItem(key);
    if (sessionStorage.getItem(key) !== null) throw new Error('Checkout tracking could not be released.');
  };
  const checkPayment = async () => {
    if (busy.current || state.status !== 'error' || !state.journal?.quote) return;
    busy.current = true; controller.current = new AbortController();
    let journal = state.journal;
    try {
      update({ status: 'pending', stage: 'status' });
      const result = await inspectCheckout(journal, controller.current.signal); journal = result.journal;
      if (result.status === 'unpaid') update({ status: 'resumable', journal });
      else if (result.status === 'paid') update({ status: 'paid', journal });
      else if (result.status === 'expired' && !journal.settlementRequest && !journal.paymentId) update({ status: 'expired', journal });
      else if (result.status === 'not_issued') { release(journal); update({ status: 'idle', notice: 'released' }); }
      else if (result.status === 'order_pending') throw new Error('Your payment order is still being set up. No payment has been taken. Check again in a minute.');
      else throw new Error('This payment is still pending or needs review. Contact support before another payment.');
    } catch (error) { update({ status: 'error', message: errorMessage(error), journal }); }
    finally { busy.current = false; }
  };
  const restartExpiredCheckout = async () => {
    if (busy.current || state.status !== 'expired') return;
    busy.current = true; controller.current = new AbortController();
    let journal = state.journal;
    try {
      update({ status: 'pending', stage: 'status' });
      const result = await inspectCheckout(journal, controller.current.signal); journal = result.journal;
      if (result.status === 'paid') { update({ status: 'paid', journal }); return; }
      if ((result.status !== 'expired' && result.status !== 'not_issued') || journal.paymentId || journal.settlementRequest) {
        throw new Error('This checkout cannot be restarted. Check its payment status before continuing.');
      }
      release(journal);
      update({ status: 'idle' });
    } catch (error) { update({ status: 'error', message: errorMessage(error), journal }); }
    finally { busy.current = false; }
  };
  const resumePayment = async () => {
    if (busy.current || state.status !== 'resumable') return;
    busy.current = true; controller.current = new AbortController();
    let journal = state.journal;
    try {
      update({ status: 'pending', stage: 'status' });
      const result = await inspectCheckout(journal, controller.current.signal); journal = result.journal;
      if (result.status === 'paid') { update({ status: 'paid', journal }); return; }
      if (result.status !== 'unpaid') throw new Error('This checkout can no longer be resumed. Check its payment status before continuing.');
      await completePayment(journal, controller.current.signal);
    } catch (error) { update({ status: 'error', message: errorMessage(error), journal }); }
    finally { busy.current = false; }
  };
  const discardCheckout = async () => {
    if (busy.current || (state.status !== 'error' && state.status !== 'resumable') || !state.journal) return;
    busy.current = true; controller.current = new AbortController();
    let journal = state.journal;
    try {
      update({ status: 'pending', stage: 'status' });
      const result = await inspectCheckout(journal, controller.current.signal); journal = result.journal;
      if (result.status === 'paid') { update({ status: 'paid', journal }); return; }
      if (journal.paymentId || journal.settlementRequest) {
        throw new Error('This checkout has recorded payment evidence. Confirm or reconcile the payment.');
      }
      if (journal.order) {
        // Server-side void frees the order slot immediately (fence would
        // otherwise block a fresh checkout until this quote expires).
        await api.voidOrder(journal.orderOperationId, journal.quote!, controller.current.signal);
      }
      release(journal);
      update({ status: 'idle' });
    } catch (error) { update({ status: 'error', message: errorMessage(error), journal }); }
    finally { busy.current = false; }
  };
  const reconcileSettlement = async () => {
    if (busy.current || (state.status !== 'error' && state.status !== 'paid') || !state.journal?.quote || !state.journal.order) return;
    busy.current = true;
    let journal = state.journal; controller.current = new AbortController();
    try {
      if (!journal.settlementRequest) {
        const q = state.journal.quote;
        const common = {
          kind: 'settle' as const, subscriptionId: q.subscriptionId, subject: q.subject,
          expectedVersion: q.stateVersion, expectedRevisionId: q.expectedRevisionId, quoteId: q.id
        };
        // Persist the exact original payment request when evidence exists; callback loss uses explicit owner reconciliation.
        const settlementRequest: CommerceSettlementRequest = commerceSettlementRequest.parse(journal.paymentId ? { ...common, paymentId: journal.paymentId } : { ...common, reconcile: true });
        const tracked = { ...journal, settlementRequest }; store(tracked, journal); journal = tracked;
      } else store(journal, journal);
      await confirm(journal, controller.current.signal);
    }
    catch (error) { update({ status: 'error', message: errorMessage(error), journal }); }
    finally { busy.current = false; }
  };
  const cancelQuote = () => {
    if (busy.current || (state.status !== 'quoted' && state.status !== 'error') || state.journal?.phase !== 'quote') return;
    const journal = state.journal;
    try {
      if (journal.order || journal.paymentId || journal.settlementRequest || sessionStorage.getItem(key) !== JSON.stringify(journal)) {
        throw new Error('Checkout tracking changed; reconcile with the owner.');
      }
      // Only the explicit pre-order phase can be cancelled locally. No provider operation is replayed.
      sessionStorage.removeItem(key); update({ status: 'idle' });
    } catch (error) { update({ status: 'error', message: errorMessage(error), journal }); }
  };
  const stopCheckout = () => {
    if (state.status === 'pending' && (state.stage === 'sdk' || state.stage === 'checkout')) controller.current?.abort();
  };
  // Only for the unrecoverable parse-failure state, which carries no journal
  // to inspect or discard: clearing the corrupt local record is the exit.
  const resetCheckout = () => {
    if (busy.current || state.status !== 'error' || state.journal) return;
    try { sessionStorage.removeItem(key); } catch { /* storage unavailable: in-memory reset still applies */ }
    update({ status: 'idle' });
  };
  return { state, quote, purchase, pay, checkPayment, restartExpiredCheckout, resumePayment, discardCheckout, reconcileSettlement, cancelQuote, stopCheckout, resetCheckout };
}

const activationJournal = z.object({
  version: z.literal(2), operationId: z.string().uuid(),
  request: contractActivationRequest
}).strict();
type ActivationJournal = z.infer<typeof activationJournal>;
type ActivationState = { status: 'checking' | 'idle' | 'pending' | 'committed' }
  | { status: 'error'; message: string; journal?: ActivationJournal };
/** Shares the commerce journal lock with paid checkout. A contract authorizes
 * the exact validity/terms; the browser sends only its retained reference. */
export function useSubscriptionContractActivation(scope: Pick<Catalog, 'actorId' | 'productId'>) {
  const key = `subscription:commerce:${scope.actorId}:${scope.productId}`;
  const [saved, setSaved] = useState<{ key: string; state: ActivationState }>({ key, state: { status: 'checking' } });
  const state: ActivationState = saved.key === key ? saved.state : { status: 'checking' };
  const active = useRef<string | null>(null), busy = useRef(false), controller = useRef<AbortController | null>(null);
  const update = (next: ActivationState) => { if (active.current === key) setSaved({ key, state: next }); };
  useEffect(() => {
    active.current = key; busy.current = false;
    try {
      const raw = sessionStorage.getItem(key);
      setSaved({
        key, state: raw === null ? { status: 'idle' } : {
          status: 'error',
          message: 'A retained commerce operation needs reconciliation.', journal: activationJournal.parse(JSON.parse(raw))
        }
      });
    } catch { setSaved({ key, state: { status: 'error', message: 'Existing commerce tracking must be reconciled before contract activation.' } }); }
    return () => { active.current = null; controller.current?.abort(); };
  }, [key]);
  const commit = async (journal: ActivationJournal) => {
    if (sessionStorage.getItem(`subscription:lifecycle:${scope.actorId}:${scope.productId}`) !== null) throw new Error('A lifecycle operation requires reconciliation.');
    const serialized = JSON.stringify(journal);
    if (sessionStorage.getItem(key) !== serialized) throw new Error('Contract activation tracking changed.');
    update({ status: 'pending' }); controller.current = new AbortController();
    await api.activateContract(journal.operationId, journal.request, scope, controller.current.signal);
    if (sessionStorage.getItem(key) !== serialized) throw new Error('Contract activation tracking changed; reconcile the original operation.');
    sessionStorage.removeItem(key); update({ status: 'committed' });
  };
  const submit = async (request: ContractActivationRequest) => {
    if (busy.current || state.status !== 'idle') return;
    busy.current = true;
    let journal: ActivationJournal | undefined;
    try {
      if (sessionStorage.getItem(key) !== null) throw new Error('A commerce operation requires reconciliation.');
      journal = activationJournal.parse({ version: 2, operationId: crypto.randomUUID(), request });
      sessionStorage.setItem(key, JSON.stringify(journal));
      await commit(journal);
    } catch (error) { update({ status: 'error', message: errorMessage(error), journal }); }
    finally { busy.current = false; }
  };
  const reconcile = async () => {
    if (busy.current || state.status !== 'error' || !state.journal) return;
    busy.current = true;
    try { await commit(state.journal); }
    catch (error) { update({ status: 'error', message: errorMessage(error), journal: state.journal }); }
    finally { busy.current = false; }
  };
  return { state, submit, reconcile };
}
