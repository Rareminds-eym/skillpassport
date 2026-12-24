/**
 * Generate Field Keywords Handler - domain keywords via the AI worker (RPC cutover).
 *
 * Cut over 2026-09-12: the direct-OpenRouter implementation was replaced by
 * Intelligent Core's career.keywords action. Guards, rate limiting
 * and the response shape are preserved exactly; the worker returns a typed
 * `string[]` which this adapter rejoins to the legacy comma string.
 *
 * Migrated from: cloudflare-workers/career-api/src/index.ts (handleGenerateFieldKeywords)
 */

import { apiSuccess, apiError } from '../../../lib/response';
import { CLOUDFLARE_MODELS } from '../../shared/ai-config';
import { checkRateLimit } from '../utils/rate-limit';
import { KeywordsInputSchema, KeywordsOutputSchema } from '@rareminds-eym/ai-protocol';
import { platformInference } from '../../ai/platform/inference';
import { buildKeywordsMessages } from '../../ai/platform/prompts/keywords-v1';
import { rpcErrorToHttpStatus } from '../../ai/lib/aiBinding';


export interface KeywordsPorts {
  checkRateLimit?: (userId: string, env: Record<string, string>) => Promise<boolean>;
  callWorker?: (args: {
    env: Record<string, unknown>;
    userId: string;
    field: string;
  }) => Promise<{ ok: true; keywords: string[] } | { ok: false; code: string; message: string }>;
}

export async function handleGenerateFieldKeywords(
  request: Request,
  env: Record<string, string>,
  userId: string,
  ports: KeywordsPorts = {},
): Promise<Response> {
  if (request.method !== 'POST') {
    return apiError(405, 'ERROR', 'Method not allowed', request);
  }

  // Security: Rate limiting to prevent API abuse
  const allowed = ports.checkRateLimit
    ? await ports.checkRateLimit(userId, env)
    : await checkRateLimit(userId, env);
  if (!allowed) {
    return apiError(429, 'ERROR', 'Rate limit exceeded. Please try again later.', request);
  }

  let body: { field: string };
  try {
    body = (await request.json()) as { field: string };
  } catch {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON', request);
  }

  const { field } = body;

  if (!field || typeof field !== 'string' || field.trim().length === 0) {
    return apiError(400, 'VALIDATION_ERROR', 'Field is required', request);
  }

  const fieldTrimmed = field.trim();
  if (!KeywordsInputSchema.safeParse({ field: fieldTrimmed }).success) {
    return apiError(400, 'VALIDATION_ERROR', 'Field must be between 1 and 256 characters', request);
  }

  try {
    console.log(`[Field Keywords] Generating for: "${fieldTrimmed}"`);

    const result = ports.callWorker
      ? await ports.callWorker({ env: env as unknown as Record<string, unknown>, userId, field: fieldTrimmed })
      : await callKeywordsWorker(env, userId, fieldTrimmed);

    if (!result.ok) {
      const status = rpcErrorToHttpStatus(new Error(`${result.code}: ${result.message}`));
      return apiError(status, result.code, result.message.slice(0, 500), request);
    }

    const keywords = result.keywords.join(', ');
    console.log(`[Field Keywords] ✓ Generated for "${fieldTrimmed}": ${keywords}`);

    return apiSuccess(
      {
        field: fieldTrimmed,
        keywords,
        source: 'ai',
        model: CLOUDFLARE_MODELS[0],
      },
      request,
    );
  } catch (error) {
    console.error(`[Field Keywords] Error for "${fieldTrimmed}":`, error);
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('binding is not configured') || message.includes('AI_SERVICE_SECRET')) {
      return apiError(503, 'DEPENDENCY_UNAVAILABLE', 'AI service not configured', request);
    }
    return apiError(500, 'INTERNAL_ERROR', message.slice(0, 500), request);
  }
}

async function callKeywordsWorker(
  env: Record<string, string>,
  userId: string,
  field: string,
): Promise<{ ok: true; keywords: string[] } | { ok: false; code: string; message: string }> {
  const text = await platformInference(env, userId).complete('career.keywords', buildKeywordsMessages(field));
  const keywords = text.split(/[\n,]/).map(part => part.replace(/^([-*?]\s+|\d+[.)]\s+)/, '').trim()).filter(Boolean).slice(0, 300);
  const parsed = KeywordsOutputSchema.safeParse({ keywords });
  if (!parsed.success || !parsed.data.keywords.length) return { ok: false, code: 'INVALID_MODEL_OUTPUT', message: 'Invalid keywords output' };
  return { ok: true, keywords: parsed.data.keywords };
}
