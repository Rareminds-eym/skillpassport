import { ssoGetUserTransactions } from '../../lib/sso-client';
import { subscriptionConsumerEndpoint, subscriptionResponseHeaders } from '../../lib/subscriptions/current-subscription';

/**
 * Gen2 replacement for the legacy GET /api/payments/get-user-payments handler.
 * Returns the authenticated actor's SSO transaction history in the same
 * { success, data } envelope the billing UI already parses. Query params sent
 * by existing callers (organization_id/limit/status) remain ignored, as they
 * were by the legacy handler; scoping is by the verified actor.
 */
export const onRequestGet = subscriptionConsumerEndpoint('GET', async context => {
  const transactions = await ssoGetUserTransactions(context.env, context.actorId);
  return Response.json({ success: true, data: transactions || [] }, { headers: subscriptionResponseHeaders });
});
