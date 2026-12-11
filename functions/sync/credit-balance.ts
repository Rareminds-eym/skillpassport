import type { PagesFunction, PagesEnv } from '../lib/types';
import { apiError } from '../lib/response';

/** Explicit tombstone: older SSO deployments must not mistake an SPA for an acknowledgement. */
export const onRequestPost: PagesFunction<PagesEnv> = (ctx) =>
  apiError(410, 'ENDPOINT_RETIRED', 'Credit balances are read directly from SSO', ctx.request);
