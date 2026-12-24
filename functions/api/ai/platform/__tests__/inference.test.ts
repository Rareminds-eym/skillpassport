import { describe, it, expect, vi } from 'vitest';
import { platformInference } from '../inference';
import type { CoreRequest } from '@rareminds-eym/ai-protocol';
const secret = 'test-only-platform-signing-secret-32-characters';
function setup(reply: () => Response) {
  const intelligentCore = vi.fn(async (_request: CoreRequest) => reply());
  return { intelligentCore, inference: platformInference({ AI_SERVICE_SECRET: secret, AI_SERVICE: { intelligentCore } as never }, 'actor') };
}
describe('platform inference through generic core', () => {
  it('signs the complete platform prompt and context without a persona API', async () => {
    const { intelligentCore, inference } = setup(() => Response.json({ data: { executionId: 'e', text: 'answer' } }));
    expect(await inference.complete('career.keywords', [{ role: 'system', content: 'Platform instructions' }, { role: 'assistant', content: 'Prior context' }, { role: 'user', content: 'Nursing' }])).toBe('answer');
    const request = intelligentCore.mock.calls[0]![0];
    expect(request).toMatchObject({ contractVersion: 'core/1', action: 'career.keywords', actor: { actorId: 'actor', product: 'skillpassport' },
      input: { prompt: { id: 'skillpassport.career.keywords', system: 'Platform instructions' }, message: 'Nursing', history: [{ role: 'assistant', content: 'Prior context' }] } });
    expect(request.executionAssertion).toMatch(/^v1\./);
  });
  it('returns the original stream so progressive deltas are preserved', async () => {
    const stream = new Response('data: delta\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
    const { inference } = setup(() => stream);
    expect(await inference.stream('tutor.chat.opening', [{ role: 'user', content: 'Help' }])).toBe(stream);
  });
  it('keeps stable sub-operation identities within one operation group', async () => {
    const { intelligentCore, inference } = setup(() => Response.json({ data: { executionId: 'e', text: 'answer' } }));
    await inference.complete('material.outline', [{ role: 'user', content: 'outline' }]);
    await inference.complete('material.outline', [{ role: 'user', content: 'outline' }]);
    expect(intelligentCore.mock.calls[0]![0].operationId).toBe(intelligentCore.mock.calls[1]![0].operationId);
  });
  it.each([403, 429, 503])('propagates %s without retrying inference', async status => {
    const { intelligentCore, inference } = setup(() => Response.json({ error: { code: 'FEATURE_ACCESS_DENIED', message: 'Denied' } }, { status }));
    await expect(inference.complete('career.keywords', [{ role: 'user', content: 'x' }])).rejects.toThrow('FEATURE_ACCESS_DENIED');
    expect(intelligentCore).toHaveBeenCalledTimes(1);
  });
  it('does not reinterpret a duplicate pointer as a successful answer', async () => {
    const { inference } = setup(() => Response.json({ data: { duplicate: true, executionId: 'existing' } }));
    await expect(inference.complete('career.keywords', [{ role: 'user', content: 'x' }])).rejects.toThrow('EXECUTION_PENDING');
  });
  it('fails closed without server signing configuration', async () => {
    await expect(platformInference({}, 'actor').complete('career.keywords', [{ role: 'user', content: 'x' }])).rejects.toThrow('AI_SERVICE_SECRET');
  });
});

it('preserves an uncertain transport outcome without automatic inference retries', async () => {
  const intelligentCore = vi.fn(async () => { throw new Error('connection lost'); });
  const inference = platformInference({ AI_SERVICE_SECRET: secret, AI_SERVICE: { intelligentCore } as never }, 'actor');
  await expect(inference.complete('career.keywords', [{ role: 'user', content: 'Nursing' }])).rejects.toMatchObject({ name: 'CoreExecutionPendingError' });
  expect(intelligentCore).toHaveBeenCalledTimes(1);
});
