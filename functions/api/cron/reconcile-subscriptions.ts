// @public-endpoint: Internal cron invoked by the SSO worker scheduled handler; gated by X-Cron-Secret. FLAG: fail-open if CRON_SECRET is unset (RBAC guard-matrix, task 11.1/11.4; CC-2)
/**
 * Reconcile endpoint (retired shadow writers).
 *
 * POST /api/cron/reconcile-subscriptions
 *
 * subscription_cache / plans_cache / feature_keys_cache are no longer maintained:
 * Gen2 live reads are authoritative. This endpoint now only reconciles the
 * read-only `public.roles` shadow from the sso-worker. The subscription/plan/
 * feature-key sync steps are retired and report zero counts.
 *
 * Protected by a shared cron secret — not accessible to end users.
 */

import { createLogger } from '../../lib/logger';
import { apiError, apiSuccess } from '../../lib/response';
import { getServiceClient } from '../../lib/supabase';
import { syncRolesShadow } from '../../lib/sync-shadow';

const logger = createLogger('reconcile');

interface ReconcileEnv {
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  SSO_SERVICE: Fetcher;
  CRON_SECRET?: string;
}

export async function onRequestPost(context: { request: Request; env: ReconcileEnv }): Promise<Response> {
  const { env, request } = context;

  // Validate cron secret
  const cronSecret = request.headers.get('X-Cron-Secret');
  if (!env.CRON_SECRET || cronSecret !== env.CRON_SECRET) {
    return apiError(401, 'UNAUTHORIZED', 'Unauthorized', request);
  }

  // Gated by cron-reconcile-heal flag (Flagship or env HEAL_MODE)
  const { isHealEnabled } = await import('../../lib/healConfig');
  if (!await isHealEnabled(env as unknown as Record<string, unknown>, 'cron-reconcile-heal')) {
    logger.info('heal_metric', { metric: 'reconcile_run', status: 'heal_disabled', flag: 'cron-reconcile-heal' } as any);
    return apiSuccess({ subscriptions_checked: 0, subscriptions_synced: 0, plans_synced: 0, roles_synced: 0, roles_deleted: 0, errors: ['heal_disabled: cron-reconcile-heal flag is disabled'] }, request);
  }

  const supabase = getServiceClient(env);
  const results = {
    subscriptions_checked: 0,
    subscriptions_synced: 0,
    plans_synced: 0,
    roles_synced: 0,
    roles_deleted: 0,
    feature_keys_synced: 0,
    errors: [] as string[],
  };

  try {
    // Roles shadow only; subscription/plan/feature-key shadows are retired.
    try {
      const rolesResult = await syncRolesShadow(supabase, env);
      results.roles_synced = rolesResult.synced;
      results.roles_deleted = rolesResult.deleted;
      if (rolesResult.error) {
        results.errors.push(`Roles sync: ${rolesResult.error}`);
      }
    } catch (rolesErr: any) {
      // Defensive: syncRolesShadow is already fail-soft, but never let a roles
      // hiccup abort the reconcile.
      results.errors.push(`Roles sync failed: ${rolesErr.message}`);
    }

    logger.info('Reconcile completed', { results });
    logger.info('heal_metric', { metric: 'reconcile_run', ...results } as any);

    return apiSuccess(results, request);
  } catch (error: any) {
    logger.error('Reconcile fatal error', { error: (error as Error).message });
    return apiError(500, 'INTERNAL_ERROR', error.message, request);
  }
}
