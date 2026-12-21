// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { APIError } from 'openai/error';
const io = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('@/shared/api/ssoClient', () => ({ ssoClient: { fetch: io.fetch } }));
import { careerPathCompletion } from '../careerPathCompletion';
import { generateCareerPath, generateCareerPathStreaming, generateRoleResponsibilities, generateIndustryDemand } from '../aiCareerPathService';
const messages: [{ role: 'system'; content: string }, { role: 'user'; content: string }] = [
  { role: 'system', content: 'Synthetic instruction' }, { role: 'user', content: 'Synthetic profile' },
];
const learner = { id: 'synthetic', name: 'Synthetic', email: 'learner@fixture.invalid', dept: 'Computing', college: 'Synthetic College' };
const completion = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { headers: { 'content-type': 'application/json' } });
beforeEach(() => { vi.clearAllMocks(); io.fetch.mockImplementation(async () => completion('{}')); });

describe('authenticated browser Career AI transport', () => {
  it('sends only the bounded operation and messages through SSO', async () => {
    await careerPathCompletion('career-path', messages);
    const [url, options] = io.fetch.mock.calls[0];
    expect(url).toBe('/api/career/path-completion');
    expect(JSON.parse(options.body)).toEqual({ operation: 'career-path', messages, stream: false });
    expect(new Headers(options.headers).has('authorization')).toBe(false);
  });
  it('surfaces configuration errors through the existing API error contract', async () => {
    io.fetch.mockImplementation(async () => new Response(JSON.stringify({ error: { code: 'AI_NOT_CONFIGURED', message: 'AI service not configured' } }), { status: 500 }));
    await expect(careerPathCompletion('career-path', messages)).rejects.toBeInstanceOf(APIError);
    await expect(generateCareerPath(learner)).rejects.toThrow('AI service not configured');
  });
  it('rejects malformed successful completion envelopes', async () => {
    io.fetch.mockResolvedValue(new Response('{"unexpected":true}'));
    await expect(careerPathCompletion('career-path', messages)).rejects.toThrow();
  });
  it('keeps the existing responsibility and industry error policies', async () => {
    io.fetch.mockRejectedValue(new TypeError('fetch failed'));
    expect(await generateRoleResponsibilities('Synthetic Engineer', 'Computing')).toHaveLength(3);
    expect(await generateIndustryDemand('Synthetic Engineer', 'Computing')).toHaveProperty('demandLevel');
  });
  it('preserves public service integration and successful response parsing', async () => {
    io.fetch.mockImplementation(async (_url: string, options: RequestInit) => {
      const { operation } = JSON.parse(String(options.body));
      return completion(operation === 'responsibilities' ? '["Design reliable systems","Build effective tools","Analyze useful results"]'
        : operation === 'industry-demand' ? '{"description":"Synthetic demand","demandLevel":"High","demandPercentage":75}' : '{}');
    });
    expect(await generateCareerPath(learner)).toHaveProperty('learnerName', learner.name);
    expect(await generateRoleResponsibilities('Synthetic Engineer', 'Computing')).toHaveLength(3);
    expect(await generateIndustryDemand('Synthetic Engineer', 'Computing')).toMatchObject({ demandLevel: 'High', demandPercentage: 75 });
    expect(io.fetch.mock.calls.map(([, options]) => JSON.parse(options.body).operation)).toEqual(['career-path', 'responsibilities', 'industry-demand']);
  });
  it('parses fragmented SSE through the SDK and preserves the public text generator', async () => {
    io.fetch.mockImplementation(async () => new Response(new ReadableStream<Uint8Array>({ start(controller) {
      const text = 'data: {"choices":[{"delta":{"content":"first"}}]}\n\ndata: {"choices":[{"delta":{"content":"second"}}]}\n\ndata: [DONE]\n\n';
      for (let index = 0; index < text.length; index += 7) controller.enqueue(new TextEncoder().encode(text.slice(index, index + 7)));
      controller.close();
    } }), { headers: { 'content-type': 'text/event-stream' } }));
    const received: string[] = [];
    for await (const value of await generateCareerPathStreaming(learner)) received.push(value);
    expect(received).toEqual(['first', 'second']);
    expect(JSON.parse(io.fetch.mock.calls[0][1].body)).toMatchObject({ operation: 'career-path', stream: true });
  });
  it('cancels the response body when the consumer stops reading', async () => {
    const cancel = vi.fn();
    io.fetch.mockImplementation(async () => new Response(new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'));
    }, cancel }), { headers: { 'content-type': 'text/event-stream' } }));
    for await (const value of await generateCareerPathStreaming(learner)) {
      expect(value).toBe('partial');
      break;
    }
    expect(cancel).toHaveBeenCalledTimes(1);
  });
  it('surfaces a sanitized stream error after partial content', async () => {
    io.fetch.mockImplementation(async () => new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'
      + 'data: {"error":{"message":"Career AI stream failed"}}\n\n', { headers: { 'content-type': 'text/event-stream' } }));
    const stream = await generateCareerPathStreaming(learner);
    expect(await stream.next()).toMatchObject({ value: 'partial', done: false });
    await expect(stream.next()).rejects.toThrow('Career AI stream failed');
  });
});
