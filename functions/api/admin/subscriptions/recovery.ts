import { z } from 'zod';
import { subscriptionConsumerEndpoint, subscriptionFailure, subscriptionResponseHeaders } from '../../../lib/subscriptions/current-subscription';

/**
 * Operator captured-money recovery (super_admin only). Settles a captured
 * payment whose purchase never completed, or refunds a stranded capture that
 * was never settled. Authorization is re-verified by the SSO owner from the
 * signed token; this endpoint only forwards the validated operator intent.
 */
const reference = z.string().uuid();
const recoveryRequest = z.object({
  paymentId: z.string().regex(/^pay_[A-Za-z0-9]+$/),
  action: z.enum(['settle', 'refund']),
  reason: z.string().trim().min(1).max(500),
}).strict();
const settledResult = z.object({
  kind: z.literal('settled'), operationId: reference, settlementId: reference, quoteId: reference,
  subscriptionId: reference, paymentId: z.string().min(1), purpose: z.string().min(1),
  recoveredOrder: z.boolean(), replayed: z.boolean().optional(),
}).passthrough();
const alreadySettledResult = z.object({
  kind: z.literal('already_settled'), settlementId: reference, quoteId: reference,
  subscriptionId: reference, paymentId: z.string().min(1),
}).passthrough();
const refundedResult = z.object({
  kind: z.literal('refunded'), operationId: reference, refundId: z.string().min(1),
  paymentId: z.string().min(1), amountMinor: z.number().int().positive(), currency: z.string().length(3),
  replayed: z.boolean().optional(),
}).passthrough();
const ownerFailure = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('forbidden') }).strict(),
  z.object({ kind: z.literal('invalid') }).strict(),
  z.object({ kind: z.literal('rejected'), reason: z.string().min(1) }).strict(),
]);

export const onRequestPost = subscriptionConsumerEndpoint('POST', async context => {
  if (!context.roles?.includes('super_admin')) return subscriptionFailure(403);
  const parsed = recoveryRequest.safeParse(await context.request.json().catch(() => null));
  if (!parsed.success) return subscriptionFailure(400);
  const { paymentId, action, reason } = parsed.data;
  const raw = action === 'settle'
    ? await context.env.SSO_SERVICE!.recoverCapturedCommercePayment(context.token, context.productId, { paymentId, reason })
    : await context.env.SSO_SERVICE!.refundCapturedCommercePayment(context.token, context.productId, { paymentId, reason });
  const failure = ownerFailure.safeParse(raw);
  if (failure.success) return subscriptionFailure(failure.data.kind === 'forbidden' ? 403 : failure.data.kind === 'invalid' ? 400 : 409);
  const result = action === 'settle'
    ? (settledResult.safeParse(raw).success ? raw : alreadySettledResult.safeParse(raw).success ? raw : null)
    : (refundedResult.safeParse(raw).success ? raw : null);
  if (!result) return subscriptionFailure(503);
  return Response.json(result, { headers: subscriptionResponseHeaders });
});
