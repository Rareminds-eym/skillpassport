import { readDraftRequest, DraftRequestError } from '../../lib/subscriptions/authoring';
import { subscriptionConsumerEndpoint, subscriptionFailure, type ConsumerContext } from '../../lib/subscriptions/current-subscription';
import { handleAddonAnalytics } from '../../lib/subscriptions/addon-handlers/addon-analytics';
import { handleAddonCatalog } from '../../lib/subscriptions/addon-handlers/addon-catalog';
import { handleCancelAddon } from '../../lib/subscriptions/addon-handlers/cancel-addon';
import { handleCreateAddonOrder } from '../../lib/subscriptions/addon-handlers/create-addon-order';
import { handleCreateBundleOrder } from '../../lib/subscriptions/addon-handlers/create-bundle-order';
import { handleGetAddonByFeatureKey } from '../../lib/subscriptions/addon-handlers/get-addon-by-feature-key';
import { handleGetAvailableAddons } from '../../lib/subscriptions/addon-handlers/get-available-addons';
import { handleGetUserEntitlements } from '../../lib/subscriptions/addon-handlers/get-user-entitlements';
import { handleToggleAddonAutoRenew } from '../../lib/subscriptions/addon-handlers/toggle-addon-autorenew';
import { handleVerifyAddonPayment, handleReconcileAddonPayment } from '../../lib/subscriptions/addon-handlers/verify-addon-payment';
import { handleVerifyBundlePayment } from '../../lib/subscriptions/addon-handlers/verify-bundle-payment';

/**
 * Gen2 add-on/bundle purchase + entitlement surface (replaces the legacy
 * /api/payments/* add-on routes). Auth is the consumer endpoint's verified
 * bearer identity; handler logic (server pricing, pending-checkout resume,
 * strict provider-order binding, SSO purchase recording) is unchanged in
 * lib/subscriptions/addon-handlers.
 */
function legacyContext(context: ConsumerContext) {
  return {
    request: context.request,
    env: context.env,
    data: { user: { id: context.actorId, sub: context.actorId, org_id: context.organizationId ?? undefined, roles: context.roles ?? [] } },
  } as never;
}

export const onRequestGet = subscriptionConsumerEndpoint('GET', async context => {
  const url = new URL(context.request.url);
  const ctx = legacyContext(context);
  if (url.searchParams.has('featureKey')) return handleGetAddonByFeatureKey(ctx);
  const action = url.searchParams.get('action');
  if (action === 'getUserEntitlements') return handleGetUserEntitlements(ctx);
  if (action === 'getBundles' || action === 'calculateBundleSavings') return handleAddonCatalog(ctx);
  if (action) return subscriptionFailure(400);
  return handleGetAvailableAddons(ctx);
});

const operations = {
  'create-addon-order': handleCreateAddonOrder,
  'verify-addon-payment': handleVerifyAddonPayment,
  'reconcile-addon-payment': handleReconcileAddonPayment,
  'create-bundle-order': handleCreateBundleOrder,
  'verify-bundle-payment': handleVerifyBundlePayment,
  'cancel-addon': handleCancelAddon,
  'toggle-addon-autorenew': handleToggleAddonAutoRenew,
  'analytics': handleAddonAnalytics,
} as const;

export const onRequestPost = subscriptionConsumerEndpoint('POST', async context => {
  if ([...new URL(context.request.url).searchParams].length) return subscriptionFailure(400);
  let kind: unknown;
  try {
    const cloned = context.request.clone();
    const body = await readDraftRequest(cloned);
    kind = (body as { kind?: unknown } | null)?.kind;
  } catch (error) {
    if (error instanceof DraftRequestError) return subscriptionFailure(error.status);
    throw error;
  }
  if (typeof kind !== 'string' || !Object.prototype.hasOwnProperty.call(operations, kind)) return subscriptionFailure(400);
  return operations[kind as keyof typeof operations](legacyContext(context));
});
