import { describe, it, expect } from 'vitest';
import { prepareCoreRequest, prepareCoreControlRequest } from '../lib/core-request';
import { serializeCoreIdentity, CoreRequestSchema } from '@rareminds-eym/ai-protocol';

const secret = 'backend-only-test-secret-32-characters';
const input = () => ({ requestId: 'r', operationId: 'turn', actor: { actorId: 'u', product: 'skillpassport', tenantId: 'school-1' },
  action: 'career.chat', actionVersion: '1', mode: 'stream' as const,
  input: { sessionId: '123e4567-e89b-12d3-a456-426614174000', prompt: { id: 'skillpassport.career', version: '1', system: 'Authorized platform instructions' },
    message: 'hello', history: [], evidence: [] } });
describe('platform Intelligent Core request adapter', () => {
  it('signs a platform-owned orchestration graph including all step prompts', async () => {
    const params = input();
    const request = CoreRequestSchema.parse({ ...params, contractVersion: 'core/1', executionAssertion: 'preparing',
      action: 'orchestration.assist', mode: 'response', input: { ...params.input,
        prompt: { id: 'skillpassport.assist.synthesis', version: '1', system: 'Combine the approved results' },
        orchestration: { version: 'graph/1', steps: [{ id: 'prepare', action: 'assist.reason', actionVersion: '1',
          input: { ...params.input, prompt: { id: 'skillpassport.assist.step', version: '1', system: 'Use this platform context' } } }] } } });
    const signed = await prepareCoreRequest(secret, request, ['career_ai']);
    const payload = signed.executionAssertion.split('.')[1];
    const claims = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
    const hash = async () => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(serializeCoreIdentity(signed))))].map(v => v.toString(16).padStart(2, '0')).join('');
    expect(claims.workerInputHash).toBe(await hash());
    signed.input.orchestration!.steps[0].input.prompt.system = 'changed';
    expect(claims.workerInputHash).not.toBe(await hash());
  });
  it('signs the exact normalized prompt, context, mode and tenant identity', async () => {
    const request = await prepareCoreRequest(secret, input(), ['career_ai']);
    const [, payload, signature] = request.executionAssertion.split('.');
    const decode = (value: string) => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    expect(await crypto.subtle.verify('HMAC', key, decode(signature), new TextEncoder().encode(payload))).toBe(true);
    const claims = JSON.parse(new TextDecoder().decode(decode(payload)));
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(serializeCoreIdentity(request)));
    expect(claims.workerInputHash).toBe([...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join(''));
    expect(claims).toMatchObject({ tenantId: 'school-1', product: 'skillpassport', action: 'intelligentCore.career.chat', operationId: 'turn' });
  });
  it('rejects another platform identity', async () => {
    const request = input(); request.actor.product = 'other';
    await expect(prepareCoreRequest(secret, request, ['career_ai'])).rejects.toThrow('Platform identity mismatch');
  });
});

it('binds status/cancellation targets into the generic control signature', async () => {
  const request = await prepareCoreControlRequest(secret, { requestId: 'r', operationId: 'control', actor: { actorId: 'u', product: 'skillpassport' },
    action: 'execution.cancel', input: { executionId: 'owned-execution' } });
  const { serializeCoreControlIdentity } = await import('@rareminds-eym/ai-protocol');
  const claims = JSON.parse(atob(request.executionAssertion.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
  const hash = async () => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(serializeCoreControlIdentity(request))))].map(v => v.toString(16).padStart(2, '0')).join('');
  expect(request.contractVersion).toBe('core/1'); expect(claims.workerInputHash).toBe(await hash());
  request.input.executionId = 'another-execution'; expect(claims.workerInputHash).not.toBe(await hash());
});
