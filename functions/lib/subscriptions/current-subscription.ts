import { SKILLPASSPORT_PRODUCT_ID } from '../subscription-config';
import { z } from 'zod';
import { getAuthInstance } from '../auth';
import { createLogger } from '../logger';
import { getAuthToken } from '../supabase';
import type { PagesFunction, PagesEnv } from '../types';
import { catalogInventoryDatabase } from './catalog-inventory';
import { readApplicationPlanProjection } from './publication';
import { atSubscriptionReadStage, readThroughSubscription, SubscriptionReadDenied, SubscriptionReadFailure,
  type SubscriptionReadResource, type SubscriptionReadScope } from './read-cache';

const reference = z.string().uuid().transform(value => value.toLowerCase());
const time = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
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
const pool = z.object({ key: z.string().min(1), featureKey: z.string().min(1),
  recipient: z.enum(['subscriber', 'organization', 'managed_learner']), audiences: z.array(z.string().min(1)).min(1) }).strict();
export const currentSubscriptionSchema = z.object({ schemaVersion: z.literal(1), actorId: reference,
  state: subscriptionStateSchema, access: z.enum(['full', 'restricted', 'read_only', 'suspended']),
  audience: z.string().min(1), activatedAt: time, subscriptionEndsAt: time.nullable(), pools: z.array(pool),
}).strict().superRefine((value, context) => {
  if ((value.state.periodEndsAt !== null && value.state.periodStartsAt >= value.state.periodEndsAt) || value.activatedAt > value.state.periodStartsAt
    || (value.state.downgradedAt != null && value.state.downgradedAt < value.activatedAt)
    || (value.state.periodEndsAt === null ? value.subscriptionEndsAt !== null : value.subscriptionEndsAt === null || value.subscriptionEndsAt < value.state.periodEndsAt) || value.pools.some(p => !p.audiences.includes(value.audience))
    || new Set(value.pools.map(p => p.key)).size !== value.pools.length) context.addIssue({ code: z.ZodIssueCode.custom, message: 'Inconsistent subscription binding' });
});
export const subscriptionResponseHeaders = { 'Cache-Control': 'private, no-store' };
export const subscriptionFailure = (status: number) => Response.json(
  { error: status === 503 ? 'Subscription service unavailable' : 'Subscription request denied' },
  { status, headers: subscriptionResponseHeaders });

export interface ConsumerContext extends SubscriptionReadScope { env: PagesEnv; request: Request; token: string; actorId: string; organizationId: string | null; productId: string }
/** Existing signed authentication, followed by owner authorization in every domain RPC. No self-heal. */
export function subscriptionConsumerEndpoint(method: 'GET' | 'POST',
  handler: (context: ConsumerContext) => Promise<Response>, readResource?: SubscriptionReadResource): PagesFunction {
  return async context => {
    const unavailable = (stage: string) => {
      if (readResource) {
        const ray = context.request.headers.get('cf-ray');
        createLogger('subscription-read', context.env.ENVIRONMENT).error('subscription_read_unavailable', undefined, {
          resource: readResource, stage, status: 503,
          ...(/^[a-f0-9]{16}-[a-z]{3}$/i.test(ray ?? '') ? { ray } : {}),
        });
      }
      return subscriptionFailure(503);
    };
    try {
      if (context.request.method !== method) return subscriptionFailure(405);
      const token = getAuthToken(context.request);
      if (!token) return subscriptionFailure(401);
      const auth = getAuthInstance(context.env as unknown as Record<string, unknown>);
      const response = await auth.authenticate(async (_request, verified) => {
        const identity = z.object({ sub: reference, is_email_verified: z.literal(true),
          membership_status: z.literal('active'), user_metadata: z.record(z.unknown()).nullish() }).passthrough().safeParse(verified.user);
        if (!identity.success || identity.data.user_metadata?.must_change_password === true) return subscriptionFailure(403);
        if (!context.env.SSO_SERVICE) return unavailable('owner-binding');
        const roles = z.array(z.string().min(1)).optional().safeParse(identity.data.roles);
        const organizationId = reference.nullish().safeParse(identity.data.org_id);
        if (!roles.success || !organizationId.success) return unavailable('identity-scope');
        try {
          return await handler({ env: context.env, request: context.request, token, actorId: identity.data.sub,
            organizationId: organizationId.data ?? null, productId: reference.parse(SKILLPASSPORT_PRODUCT_ID), roles: roles.data });
        } catch (error) {
          if (error instanceof SubscriptionReadDenied) return subscriptionFailure(403);
          const stage = error instanceof SubscriptionReadFailure ? error.stage : 'handler';
          createLogger('subscription-read', context.env.ENVIRONMENT).error('subscription_unavailable', error instanceof Error ? error : undefined, { stage, status: 503 });
          return unavailable(stage);
        }
      })(context.request);
      const result = new Response(response.body, response);
      result.headers.set('Cache-Control', 'private, no-store');
      return result;
    } catch { return unavailable('authentication'); }
  };
}

export const currentSubscriptionEndpoint = subscriptionConsumerEndpoint('GET', async context => {
  const params = [...new URL(context.request.url).searchParams];
  if (params.length !== 1 || params[0][0] !== 'subscriptionId') return subscriptionFailure(400);
  const parsed = reference.safeParse(params[0][1]);
  if (!parsed.success) return subscriptionFailure(400);
  const subscriptionId = parsed.data;
  const database = catalogInventoryDatabase(context.env);
  const current = await readCurrentSubscriptionOwner(database, context, subscriptionId);
  const draft = await atSubscriptionReadStage('projection', async () => {
    const stored = await readApplicationPlanProjection(database, current.state.planId, current.state.revisionId, context.productId);
    const { draft, includedCredits } = stored.projection.bundle;
    if (!draft.audiences.includes(current.audience)
      || current.pools.some(p => !includedCredits.rules.some(r => r.poolKey === p.key && r.featureKey === p.featureKey
        && r.recipient === p.recipient && r.audiences.includes(current.audience)))) throw new Error('Owner projection scope differs');
    return draft;
  });
  return Response.json({ ...current, plan: { ...draft.plan, name: draft.name, revisionNumber: draft.revisionNumber },
    features: draft.features }, { headers: subscriptionResponseHeaders });
}, 'current');

/** Shared by the current-view endpoint and the existing active-subscription gateway. */
export async function readCurrentSubscriptionOwner(database: import('@supabase/supabase-js').SupabaseClient,
  context: ConsumerContext, subscriptionId: string) {
  const id = reference.parse(subscriptionId);
  return readThroughSubscription(database, context, 'current', { subscriptionId: id }, async () => {
    const raw = await context.env.SSO_SERVICE!.getCurrentSubscriptionExecution(context.token, id, context.productId);
    if (z.object({ kind: z.literal('forbidden') }).strict().safeParse(raw).success) throw new SubscriptionReadDenied();
    return raw;
  }, raw => {
    const current = currentSubscriptionSchema.parse(raw);
    if (current.actorId !== context.actorId || current.state.id !== id || current.state.productId !== context.productId
      || (current.state.subject.kind === 'user' ? current.state.subject.id !== context.actorId : current.state.subject.id !== context.organizationId)) {
      throw new Error('Owner scope differs');
    }
    return current;
  }, (current, cachedAt) => {
    // Never carry a snapshot across a known time transition. Transitional grace access
    // is re-read because the owner response does not include its policy deadline.
    if (current.state.status === 'grace_period') return false;
    return [current.state.periodEndsAt, current.state.trialEndsAt, current.subscriptionEndsAt,
      current.state.scheduledChange?.effectiveAt].every(at => at == null || at <= cachedAt || at > Date.now());
  });
}
