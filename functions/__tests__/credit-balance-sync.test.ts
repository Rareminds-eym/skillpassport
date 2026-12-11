import { expect, it } from 'vitest';
import { onRequestPost } from '../sync/credit-balance';
it('explicitly retires old balance pushes instead of acknowledging or writing a cache', async () => {
  const response = await onRequestPost({ request: new Request('https://app.local/sync/credit-balance', { method: 'POST' }) } as never);
  expect(response.status).toBe(410);
  expect(await response.text()).toContain('ENDPOINT_RETIRED');
});
