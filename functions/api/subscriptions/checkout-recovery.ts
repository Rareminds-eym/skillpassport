import { z } from 'zod';
import { subscriptionConsumerEndpoint, subscriptionFailure, subscriptionResponseHeaders } from '../../lib/subscriptions/current-subscription';

/**
 * Server-side pending-checkout recovery for the signed actor. The browser journal
 * (session storage) remains a same-tab tamper-evidence cache; this endpoint is the
 * cross-tab/device recovery source, reading the owner's operations log directly.
 */
export const onRequestGet = subscriptionConsumerEndpoint('GET', async context => {
  const raw = await context.env.SSO_SERVICE!.getPendingCommerceCheckout(context.token, context.productId);
  if (z.object({ kind: z.literal('forbidden') }).strict().safeParse(raw).success) return subscriptionFailure(403);
  return Response.json(raw, { headers: subscriptionResponseHeaders });
});
