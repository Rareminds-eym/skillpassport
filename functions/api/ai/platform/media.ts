import { prepareCoreRequest } from '../lib/core-request';
import { getAiWorker, type AiServiceEnv } from '../lib/aiBinding';
import { CoreOutputSchema } from '@rareminds-eym/ai-protocol';
import type { CoreInput } from '@rareminds-eym/ai-protocol';

/** Signed speech calls; provider IDs and credentials never leave the Worker. */
export async function callCoreMedia(env: AiServiceEnv & { AI_SERVICE_SECRET?: string }, userId: string,
  media: NonNullable<CoreInput['media']>, operationId: string = crypto.randomUUID()): Promise<Response> {
  if (!env.AI_SERVICE_SECRET) throw new Error('AI_SERVICE_SECRET is not configured');
  const request = await prepareCoreRequest(env.AI_SERVICE_SECRET, { requestId: crypto.randomUUID(), operationId,
    actor: { actorId: userId, product: 'skillpassport' }, action: `facilitator.${media.kind}`, actionVersion: '1', mode: 'response',
    input: { sessionId: operationId, prompt: { id: `skillpassport.facilitator.${media.kind}`, version: '1', system: 'Perform the authorized speech conversion only.' },
      message: 'Perform speech conversion.', history: [], evidence: [], media } }, ['career_ai']);
  let response: Response;
  try { response = await getAiWorker(env).intelligentCore(request); }
  catch {
    // An RPC disconnect does not prove no dispatch. Never replay the call here.
    throw new Error('VOICE_EXECUTION_UNAVAILABLE');
  }
  if (!response.ok) return response;
  if (media.kind === 'speak' && response.headers.get('Content-Type')?.startsWith('audio/')) return response;
  const body = await response.json() as { data?: unknown };
  if ((body.data as { duplicate?: boolean })?.duplicate) throw new Error('EXECUTION_PENDING: Reconcile the previous speech operation');
  return Response.json({ text: CoreOutputSchema.parse(body.data).text });
}
export function audioBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return btoa(binary);
}
