import { describe, expect, it, vi } from 'vitest';
import { collegeCompletion } from '../assessment';
import { generateCollegeSynthesis } from '../../../assessment/services/generators/synthesis-college';

const secret = 'college-assessment-test-secret-at-least-32-characters';
const messages = [{ role: 'system', content: 'Preserve measured scores.' }, { role: 'user', content: 'Analyze authorized evidence.' }];
function setup() {
  const intelligentCore = vi.fn(async (_request: any) => Response.json({ data: { executionId: 'execution', text: '{"overallSummary":"Measured evidence"}' } }));
  const env = { AI_SERVICE_SECRET: secret, AI_SERVICE: { intelligentCore } } as any;
  return { env, intelligentCore };
}
describe('college assessment execution boundary', () => {
  it.each(['questions', 'analysis', 'tracks'] as const)('signs the %s action with the authenticated actor and assessment scope', async kind => {
    const { env, intelligentCore } = setup();
    await collegeCompletion(env, { actorId: 'authenticated-actor', scope: 'owned-attempt' }, `assessment.college.${kind}`)(env, messages, { maxTokens: 2500 });
    const request = intelligentCore.mock.calls[0]![0];
    expect(request).toMatchObject({ actor: { actorId: 'authenticated-actor', product: 'skillpassport' }, action: `assessment.college.${kind}`, mode: 'response',
      input: { prompt: { system: messages[0]!.content }, message: messages[1]!.content, generation: { maxOutputTokens: 2500 } } });
    const claims = JSON.parse(atob(request.executionAssertion.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    expect(claims.entitlements).toEqual(['assessment.college']);
    expect(request.executionAssertion).toBeTruthy();
  });
  it('keeps retry identity stable while separating actors, changed evidence, and batches', async () => {
    const { env, intelligentCore } = setup();
    const call = collegeCompletion(env, { actorId: 'actor', scope: 'attempt' }, 'assessment.college.questions');
    await call(env, messages); await call(env, messages);
    expect(intelligentCore.mock.calls[0]![0].operationId).toBe(intelligentCore.mock.calls[1]![0].operationId);
    await call(env, [messages[0]!, { role: 'user', content: 'Different batch' }]);
    await collegeCompletion(env, { actorId: 'other', scope: 'attempt' }, 'assessment.college.questions')(env, messages);
    expect(new Set(intelligentCore.mock.calls.map(([r]) => r.operationId)).size).toBe(3);
  });
  it('does not dispatch without an authenticated actor or configured service', async () => {
    const { env, intelligentCore } = setup();
    await expect(collegeCompletion(env, { actorId: '', scope: 'attempt' }, 'assessment.college.analysis')(env, messages)).rejects.toThrow('context unavailable');
    expect(intelligentCore).not.toHaveBeenCalled();
    await expect(collegeCompletion({ AI_SERVICE_SECRET: secret }, { actorId: 'actor', scope: 'attempt' }, 'assessment.college.analysis')(env, messages)).rejects.toThrow('binding is not configured');
  });
  it('preserves the compatibility report allowance without accepting caller-selected models', async () => {
    const { env, intelligentCore } = setup();
    await collegeCompletion(env, { actorId: 'actor', scope: 'report' }, 'assessment.college.analysis')(env, messages, { maxTokens: 32000, models: ['untrusted-provider-model'] });
    const request = intelligentCore.mock.calls[0]![0];
    expect(request.input.generation.maxOutputTokens).toBe(32000);
    expect(JSON.stringify(request)).not.toContain('untrusted-provider-model');
  });
  it('never retries or falls back to a platform provider after a lost acknowledgement', async () => {
    const { env, intelligentCore } = setup(); intelligentCore.mockRejectedValue(new Error('connection lost'));
    await expect(collegeCompletion(env, { actorId: 'actor', scope: 'attempt' }, 'assessment.college.analysis')(env, messages)).rejects.toThrow('EXECUTION_PENDING');
    expect(intelligentCore).toHaveBeenCalledTimes(1);
  });
  it('propagates worker failures and pending executions without pretending success', async () => {
    const { env, intelligentCore } = setup();
    intelligentCore.mockResolvedValueOnce(Response.json({ error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Wait' } }, { status: 429 }));
    const call = collegeCompletion(env, { actorId: 'actor', scope: 'attempt' }, 'assessment.college.analysis');
    await expect(call(env, messages)).rejects.toThrow('RATE_LIMIT_EXCEEDED');
    intelligentCore.mockResolvedValueOnce(Response.json({ data: { executionId: 'execution', duplicate: true } }));
    await expect(call(env, messages)).rejects.toThrow('EXECUTION_PENDING');
  });
  it('recovers confirmed failed executions using a stable replacement identity', async () => {
    const { env, intelligentCore } = setup();
    intelligentCore.mockResolvedValueOnce(Response.json({ data: { executionId: 'failed-execution', duplicate: true } }));
    env.AI_SERVICE.getExecutionStatus = vi.fn(async () => ({ ok: true, data: { executionId: 'failed-execution', state: 'failed' } }));
    const call = collegeCompletion(env, { actorId: 'actor', scope: 'attempt' }, 'assessment.college.analysis');
    await expect(call(env, messages)).resolves.toContain('Measured evidence');
    expect(intelligentCore).toHaveBeenCalledTimes(2);
    expect(intelligentCore.mock.calls[1]![0].operationId).toBe('assessment-retry:failed-execution');
    expect(env.AI_SERVICE.getExecutionStatus.mock.calls[0][0]).toMatchObject({ actor: { actorId: 'actor' }, action: 'execution.status', input: { executionId: 'failed-execution' } });
  });
  it.each(['running', 'completed', 'cancelled', 'unknown'])('never replaces a %s execution', async state => {
    const { env, intelligentCore } = setup();
    intelligentCore.mockResolvedValueOnce(Response.json({ data: { executionId: 'prior', duplicate: true } }));
    env.AI_SERVICE.getExecutionStatus = vi.fn(async () => ({ ok: true, data: { executionId: 'prior', state } }));
    await expect(collegeCompletion(env, { actorId: 'actor', scope: 'attempt' }, 'assessment.college.analysis')(env, messages)).rejects.toThrow('EXECUTION_PENDING');
    expect(intelligentCore).toHaveBeenCalledTimes(1);
  });
  it('does not replace an execution when the status identity does not match', async () => {
    const { env, intelligentCore } = setup();
    intelligentCore.mockResolvedValueOnce(Response.json({ data: { executionId: 'prior', duplicate: true } }));
    env.AI_SERVICE.getExecutionStatus = vi.fn(async () => ({ ok: true, data: { executionId: 'other', state: 'failed' } }));
    await expect(collegeCompletion(env, { actorId: 'actor', scope: 'attempt' }, 'assessment.college.analysis')(env, messages)).rejects.toThrow('EXECUTION_PENDING');
    expect(intelligentCore).toHaveBeenCalledTimes(1);
  });
  it('recovers a completed result when an admitted duplicate finishes during reconciliation', async () => {
    const { env, intelligentCore } = setup();
    intelligentCore.mockResolvedValueOnce(Response.json({ data: { executionId: 'prior', duplicate: true } }));
    env.AI_SERVICE.getExecutionStatus = vi.fn(async () => ({ ok: true, data: {
      executionId: 'prior', state: 'completed', result: JSON.stringify({ executionId: 'prior', text: 'Saved correction' }),
    } }));
    await expect(collegeCompletion(env, { actorId: 'actor', scope: 'attempt' }, 'assessment.college.analysis')(env, messages)).resolves.toBe('Saved correction');
    expect(intelligentCore).toHaveBeenCalledTimes(1);
  });
  it('does not accept completed output belonging to a different execution', async () => {
    const { env, intelligentCore } = setup();
    intelligentCore.mockResolvedValueOnce(Response.json({ data: { executionId: 'prior', duplicate: true } }));
    env.AI_SERVICE.getExecutionStatus = vi.fn(async () => ({ ok: true, data: {
      executionId: 'prior', state: 'completed', result: JSON.stringify({ executionId: 'other', text: 'Wrong result' }),
    } }));
    await expect(collegeCompletion(env, { actorId: 'actor', scope: 'attempt' }, 'assessment.college.analysis')(env, messages)).rejects.toThrow('EXECUTION_PENDING');
    expect(intelligentCore).toHaveBeenCalledTimes(1);
  });
  it('runs the existing synthesis prompt through the Worker without a local AI binding', async () => {
    const { env, intelligentCore } = setup();
    const result = await generateCollegeSynthesis({ riasec_scores: { I: 80 }, riasec_code: 'IRA', strength_scores: [], stream: 'Engineering' }, {}, env, { actorId: 'actor', scope: 'attempt' });
    expect(result?.overallSummary).toBe('Measured evidence');
    expect(intelligentCore.mock.calls[0]![0].action).toBe('assessment.college.analysis');
  });
});
