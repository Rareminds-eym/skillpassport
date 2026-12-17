// @vitest-environment node
import { timingSafeEqual } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  maybeSingle: vi.fn(),
  inQuery: vi.fn(),
  anonFrom: vi.fn(),
  serviceFrom: vi.fn(),
  cacheMatch: vi.fn(),
  cachePut: vi.fn(),
}));

vi.mock('../../../lib/supabase', () => ({
  createSupabaseClient: () => ({ from: mocks.anonFrom }),
  getServiceClient: () => ({ from: mocks.serviceFrom }),
}));

import { onRequestGet } from '../state';

const STORED_TOKEN = 'stored-fixture-code';
const URL_BASE = 'https://fixture.invalid/api/maintenance/state';

function context(headers: Record<string, string> = {}) {
  return {
    request: new Request(`${URL_BASE}?t=1`, { headers }),
    env: {},
    params: {},
    data: {},
    next: async () => new Response(),
    waitUntil: vi.fn(),
  } as unknown as Parameters<typeof onRequestGet>[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  // Workers runtime APIs absent from Node.
  vi.stubGlobal('caches', { default: { match: mocks.cacheMatch, put: mocks.cachePut } });
  if (!('timingSafeEqual' in crypto.subtle)) {
    Object.defineProperty(crypto.subtle, 'timingSafeEqual', {
      configurable: true,
      value: (a: ArrayBuffer, b: ArrayBuffer) => timingSafeEqual(new Uint8Array(a), new Uint8Array(b)),
    });
  }
  mocks.cacheMatch.mockResolvedValue(undefined);
  mocks.cachePut.mockResolvedValue(undefined);
  mocks.anonFrom.mockReturnValue({ select: () => ({ eq: () => ({ maybeSingle: mocks.maybeSingle }) }) });
  mocks.serviceFrom.mockReturnValue({ select: () => ({ in: mocks.inQuery }) });
  mocks.maybeSingle.mockResolvedValue({ data: { value: 'true' }, error: null });
  mocks.inQuery.mockResolvedValue({
    data: [{ key: 'maintenance_mode', value: 'true' }, { key: 'maintenance_bypass_token', value: STORED_TOKEN }],
    error: null,
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('GET /api/maintenance/state', () => {
  it('returns only the mode publicly and stores it in the edge cache', async () => {
    const ctx = context();
    const response = await onRequestGet(ctx);
    const text = await response.text();

    expect(response.status).toBe(200);
    expect(JSON.parse(text)).toEqual({ maintenance_mode: 'true' });
    expect(text).not.toContain(STORED_TOKEN);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(mocks.serviceFrom).not.toHaveBeenCalled();

    const [key, cached] = mocks.cachePut.mock.calls[0];
    expect((key as Request).url).toBe(URL_BASE);
    expect((cached as Response).headers.get('Cache-Control')).toBe('max-age=30');
    expect(ctx.waitUntil).toHaveBeenCalledTimes(1);
  });

  it('serves a cached public response without querying the database', async () => {
    mocks.cacheMatch.mockResolvedValue(new Response(JSON.stringify({ maintenance_mode: 'false' })));
    const response = await onRequestGet(context());

    expect(await response.json()).toEqual({ maintenance_mode: 'false' });
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(mocks.anonFrom).not.toHaveBeenCalled();
  });

  it('confirms a correct bypass code without returning the token or touching the cache', async () => {
    const response = await onRequestGet(context({ 'X-Maintenance-Bypass': STORED_TOKEN }));
    const text = await response.text();

    expect(JSON.parse(text)).toEqual({ maintenance_mode: 'true', bypass_valid: true });
    expect(text).not.toContain(STORED_TOKEN);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(mocks.cacheMatch).not.toHaveBeenCalled();
    expect(mocks.cachePut).not.toHaveBeenCalled();
  });

  it.each(['wrong-code', '', `${STORED_TOKEN}x`])('rejects the bypass code %j', async code => {
    const response = await onRequestGet(context({ 'X-Maintenance-Bypass': code }));
    expect(await response.json()).toEqual({ maintenance_mode: 'true', bypass_valid: false });
  });

  it('rejects any code when no token exists', async () => {
    mocks.inQuery.mockResolvedValue({ data: [{ key: 'maintenance_mode', value: 'true' }], error: null });
    const response = await onRequestGet(context({ 'X-Maintenance-Bypass': STORED_TOKEN }));
    expect(await response.json()).toEqual({ maintenance_mode: 'true', bypass_valid: false });
  });

  it('returns 500 and caches nothing when the config read fails', async () => {
    mocks.maybeSingle.mockResolvedValue({ data: null, error: { code: 'XX000' } });
    const publicResponse = await onRequestGet(context());
    expect(publicResponse.status).toBe(500);
    expect(mocks.cachePut).not.toHaveBeenCalled();

    mocks.inQuery.mockResolvedValue({ data: null, error: { code: 'XX000' } });
    const bypassResponse = await onRequestGet(context({ 'X-Maintenance-Bypass': STORED_TOKEN }));
    expect(bypassResponse.status).toBe(500);
  });
});
