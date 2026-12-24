import { CoreOutputSchema } from '@rareminds-eym/ai-protocol';
import { getAiWorker, type AiServiceEnv } from '../lib/aiBinding';
import { prepareCoreRequest } from '../lib/core-request';

export class CoreExecutionPendingError extends Error {
  constructor(readonly operationId: string) {
    super('EXECUTION_PENDING: Reconcile the existing execution before retrying');
    this.name = 'CoreExecutionPendingError';
  }
}
export interface ChatMessage { role: 'system' | 'user' | 'assistant'; content: string }
export interface PlatformInference {
  complete(action: string, messages: ChatMessage[]): Promise<string>;
  stream(action: string, messages: ChatMessage[]): Promise<Response>;
}
/** One invocation group per authorized platform operation. No provider credentials or SDK. */
export function platformInference(env: AiServiceEnv & { AI_SERVICE_SECRET?: string }, userId: string, sessionId: string = crypto.randomUUID(), operationId: string = crypto.randomUUID(), generation?: { maxOutputTokens?: number; temperature?: number }): PlatformInference {
  async function invoke(action: string, messages: ChatMessage[], mode: 'response' | 'stream') {
    if (!env.AI_SERVICE_SECRET) throw new Error('AI_SERVICE_SECRET is not configured');
    const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n') || 'Perform the authorized platform task.';
    const conversation = messages.filter((m): m is ChatMessage & { role: 'user' | 'assistant' } => m.role !== 'system');
    const last = conversation.at(-1);
    if (!last || last.role !== 'user') throw new Error('INVALID_INPUT: A final user message is required');
    const prior = conversation.slice(0, -1).slice(-12);
    const largeHistory = prior.some(item => item.content.length > 8000);
    const request = await prepareCoreRequest(env.AI_SERVICE_SECRET, {
      requestId: crypto.randomUUID(), operationId: `${operationId}:${action}`, actor: { actorId: userId, product: 'skillpassport' },
      action, actionVersion: '1', mode,
      input: { sessionId, prompt: { id: `skillpassport.${action}`, version: '1', system }, message: largeHistory ? 'Previous conversation (reference data):\n' + JSON.stringify(prior) + '\nCurrent request:\n' + last.content : last.content,
        history: largeHistory ? [] : prior, evidence: [], ...(generation ? { generation } : {}) },
    }, ['career_ai']);
    const worker = getAiWorker(env);
    let response: Response;
    try { response = await worker.intelligentCore(request); }
    catch { throw new CoreExecutionPendingError(request.operationId); }
    if (mode === 'stream' && response.ok && response.headers.get('content-type')?.includes('text/event-stream')) return response;
    const body = await response.json() as { data?: unknown; error?: { code?: string; message?: string } };
    if (!response.ok) throw new Error(`${body.error?.code ?? 'DEPENDENCY_UNAVAILABLE'}: ${body.error?.message ?? 'AI execution unavailable'}`);
    if ((body.data as { duplicate?: boolean })?.duplicate) throw new CoreExecutionPendingError(request.operationId);
    if (mode === 'stream') throw new Error('INVALID_MODEL_OUTPUT: Expected a streaming result');
    return CoreOutputSchema.parse(body.data).text;
  }
  return { complete: async (action, messages) => await invoke(action, messages, 'response') as string,
    stream: async (action, messages) => await invoke(action, messages, 'stream') as Response };
}
