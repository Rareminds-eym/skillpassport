import { SyncService, type SyncResult } from './sync-service';
import { verifyWebhookSecret } from './sync-auth';
import { apiSuccess, apiError } from './response';
import type { PagesEnv } from './types';

export async function handleSyncRequest(
  context: { request: Request; env: PagesEnv },
  handlers: Record<string, (service: SyncService, data: unknown) => Promise<SyncResult>>
): Promise<Response> {
  // Service-to-service gate: only callers holding INTERNAL_WEBHOOK_SECRET
  // may mutate the app DB through these routes.
  const auth = await verifyWebhookSecret(context.request, context.env.INTERNAL_WEBHOOK_SECRET);
  if (!auth.ok) {
    return apiError(auth.status, 'UNAUTHORIZED', auth.message, context.request);
  }

  let body: unknown;
  try {
    body = await context.request.json();
  } catch {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON body', context.request);
  }
  if (typeof body !== 'object' || body === null) {
    return apiError(400, 'VALIDATION_ERROR', 'Body must be a JSON object', context.request);
  }
  const { action, data } = body as { action?: string; data?: unknown };
  if (!action) return apiError(400, 'VALIDATION_ERROR', 'action is required', context.request);
  const handler = handlers[action];
  if (!handler) return apiError(400, 'VALIDATION_ERROR', `Unknown action: ${action}`, context.request);

  let service: SyncService;
  try {
    service = new SyncService(context.env);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[sync-handler] Failed to create SyncService:', message);
    return apiError(500, 'INTERNAL_ERROR', 'Sync service initialization failed', context.request);
  }

  try {
    const result = await handler(service, data);
    if (!result.success) {
      // Transport contract: NOT_FOUND -> 404 and DB_ERROR -> 503 are both
      // retried by the consumer (any non-400 status); every other returned
      // failure -> 400 (acked). DB_ERROR must not collapse to 400: acking a
      // transient database failure would drop the event permanently
      // (email-verification sync depends on retry-and-replay here).
      const status = result.errorCode === 'NOT_FOUND' ? 404
        : result.errorCode === 'DB_ERROR' ? 503 : 400;
      return apiError(status, result.errorCode ?? 'UNKNOWN', result.error, context.request);
    }
    return apiSuccess(result, context.request);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const stack = err instanceof Error ? err.stack : undefined;
    console.error('[sync-handler] Handler error:', message, stack);
    return apiError(500, 'INTERNAL_ERROR', 'Sync handler failed', context.request);
  }
}
