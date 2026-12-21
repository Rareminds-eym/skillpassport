import type { VerifiedAuthUser } from '@rareminds-eym/auth-core';
import type { AuthenticatedPagesContext, PagesEnv } from '../lib/types';
import type { EmbeddingWorkerRpc } from '../lib/rpc-types';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Assert<T extends true> = T;
export type RequestContract = Assert<Equal<AuthenticatedPagesContext['request'], Request>>;
export type EnvironmentContract = Assert<Equal<AuthenticatedPagesContext['env'], PagesEnv>>;
export type IdentityContract = Assert<Equal<AuthenticatedPagesContext['data']['user'], VerifiedAuthUser>>;
export function exerciseEmbeddingContract(service: EmbeddingWorkerRpc): void {
  service.embedText('synthetic text');
  service.embedTexts?.(['synthetic text']);
  // @ts-expect-error Service bindings expose declared RPC methods only.
  service.undeclaredMethod();
}
export function exerciseContext(context: AuthenticatedPagesContext): void {
  context.request.headers.get('Authorization');
  context.env.SUPABASE_URL?.trim();
  context.data.user.sub.toLowerCase();
  context.waitUntil(Promise.resolve());
  // @ts-expect-error A Pages request is not an arbitrary object.
  context.request = {};
  // @ts-expect-error Identity comes from the verifier, not an untyped payload.
  context.data.user = { sub: 'synthetic-user' };
}
