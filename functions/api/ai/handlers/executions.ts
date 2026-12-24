/**
 * AI execution status/cancel handlers (dormant — no callers yet).
 *
 * Ownership-protected adapters over the worker `getExecutionStatus` /
 * `cancelExecution` RPCs. Pages authenticates (route wrapper), checks the
 * `career_ai` entitlement BEFORE minting, then mints a short-lived
 * action-bound assertion (`execution.status` / `execution.cancel`). The
 * worker re-enforces owner + entitlement; a Pages 403 here simply avoids
 * a doomed worker call.
 *
 * First caller (analysis polling UI) is a separately gated cutover.
 */

import { apiSuccess, apiError } from '../../../lib/response';
import { requireSubscriptionAccess } from '../../../shared/lib/subscription-access';
import type { PagesEnv } from '../../../lib/types';
import type { ExecutionStatus } from '@rareminds-eym/ai-protocol';
import {
  getAiWorker,
  rpcErrorToHttpStatus,
  type AiServiceEnv,
} from '../lib/aiBinding';
import { prepareCoreControlRequest } from '../lib/core-request';

const EXECUTION_ID_MAX = 128;

export interface ExecutionPorts {
  /** Fail-closed entitlement predicate. Defaults to the live `career_ai` check. */
  checkEntitlement?: (userId: string) => Promise<boolean>;
}

interface ExecutionEnv extends AiServiceEnv {
  AI_SERVICE_SECRET?: string;
  [key: string]: unknown;
}

function invalidId(request: Request): Response {
  return apiError(400, 'VALIDATION_ERROR', 'Valid execution id is required', request);
}

async function entitled(
  request: Request,
  env: ExecutionEnv,
  userId: string,
  ports: ExecutionPorts,
): Promise<boolean | Response> {
  if (ports.checkEntitlement) return ports.checkEntitlement(userId);
  const access = await requireSubscriptionAccess({ env: env as unknown as PagesEnv, request,
    actorId: userId, subject: { kind: 'user', id: userId }, mode: 'read', feature: { key: 'career_ai' } });
  return access instanceof Response ? access : true;
}

function failure(request: Request, error: unknown): Response {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes('binding is not configured')) {
    return apiError(503, 'DEPENDENCY_UNAVAILABLE', 'AI service not configured', request);
  }
  if (message.includes('AI_SERVICE_SECRET')) {
    return apiError(500, 'INTERNAL_ERROR', 'AI service not configured', request);
  }
  const status = rpcErrorToHttpStatus(error);
  const code = message.split(':')[0] || 'INTERNAL_ERROR';
  return apiError(status, code, message.slice(0, 500), request);
}

async function callWorker(
  request: Request,
  env: ExecutionEnv,
  userId: string,
  executionId: string,
  mode: 'status' | 'cancel',
  ports: ExecutionPorts,
): Promise<Response> {
  if (!executionId || typeof executionId !== 'string' || executionId.length > EXECUTION_ID_MAX) {
    return invalidId(request);
  }
  try {
    const access = await entitled(request, env, userId, ports);
    if (access instanceof Response) return access;
    if (!access) {
      return apiError(403, 'FEATURE_ACCESS_DENIED', 'Career AI requires an active subscription or Career AI add-on.', request);
    }
    // Binding check first: an unwired environment reports 503 even when the
    // secret is also absent (deterministic local-dev diagnosis).
    const worker = getAiWorker(env);
    if (!env.AI_SERVICE_SECRET) throw new Error('AI_SERVICE_SECRET is not configured');
    const signed = await prepareCoreControlRequest(env.AI_SERVICE_SECRET, {
      requestId: crypto.randomUUID(), operationId: crypto.randomUUID(),
      actor: { actorId: userId, product: 'skillpassport' },
      action: mode === 'status' ? 'execution.status' : 'execution.cancel', input: { executionId },
    });
    const result = mode === 'status' ? await worker.getExecutionStatus(signed) : await worker.cancelExecution(signed);
    if (!result.ok) return failure(request, new Error(`${result.error.code}: ${result.error.message}`));
    const data = result.data as ExecutionStatus;
    return apiSuccess(data, request);
  } catch (error) {
    return failure(request, error);
  }
}

export async function handleGetExecutionStatus(
  request: Request,
  env: ExecutionEnv,
  userId: string,
  executionId: string,
  ports: ExecutionPorts = {},
): Promise<Response> {
  return callWorker(request, env, userId, executionId, 'status', ports);
}

export async function handleCancelExecution(
  request: Request,
  env: ExecutionEnv,
  userId: string,
  executionId: string,
  ports: ExecutionPorts = {},
): Promise<Response> {
  return callWorker(request, env, userId, executionId, 'cancel', ports);
}
