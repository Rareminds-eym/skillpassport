/**
 * Request-scoped AI Worker binding shared by platform adapters.
 *
 * Typed access to ai-worker (deployed as `ai-api`) via Cloudflare Service
 * Binding RPC. Mirrors the embedding-worker binding pattern:
 * per-request accessor, CODE-prefixed error mapping, no cached clients.
 *
 * Intelligent Core accepts platform-owned prompts under trusted action policies.
 */

import type { AiError, AiServiceContract } from '@rareminds-eym/ai-protocol';

export type AiServiceBinding = Pick<AiServiceContract, 'intelligentCore' | 'getExecutionStatus' | 'cancelExecution'>;

export interface AiServiceEnv {
  /** Service binding to ai-worker (ai-api). Absent until wired per environment. */
  AI_SERVICE?: AiServiceBinding;
  [key: string]: unknown;
}

/**
 * Get the typed AI worker binding. Per-request only: never cache the stub
 * in a module global (request-scoped binding rule).
 */
export function getAiWorker(env: AiServiceEnv): AiServiceBinding {
  if (!env.AI_SERVICE) {
    throw new Error(
      "AI_SERVICE binding is not configured. " +
        "Add [[services]] binding AI_SERVICE service ai-api to wrangler.toml " +
        "or use --service AI_SERVICE=ai-api#AiService in local dev.",
    );
  }
  return env.AI_SERVICE;
}

/** Map a worker CODE-prefixed RPC failure to an HTTP status. */
export function rpcErrorToHttpStatus(error: unknown): number {
  const message = error instanceof Error ? error.message : String(error);
  if (message.startsWith("INVALID_INPUT:")) return 400;
  if (message.startsWith("UNAUTHORIZED:")) return 401;
  if (message.startsWith("FEATURE_ACCESS_DENIED:")) return 403;
  if (message.startsWith("RATE_LIMIT_EXCEEDED:")) return 429;
  if (message.startsWith("BUDGET_EXCEEDED:")) return 429;
  if (message.startsWith("AI_CREDITS_EXHAUSTED:")) return 429;
  if (message.startsWith("AI_REQUEST_IN_PROGRESS:")) return 429;
  if (message.startsWith("AI_CREDITS_PENDING:")) return 429;
  if (message.startsWith("IDEMPOTENCY_CONFLICT:")) return 409;
  if (message.startsWith("DEPENDENCY_UNAVAILABLE:")) return 502;
  if (message.startsWith("DOWNSTREAM_TIMEOUT:")) return 504;
  if (message.startsWith("INVALID_MODEL_OUTPUT:")) return 502;
  if (message.startsWith("PARTIAL_MODEL_OUTPUT:")) return 502;
  if (message.startsWith("INTERNAL_ERROR:")) return 500;
  if (message.includes("binding is not configured")) return 503;
  return 500;
}

export function toAiHttpError(
  error: unknown,
): { status: number; body: { success: false; error: AiError } } {
  const status = rpcErrorToHttpStatus(error);
  const message = error instanceof Error ? error.message : String(error);
  const code = message.split(":")[0] ?? "INTERNAL_ERROR";
  return {
    status,
    body: {
      success: false,
      error: {
        code: code as AiError["code"],
        message: message.slice(0, 500),
        requestId: "pages",
        // Exhaustion never resolves by retrying; busy/pending might.
        retryable: (status === 429 || status === 504) && code !== "AI_CREDITS_EXHAUSTED",
      },
    },
  };
}
