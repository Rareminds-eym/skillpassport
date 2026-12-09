import OpenAI from 'openai';
import { Stream } from 'openai/streaming';
import { careerPathRequestSchema, careerPathCompletionSchema, careerPathChunkSchema, MAX_CAREER_REQUEST_BYTES } from '../../../shared/career-path';
import { withAuth } from '../../lib/auth';
import { getCorsHeaders } from '../../lib/cors';
import { requireSubscriptionAccess } from '../../shared/lib/subscription-access';
import type { PagesEnv } from '../../lib/types';
import { apiError } from '../../lib/response';
import type { AuthenticatedPagesContext } from '../../lib/types';
import { CAREER_PATH_COMPLETION_PROFILES, API_CONFIG } from '../shared/ai-config';
import { checkRateLimit } from './utils/rate-limit';

function sanitizedStream(response: Response, client: OpenAI, abort: AbortController, finish: () => void) {
  const iterator = Stream.fromSSEResponse<unknown>(response, abort, client)[Symbol.asyncIterator]();
  const encoder = new TextEncoder();
  let cancelled = false;
  let completed = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (completed) {
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
          finish();
          await iterator.return?.();
          return;
        }
        const { done, value } = await iterator.next();
        if (cancelled) return;
        if (done) throw new Error('Provider stream ended before completion');
        const chunk = careerPathChunkSchema.parse(value);
        completed = chunk.choices.some(choice => choice.finish_reason != null);
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
      } catch {
        if (!cancelled) {
          controller.enqueue(encoder.encode('data: {"error":{"message":"Career AI stream failed"}}\n\n'));
          controller.close();
        }
        finish();
        await iterator.return?.();
      }
    },
    async cancel() {
      cancelled = true;
      finish();
      await iterator.return?.();
    },
  });
}

async function readBody(request: Request): Promise<unknown> {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let source = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_CAREER_REQUEST_BYTES) {
        await reader.cancel();
        return apiError(413, 'REQUEST_TOO_LARGE', 'Request body too large', request);
      }
      source += decoder.decode(value, { stream: true });
    }
    return JSON.parse(source + decoder.decode());
  } finally {
    reader.releaseLock();
  }
}

export const onRequestPost = withAuth(async (context: AuthenticatedPagesContext): Promise<Response> => {
  const { request, env } = context;
  const actorId = context.data?.user?.sub;
  if (!actorId) return apiError(401, 'UNAUTHORIZED', 'Authentication required', request);

  const careerAccess = await requireSubscriptionAccess({ env: env as PagesEnv, request, actorId, subject: { kind: 'user', id: actorId }, mode: 'read', feature: { key: 'career_ai' } });
  if (careerAccess instanceof Response) {
    if (careerAccess.status === 403) {
      return apiError(403, 'FEATURE_ACCESS_DENIED', 'Career AI requires an active subscription or Career AI add-on.', request);
    }
    return careerAccess;
  }

  let input: unknown;
  try {
    input = await readBody(request);
  } catch {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON body', request);
  }
  if (input instanceof Response) return input;
  const parsed = careerPathRequestSchema.safeParse(input);
  if (!parsed.success) return apiError(400, 'VALIDATION_ERROR', 'Invalid Career AI completion request', request);

  const apiKey = env.OPENROUTER_API_KEY;
  if (!apiKey?.trim()) return apiError(500, 'AI_NOT_CONFIGURED', 'AI service not configured', request);
  if (!await checkRateLimit(actorId)) return apiError(429, 'RATE_LIMITED', 'Too many requests. Please wait a moment.', request);

  const abort = new AbortController();
  const disconnect = () => abort.abort();
  request.signal.addEventListener('abort', disconnect, { once: true });
  if (request.signal.aborted) disconnect();
  const finish = () => {
    request.signal.removeEventListener('abort', disconnect);
    abort.abort();
  };
  let streaming = false;
  try {
    const client = new OpenAI({
      apiKey,
      // SDK diagnostics can contain provider payloads; errors use the safe API contract below.
      logLevel: 'off',
      // Derive the SDK root from the existing authoritative completion endpoint.
      baseURL: new URL('../', API_CONFIG.OPENROUTER.endpoint).href,
      defaultHeaders: { 'HTTP-Referer': new URL(request.url).origin, 'X-Title': 'Career Path Generator' },
    });
    const { operation, messages, stream } = parsed.data;
    const profile = CAREER_PATH_COMPLETION_PROFILES[operation];
    const response = await client.chat.completions.create({
      model: profile.model,
      messages,
      max_tokens: profile.maxTokens,
      temperature: profile.temperature,
      stream,
    }, { signal: abort.signal }).asResponse();
    const output = stream ? sanitizedStream(response, client, abort, finish)
      : JSON.stringify(careerPathCompletionSchema.parse(await response.json()));
    streaming = stream;
    return new Response(output, {
      headers: {
        ...getCorsHeaders(request.headers.get('origin')),
        'Content-Type': stream ? 'text/event-stream' : 'application/json',
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    // An upstream credential rejection is not an expired browser session.
    const status = error instanceof OpenAI.APIError && (error.status === 402 || error.status === 429) ? error.status : 502;
    return apiError(status, 'AI_PROVIDER_ERROR', 'Career AI provider request failed', request);
  } finally {
    if (!streaming) finish();
  }
});
