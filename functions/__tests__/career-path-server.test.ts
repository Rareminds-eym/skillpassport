// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedPagesContext } from '../lib/types';
const io = vi.hoisted(() => ({ access: vi.fn(), limit: vi.fn(), provider: vi.fn(), guarded: new WeakSet<object>() }));
vi.mock('../lib/auth', () => ({ withAuth: (handler: (context: AuthenticatedPagesContext) => Promise<Response>) => {
  io.guarded.add(handler);
  return handler;
} }));
vi.mock('../lib/supabase', () => ({ getServiceClient: () => ({}) }));
vi.mock('../shared/lib/subscription-access', () => ({ requireSubscriptionAccess: io.access }));
vi.mock('../api/career/utils/rate-limit', () => ({ checkRateLimit: io.limit }));
import { onRequestPost } from '../api/career/path-completion';

const actor = '10000000-0000-4000-8000-000000000001';
const messages = [{ role: 'system', content: 'Synthetic career instruction' }, { role: 'user', content: 'Synthetic learner profile' }];
const body = { operation: 'career-path', messages, stream: false };
function context(input: unknown = body, configured = true): AuthenticatedPagesContext {
  return {
    request: new Request('https://app.fixture.invalid/api/career/path-completion', { method: 'POST', body: JSON.stringify(input) }),
    env: configured ? { OPENROUTER_API_KEY: 'synthetic-server-secret' } : {},
    params: {}, next: async () => new Response(), waitUntil: () => {},
    data: { user: { sub: actor, org_id: '20000000-0000-4000-8000-000000000001', email: 'actor@fixture.invalid', roles: ['university_admin'], products: [],
      membership_status: 'active', is_email_verified: true } },
  };
}
beforeEach(() => {
  vi.clearAllMocks(); io.access.mockResolvedValue({ current: {} }); io.limit.mockResolvedValue(true);
  io.provider.mockImplementation(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'Synthetic completion' } }] }),
    { headers: { 'content-type': 'application/json', 'set-cookie': 'synthetic-upstream-cookie=1' } }));
  vi.stubGlobal('fetch', io.provider);
});
afterEach(() => vi.unstubAllGlobals());

describe('server-only Career AI completion', () => {
  it('binds the exported route to the canonical authentication middleware', () => {
    expect(io.guarded.has(onRequestPost)).toBe(true);
  });
  it.each([['career-path', 1500], ['responsibilities', 300], ['industry-demand', 200]])('keeps the existing model and %s budget on the server', async (operation, maxTokens) => {
    const response = await onRequestPost(context({ ...body, operation }));
    expect(response.status).toBe(200);
    expect(io.access).toHaveBeenCalledWith(expect.objectContaining({ actorId: actor, feature: { key: 'career_ai' } }));
    expect(io.limit).toHaveBeenCalledWith(actor);
    expect(io.provider).toHaveBeenCalledTimes(1);
    const [url, options] = io.provider.mock.calls[0];
    expect(String(url)).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(new Headers(options.headers).get('authorization')).toBe('Bearer synthetic-server-secret');
    expect(JSON.parse(options.body)).toMatchObject({ model: 'openai/gpt-4o-mini', max_tokens: maxTokens, temperature: 0.7, messages });
    expect(await response.text()).not.toContain('synthetic-server-secret');
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(response.headers.get('cache-control')).toContain('no-store');
  });
  it('denies missing identity before entitlement and provider access', async () => {
    const ctx = context();
    Reflect.deleteProperty(ctx.data, 'user');
    expect((await onRequestPost(ctx)).status).toBe(401);
    expect(io.access).not.toHaveBeenCalled(); expect(io.provider).not.toHaveBeenCalled();
  });
  it('denies missing entitlement before rate and provider access', async () => {
    io.access.mockResolvedValue(new Response(JSON.stringify({ error: 'denied' }), { status: 403 }));
    expect((await onRequestPost(context())).status).toBe(403);
    expect(io.limit).not.toHaveBeenCalled(); expect(io.provider).not.toHaveBeenCalled();
  });
  it('surfaces entitlement lookup failure without a provider request', async () => {
    io.access.mockResolvedValue(new Response(JSON.stringify({ error: 'unavailable' }), { status: 503 }));
    const response = await onRequestPost(context());
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(await response.text()).not.toContain('synthetic-private'); expect(io.provider).not.toHaveBeenCalled();
  });
  it('requires the server secret and exposes a configuration error', async () => {
    const response = await onRequestPost(context(body, false));
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ success: false, error: { code: 'AI_NOT_CONFIGURED' } });
    expect(io.provider).not.toHaveBeenCalled();
  });
  it('enforces the existing Career AI rate decision', async () => {
    io.limit.mockResolvedValue(false);
    expect((await onRequestPost(context())).status).toBe(429); expect(io.provider).not.toHaveBeenCalled();
  });
  it.each([
    { ...body, apiKey: 'forged' }, { ...body, provider: 'foreign' }, { ...body, model: 'foreign' },
    { ...body, max_tokens: 999999 }, { ...body, actorId: 'foreign' }, { ...body, operation: 'arbitrary' },
    { ...body, messages: [{ role: 'user', content: 'single' }] },
    { ...body, messages: [messages[0], { role: 'user', content: 'x'.repeat(10001) }] },
    { ...body, operation: 'responsibilities', stream: true },
  ])('rejects unsupported operations and browser policy overrides', async input => {
    expect((await onRequestPost(context(input))).status).toBe(400); expect(io.provider).not.toHaveBeenCalled();
  });
  it('bounds an actual request body even without a Content-Length header', async () => {
    const response = await onRequestPost(context({ ...body, padding: 'x'.repeat(1048577) }));
    expect(response.status).toBe(413); expect(io.provider).not.toHaveBeenCalled();
  });
  it('sanitizes provider authentication errors without triggering browser auth refresh', async () => {
    io.provider.mockResolvedValue(new Response(JSON.stringify({ error: { message: 'synthetic-server-secret private provider detail' } }),
      { status: 401, headers: { 'content-type': 'application/json' } }));
    const response = await onRequestPost(context());
    expect(response.status).toBe(502);
    expect(await response.text()).not.toMatch(/synthetic-server-secret|private provider/);
    expect(io.provider).toHaveBeenCalledTimes(1);
  });
  it('forwards streaming content and propagates downstream cancellation', async () => {
    const cancelled = vi.fn();
    let providerController: ReadableStreamDefaultController<Uint8Array>;
    const providerBody = new ReadableStream<Uint8Array>({ start(controller) {
      providerController = controller;
      controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Synthetic"}}]}\n\n'));
    }, cancel: cancelled });
    io.provider.mockImplementation(async (_url: string, options: RequestInit) => {
      options.signal?.addEventListener('abort', () => {
        cancelled(); providerController.error(new DOMException('Aborted', 'AbortError'));
      }, { once: true });
      return new Response(providerBody, { headers: { 'content-type': 'text/event-stream' } });
    });
    const response = await onRequestPost(context({ ...body, stream: true }));
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('Synthetic');
    await reader.cancel(); expect(cancelled).toHaveBeenCalledTimes(1);
  });
  it('sanitizes an error delivered after streaming headers have been sent', async () => {
    io.provider.mockResolvedValue(new Response('data: {"error":{"message":"synthetic-server-secret private detail"}}\n\n',
      { headers: { 'content-type': 'text/event-stream' } }));
    const response = await onRequestPost(context({ ...body, stream: true }));
    const output = await response.text();
    expect(output).toContain('Career AI stream failed');
    expect(output).not.toMatch(/synthetic-server-secret|private detail/);
  });
  it('forwards only completion content from a successful JSON response', async () => {
    io.provider.mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: 'Synthetic completion' } }], debug: 'synthetic-server-secret' }),
      { headers: { 'content-type': 'application/json' } }));
    const response = await onRequestPost(context());
    expect(await response.json()).toEqual({ choices: [{ message: { content: 'Synthetic completion' } }] });
  });
  it('retains SDK retries against the same provider and model', async () => {
    io.provider.mockResolvedValueOnce(new Response('{"error":{"message":"Synthetic temporary failure"}}',
      { status: 503, headers: { 'content-type': 'application/json', 'retry-after-ms': '1' } }));
    expect((await onRequestPost(context())).status).toBe(200);
    expect(io.provider).toHaveBeenCalledTimes(2);
    for (const [url, options] of io.provider.mock.calls) {
      expect(String(url)).toBe('https://openrouter.ai/api/v1/chat/completions');
      expect(JSON.parse(options.body).model).toBe('openai/gpt-4o-mini');
    }
  });
  it('does not report success when the provider stream ends before a terminal event', async () => {
    io.provider.mockResolvedValue(new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n',
      { headers: { 'content-type': 'text/event-stream' } }));
    const response = await onRequestPost(context({ ...body, stream: true }));
    const output = await response.text();
    expect(output).toContain('Career AI stream failed');
    expect(output).not.toContain('[DONE]');
  });
  it('completes a confirmed terminal event without waiting for transport closure', async () => {
    let provider: ReadableStreamDefaultController<Uint8Array>;
    let cancelled = false;
    io.provider.mockResolvedValue(new Response(new ReadableStream<Uint8Array>({ start(controller) {
      provider = controller;
      controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"complete"}}]}\n\n'
        + 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n'));
    }, cancel() { cancelled = true; } }), { headers: { 'content-type': 'text/event-stream' } }));
    const response = await onRequestPost(context({ ...body, stream: true }));
    let output = '';
    const reading = response.text().then(value => { output = value; });
    try {
      await vi.waitFor(() => expect(output).toContain('[DONE]'), { timeout: 250 });
      expect(output).toContain('complete');
    } finally {
      if (!cancelled) provider!.close();
      await reading;
    }
  });
});
