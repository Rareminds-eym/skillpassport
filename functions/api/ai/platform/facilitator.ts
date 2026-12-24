import { platformInference, type ChatMessage } from './inference';
import type { AiServiceEnv } from '../lib/aiBinding';

export interface FacilitatorCall { messages: Array<{ role: string; content: string }>; stream?: boolean; max_tokens?: number; temperature?: number }
/** Platform compatibility adapter: the core owns inference; teaching owns its existing event/parser contract. */
export function facilitatorProvider(env: AiServiceEnv & { AI_SERVICE_SECRET?: string }, userId: string) {
  const groupId = crypto.randomUUID();
  let sequence = 0;
  return async (action: string, input: FacilitatorCall, signal?: AbortSignal): Promise<Response> => {
    signal?.throwIfAborted();
    const messages: ChatMessage[] = input.messages.map(item => {
      const role = item.role;
      if (role !== 'user' && role !== 'assistant' && role !== 'system') throw new Error('INVALID_INPUT: Invalid conversation role');
      return { role, content: item.content };
    });
    const inference = platformInference(env, userId, groupId, `${groupId}:${++sequence}`, { ...(input.max_tokens ? { maxOutputTokens: input.max_tokens } : {}), ...(input.temperature !== undefined ? { temperature: input.temperature } : {}) });
    if (!input.stream) {
      const text = await inference.complete(action, messages);
      signal?.throwIfAborted();
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: text } }] });
    }
    const response = await inference.stream(action, messages);
    if (!response.body) throw new Error('INVALID_MODEL_OUTPUT: No core stream');
    const reader = response.body.getReader(); const decoder = new TextDecoder(); const encoder = new TextEncoder();
    let buffer = ''; let terminal = false;
    const abort = () => { void reader.cancel(); };
    signal?.addEventListener('abort', abort, { once: true });
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          for (;;) {
          signal?.throwIfAborted();
          let emitted = false;
          const { done, value } = await reader.read();
          buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
          const lines = buffer.split('\n'); buffer = lines.pop() ?? '';
          if (done && buffer.trim()) { lines.push(buffer); buffer = ''; }
          for (const line of lines) {
            if (!line.startsWith('data:')) continue;
            const event = JSON.parse(line.slice(5).trim());
            if (event.type === 'delta') { emitted = true; controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: event.text } }] })}\n\n`)); }
            if (event.type === 'failed') {
              if (event.error?.code === 'PARTIAL_MODEL_OUTPUT' && event.error?.message === 'MODEL_OUTPUT_LIMIT') {
                terminal = true;
                controller.enqueue(encoder.encode('data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n'));
                signal?.removeEventListener('abort', abort); await reader.cancel(); controller.close(); return;
              }
              if (['AI_CREDITS_EXHAUSTED','AI_CREDITS_PENDING','AI_REQUEST_IN_PROGRESS'].includes(event.error?.code)) {
                throw new Error(event.error.code === 'AI_CREDITS_EXHAUSTED' ? 'AI credits are exhausted or reserved by pending requests.'
                  : 'AI credit settlement is pending. Check your balance before retrying.');
              }
              if (event.error?.code === 'DOWNSTREAM_TIMEOUT') {
                throw new Error('DOWNSTREAM_TIMEOUT: The AI response timed out. Check the saved conversation before trying again.');
              }
              const message = typeof event.error?.message === 'string' &&
                /^(OpenRouter rejected the request \([1-5]\d{2}\)|OpenRouter API key is not configured|OpenRouter request failed; reconcile execution before retrying|OpenRouter reported a generation failure|Provider returned no stream|Empty provider response|Stream ended without completion|Provider did not complete the response)$/.test(event.error.message)
                ? event.error.message : 'AI execution failed; reconcile before retrying';
              const requestId = typeof event.error?.requestId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(event.error.requestId)
                ? ` (request ${event.error.requestId})` : '';
              throw new Error(`${message}${requestId}`);
            }
            if (event.type === 'completed') {
              terminal = true;
              controller.enqueue(encoder.encode('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
              signal?.removeEventListener('abort', abort); await reader.cancel(); controller.close(); return;
            }
          }
          if (done && !terminal) throw new Error('AI stream ended without completion');
          if (emitted) return;
          }
        } catch (error) { signal?.removeEventListener('abort', abort); await reader.cancel().catch(() => undefined); controller.error(error); }
      },
      async cancel() { signal?.removeEventListener('abort', abort); await reader.cancel(); },
    });
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' } });
  };
}
