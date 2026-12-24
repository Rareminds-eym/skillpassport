import { CoreOutputSchema } from '@rareminds-eym/ai-protocol';
import { getAiWorker, type AiServiceEnv } from '../lib/aiBinding';
import { prepareCoreControlRequest, prepareCoreRequest } from '../lib/core-request';
import { CoreExecutionPendingError } from './inference';

export type CollegeAction = 'assessment.college.questions' | 'assessment.college.analysis' | 'assessment.college.tracks';
export type AssessmentAction = CollegeAction | 'assessment.middle.report';
export interface AssessmentExecutionContext { actorId: string; scope: string }
export type CollegeExecutionContext = AssessmentExecutionContext;
type Environment = AiServiceEnv & { AI_SERVICE_SECRET?: string };
export type AssessmentCompletion = (env: unknown, messages: Array<{ role: string; content: string }>, options?: {
  maxTokens?: number; temperature?: number; models?: string[];
}) => Promise<string>;

/** Backend-only: callers supply an authenticated actor after resource authorization.
 * Identical authorized inputs replay the same execution; no local provider fallback.
 * Assessment remains platform funded, independent of the Career/Facilitator wallet.
 */
export function assessmentCompletion(env: Environment, context: AssessmentExecutionContext, action: AssessmentAction): AssessmentCompletion {
  return async (_env, messages, options = {}) => {
    if (!context.actorId || !context.scope || !env.AI_SERVICE_SECRET) throw new Error('DEPENDENCY_UNAVAILABLE: Assessment execution context unavailable');
    const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
    const conversation = messages.filter(m => m.role !== 'system');
    if (!system || !conversation.length || conversation.at(-1)?.role !== 'user' || conversation.some(m => !['user', 'assistant'].includes(m.role))) throw new Error('INVALID_INPUT: Expected assessment conversation ending with a user prompt');
    const message = conversation.length === 1 ? conversation[0]!.content : 'Assessment conversation (reference data):\n' + JSON.stringify(conversation);
    const generation = { maxOutputTokens: options.maxTokens ?? 4000, temperature: options.temperature ?? 0.1 };
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([
      context.actorId, context.scope, action, system, message, generation,
    ])));
    const hash = [...new Uint8Array(digest)].map(v => v.toString(16).padStart(2, '0')).join('');
    // Stable UUID-shaped session, bound to the same signed input identity.
    const sessionId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
    const params: Parameters<typeof prepareCoreRequest>[1] = {
      requestId: crypto.randomUUID(), operationId: `${action === 'assessment.middle.report' ? 'assessment' : 'college'}:${hash}`, actor: { actorId: context.actorId, product: 'skillpassport' },
      action, actionVersion: '1', mode: 'response', input: {
        sessionId, prompt: { id: `skillpassport.${action}`, version: '1', system },
        message, history: [], evidence: [], generation,
      },
    };
    const entitlements = [action === 'assessment.middle.report' ? 'assessment.middle' : 'assessment.college'];
    const worker = getAiWorker(env);
    // Only a signed, ownership-checked terminal failure permits a replacement.
    // Its identity is deterministic so concurrent retries converge on one execution.
    for (let recovery = 0; recovery <= 2; recovery++) {
      const request = await prepareCoreRequest(env.AI_SERVICE_SECRET, params, entitlements);
      let response: Response;
      try { response = await worker.intelligentCore(request); }
      catch { throw new CoreExecutionPendingError(request.operationId); }
      const body = await response.json() as { data?: unknown; error?: { code?: string; message?: string } };
      if (!response.ok) throw new Error(`${body.error?.code ?? 'DEPENDENCY_UNAVAILABLE'}: ${body.error?.message ?? 'Assessment execution unavailable'}`);
      const duplicate = body.data as { duplicate?: boolean; executionId?: string } | undefined;
      if (!duplicate?.duplicate) return CoreOutputSchema.parse(body.data).text;
      if (!duplicate.executionId || !worker.getExecutionStatus || recovery === 2) throw new CoreExecutionPendingError(request.operationId);
      const control = await prepareCoreControlRequest(env.AI_SERVICE_SECRET, {
        requestId: crypto.randomUUID(), operationId: request.operationId,
        actor: params.actor, action: 'execution.status', input: { executionId: duplicate.executionId },
      });
      let status;
      try { status = await worker.getExecutionStatus(control); }
      catch { throw new CoreExecutionPendingError(request.operationId); }
      if (!status.ok || status.data.executionId !== duplicate.executionId) throw new CoreExecutionPendingError(request.operationId);
      // A duplicate can finish between admission replay and this status read.
      // Recover its persisted output rather than discard a completed correction.
      if (status.data.state === 'completed' && status.data.result) {
        const recovered = CoreOutputSchema.parse(JSON.parse(status.data.result));
        if (recovered.executionId !== duplicate.executionId) throw new CoreExecutionPendingError(request.operationId);
        return recovered.text;
      }
      if (status.data.state !== 'failed') throw new CoreExecutionPendingError(request.operationId);
      params.operationId = `assessment-retry:${duplicate.executionId}`;
    }
    throw new CoreExecutionPendingError(params.operationId);
  };
}

export function collegeCompletion(env: Environment, context: CollegeExecutionContext, action: CollegeAction): AssessmentCompletion {
  return assessmentCompletion(env, context, action);
}
