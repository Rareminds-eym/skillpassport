import { z } from 'zod';

// Leaf schemas with no intra-package imports. Kept separate from
// current-subscription.ts because that module sits on an import cycle
// (current-subscription -> auth -> admin-gate -> subscription-access ->
// subscriptions/action -> current-subscription): evaluating
// subscriptionActionContextSchema while current-subscription is still
// initializing captured an uninitialized subscriptionStateSchema (undefined
// shape entry -> Zod _parse crash). action.ts imports the state schema from
// here so initialization order cannot matter.

export const reference = z.string().uuid().transform(value => value.toLowerCase());
export const time = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const revision = { planId: reference, revisionId: reference, productId: reference };
export const subscriptionStateSchema = z.object({ ...revision, id: reference,
  subject: z.object({ kind: z.enum(['user', 'organization']), id: reference }).strict(),
  version: time.min(1), status: z.enum(['active', 'pending', 'paused', 'cancelled', 'expired', 'grace_period']),
  periodStartsAt: time, periodEndsAt: time.nullable(), validity: z.literal('perpetual').optional(), trialEndsAt: time.nullable(), renewalEnabled: z.boolean(),
  cancelledAt: time.nullable(), paymentFailedAt: time.nullable(),
  downgradedAt: time.nullable().optional(),
  scheduledChange: z.object({ ...revision, effectiveAt: time }).strict().nullable(),
}).strict().refine(state => (state.periodEndsAt === null) === (state.validity === 'perpetual')
  && (state.periodEndsAt !== null || (!state.renewalEnabled && state.trialEndsAt === null && state.paymentFailedAt === null
    && state.scheduledChange === null && state.status !== 'expired' && state.status !== 'grace_period')), 'Invalid perpetual state');
