import { getContextUser, getServiceClient } from '../../../lib/auth';
import { apiError, apiSuccess } from '../../../lib/response';
import { getCorsHeaders } from '../../../lib/cors';
import type { PagesEnv } from '../../../lib/types';
import { requireCourseAccess } from '../utils/course-index';
import { speechParts } from '../utils/voice-model';
import { callCoreMedia, audioBase64 } from '../../ai/platform/media';

type Context = { request: Request; env: PagesEnv; data?: Parameters<typeof getContextUser>[0]['data'] };
const MAX_UPLOAD = 8 * 1024 * 1024;

export async function handleVoice(context: Context) {
  const { request, env } = context; const user = getContextUser(context);
  if (request.method === 'GET') return apiSuccess({ available: Boolean(env.AI_SERVICE && env.AI_ASSERT_SECRET) }, request);
  if (request.method !== 'POST') return apiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.', request);
  if (!env.AI_SERVICE || !env.AI_ASSERT_SECRET) return apiError(503, 'VOICE_UNAVAILABLE', 'Voice conversation is currently unavailable.', request);
  const db = getServiceClient(env);
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(60000)]);
  try {
    if (new URL(request.url).pathname.endsWith('/transcribe')) {
      if (Number(request.headers.get('Content-Length')) > MAX_UPLOAD + 10000) return apiError(413, 'VOICE_INPUT', 'Please ask a shorter question.', request);
      const bounded = await boundedVoiceRequest(request);
      if (!bounded) return apiError(413, 'VOICE_INPUT', 'Please ask a shorter question.', request);
      const form = await bounded.formData(); const courseId = form.get('courseId'); const file: unknown = form.get('audio');
      if (typeof courseId !== 'string' || !courseId || !(file instanceof File) || !file.size || file.size > MAX_UPLOAD ||
          !['audio/webm','audio/ogg','audio/mp4','audio/wav','audio/mpeg'].includes(file.type.split(';')[0])) return apiError(400, 'VOICE_INPUT', 'Please record a short audio question.', request);
      if (!await requireCourseAccess(db, user.id, courseId)) return apiError(403, 'FORBIDDEN', 'Course access denied.', request);
      signal.throwIfAborted();
      const response = await callCoreMedia(env, user.id, { kind: 'transcribe',
        audio: audioBase64(new Uint8Array(await file.arrayBuffer())), mimeType: file.type.split(';')[0] as 'audio/webm' });
      signal.throwIfAborted();
      if (!response.ok) {
        const failure = await response.clone().json().catch(() => null) as { error?: { code?: string } } | null;
        if (failure?.error?.code === 'INVALID_MODEL_OUTPUT') return apiError(422, 'VOICE_INPUT', 'I could not hear a clear question. Please try again.', request);
        return providerError(response.status, request);
      }
      const result = await response.json() as { text?: unknown };
      if (typeof result.text !== 'string' || !result.text.trim() || result.text.length > 20000) return apiError(422, 'VOICE_INPUT', 'I could not hear a clear question. Please try again.', request);
      return apiSuccess({ text: result.text.trim() }, request);
    }
    const body = await request.json() as { conversationId?: unknown; messageId?: unknown; part?: unknown } | null;
    if (!body || typeof body.conversationId !== 'string' || typeof body.messageId !== 'string' || body.conversationId.length > 100 || body.messageId.length > 100) return apiError(400, 'VOICE_INPUT', 'Choose a saved reply.', request);
    const { data: conversation, error } = await db.from('tutor_conversations').select('course_id,messages').eq('id',body.conversationId).eq('learner_id',user.id).maybeSingle();
    if (error) throw new Error('Conversation unavailable');
    if (!conversation || !await requireCourseAccess(db,user.id,conversation.course_id)) return apiError(404,'NOT_FOUND','Conversation not found or access denied.',request);
    const message = Array.isArray(conversation.messages) ? conversation.messages.find((item: {id?: string} | null) => item?.id === body.messageId) : undefined;
    if (message?.role !== 'assistant' || typeof message.content !== 'string' || ['streaming','failed','stopped'].includes(message.status)) return apiError(400,'VOICE_INPUT','Choose a completed reply.',request);
    if (message.content.length > 30000) return apiError(400,'VOICE_INPUT','This reply is too long for voice. Ask for a shorter explanation.',request);
    const parts = speechParts(message.content); const part = body.part ?? 0;
    if (typeof part !== 'number' || !Number.isInteger(part) || part < 0 || part >= parts.length) return apiError(400,'VOICE_INPUT','No readable reply is available.',request);
    signal.throwIfAborted();
    const response = await callCoreMedia(env, user.id, { kind: 'speak', text: parts[part] });
    signal.throwIfAborted();
    if (!response.ok) return providerError(response.status, request);
    if (!response.headers.get('Content-Type')?.startsWith('audio/')) throw new Error('Invalid audio response');
    const audio = await response.arrayBuffer(); if (!audio.byteLength || audio.byteLength > 24*1024*1024) throw new Error('Invalid audio size');
    const content = audio;
    return new Response(content,{headers:{...getCorsHeaders(request.headers.get('Origin')),'Content-Type':response.headers.get('Content-Type')!,'Cache-Control':'private, no-store','X-Voice-Parts':String(parts.length),'Access-Control-Expose-Headers':'X-Voice-Parts','X-Content-Type-Options':'nosniff'}});
  } catch(error) {
    console.warn('Voice request failed',{operation:new URL(request.url).pathname.endsWith('/speak')?'speech':'transcription',errorType:error instanceof Error?error.name:'UnknownError'});
    return apiError(503,'VOICE_UNAVAILABLE','Voice could not complete. Please try again or continue in text chat.',request);
  }
}

function providerError(status: number, request: Request) {
  return apiError(status===429?429:502,'VOICE_UNAVAILABLE',status===429?'Voice service is busy. Please try again shortly.':[401,402,403].includes(status)?'Voice service access is unavailable. Check the AI Worker configuration.':'The voice provider is temporarily unavailable. Retry audio to hear the saved answer, or continue in text chat.',request);
}

/** Bound multipart bytes even when Content-Length is absent or inaccurate. */
async function boundedVoiceRequest(request: Request): Promise<Request | null> {
  const reader = request.body?.getReader(); if (!reader) return null;
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > MAX_UPLOAD + 10000) { await reader.cancel(); return null; }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new Request(request.url, { method: 'POST', headers: request.headers, body: bytes });
}
