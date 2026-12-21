import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';

export class SubscriptionReadDenied extends Error {}
export type SubscriptionReadResource = 'catalog' | 'discovery' | 'current';
type SubscriptionReadStage = 'cache-read' | 'cache-envelope' | 'cache-payload' | 'cache-write' | 'cache-generation'
  | 'owner-read' | 'owner-payload' | 'feature-inventory' | 'projection';

export class SubscriptionReadFailure extends Error {
  constructor(readonly stage: SubscriptionReadStage, message: string, cause?: unknown) {
    super(message, { cause });
  }
}

/** Preserve expected denials and the innermost stage without logging provider errors. */
export async function atSubscriptionReadStage<T>(stage: SubscriptionReadStage, read: () => T | PromiseLike<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof SubscriptionReadDenied || error instanceof SubscriptionReadFailure) throw error;
    throw new SubscriptionReadFailure(stage, error instanceof Error ? error.message : 'Subscription read failed', error);
  }
}

export interface SubscriptionReadScope {
  actorId: string;
  organizationId: string | null;
  productId: string;
  roles?: readonly string[];
}
const reference = z.string().uuid();

/**
 * Live owner reads only (WS3: subscription_read_cache retired). The scope is
 * still validated so malformed identities fail before any owner call, and the
 * stage wrapping/denial preservation for callers is unchanged. The `current`
 * freshness predicate and cache-related stages remain in the type for caller
 * compatibility but are no longer consulted.
 */
export async function readThroughSubscription<T>(_database: SupabaseClient, scope: SubscriptionReadScope,
  _resource: SubscriptionReadResource, _input: unknown,
  load: () => Promise<unknown>, validate: (value: unknown) => T,
  _current?: (value: T, cachedAt: number) => boolean,
): Promise<T> {
  reference.parse(scope.productId);
  reference.parse(scope.actorId);
  reference.nullable().parse(scope.organizationId);
  const raw = await atSubscriptionReadStage('owner-read', load);
  return atSubscriptionReadStage('owner-payload', () => validate(raw));
}

/** Reads are live now; there is no cache to invalidate around writes. */
export async function withSubscriptionReadInvalidation<T>(_database: SupabaseClient, _productId: string, execute: () => Promise<T>, _actorId?: string): Promise<T> {
  return execute();
}
