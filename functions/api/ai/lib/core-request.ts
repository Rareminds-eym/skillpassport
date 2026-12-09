import { CoreRequestSchema, serializeCoreIdentity } from '@rareminds-eym/ai-protocol';
import type { CoreRequest } from '@rareminds-eym/ai-protocol';
import { issueExecutionAssertion } from './assertion';

/** Backend only. Prompt and context are signed along with tenant/action/mode. */
export async function prepareCoreRequest(
  secret: string,
  params: Omit<CoreRequest, 'executionAssertion' | 'contractVersion'>,
  entitlements: string[],
): Promise<CoreRequest> {
  const request = CoreRequestSchema.parse({ ...params, contractVersion: 'core/1', executionAssertion: 'preparing' });
  if (request.actor.product !== 'skillpassport') throw new Error('Platform identity mismatch');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(serializeCoreIdentity(request)));
  const workerInputHash = [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
  request.executionAssertion = await issueExecutionAssertion(secret, {
    issuer: 'skillpassport', product: 'skillpassport', userId: request.actor.actorId, tenantId: request.actor.tenantId,
    action: `intelligentCore.${request.action}`, entitlements, sessionId: request.input.sessionId,
    operationId: request.operationId, workerInputHash,
  });
  return request;
}

/** Status and cancellation bind the target execution and actor into the signed identity. */
export async function prepareCoreControlRequest(secret: string, params: Omit<import('@rareminds-eym/ai-protocol').CoreControlRequest, 'executionAssertion' | 'contractVersion'>) {
  const { CoreControlRequestSchema, serializeCoreControlIdentity } = await import('@rareminds-eym/ai-protocol');
  const request = CoreControlRequestSchema.parse({ ...params, contractVersion: 'core/1', executionAssertion: 'preparing' });
  if (request.actor.product !== 'skillpassport') throw new Error('Platform identity mismatch');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(serializeCoreControlIdentity(request)));
  request.executionAssertion = await issueExecutionAssertion(secret, {
    issuer: 'skillpassport', product: 'skillpassport', userId: request.actor.actorId, tenantId: request.actor.tenantId,
    action: request.action, entitlements: ['career_ai'], operationId: request.operationId,
    workerInputHash: [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join(''),
  });
  return request;
}
