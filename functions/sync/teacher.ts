import type { PagesFunction, PagesEnv } from '../lib/types';
import { handleSyncRequest } from '../lib/sync-handler';

/** teacher.created from auth-sync-consumer (bulk CSV teacher import). */
export const onRequestPost: PagesFunction<PagesEnv> = (ctx) => handleSyncRequest(ctx, {
  created: (s, d) => s.syncTeacher(d),
});
