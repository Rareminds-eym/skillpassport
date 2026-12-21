import { describe, expect, it, vi } from 'vitest';
import { requireProduct, requireRole, type withAuth } from '../lib/auth';

describe.each([
  { name: 'role', guard: requireRole, property: 'roles' },
  { name: 'product', guard: requireProduct, property: 'products' },
])('$name guard calling forms', ({ guard, property }) => {
  describe.each(['direct', 'curried'] as const)('%s', form => {
    const granted = { data: { user: { [property]: ['synthetic-grant'] } } };
    const wrap = (handler: Parameters<typeof withAuth>[0]) => form === 'direct'
      ? guard('synthetic-grant', handler)
      : guard(['synthetic-grant'])(handler);

    it('passes the same context to the handler and returns its response', async () => {
      const response = new Response('synthetic response');
      const handler = vi.fn(async () => response);
      expect(await wrap(handler)(granted)).toBe(response);
      expect(handler).toHaveBeenCalledExactlyOnceWith(granted);
    });

    it.each([{}, { data: {} }, { data: { user: {} } }, { data: { user: { [property]: ['other-grant'] } } }])(
      'denies missing or incorrect authority without invoking the handler', async denied => {
        const handler = vi.fn(async () => new Response('must not run'));
        const result = wrap(handler)(denied);
        // Preserve the existing synchronous denial contract.
        expect(result).toBeInstanceOf(Response);
        expect((await result).status).toBe(403);
        expect(handler).not.toHaveBeenCalled();
      },
    );

    it('propagates the original handler failure', async () => {
      const failure = new Error('synthetic handler failure');
      const handler = vi.fn(async () => { throw failure; });
      await expect(wrap(handler)(granted)).rejects.toBe(failure);
    });
  });
});
