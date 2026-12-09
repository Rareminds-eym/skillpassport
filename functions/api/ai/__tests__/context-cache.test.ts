import { describe, expect, it, vi } from 'vitest';
import { cachedContext } from '../lib/context-cache';

function setup() {
  const rows = new Map<string, string>(); let time = 1000000;
  const cache = { get: vi.fn(async (key: string) => rows.get(key) ?? null),
    put: vi.fn(async (key: string, value: string, _options: unknown) => { rows.set(key, value); }) };
  const args = { cache, version: 'career/1', scope: { platform: 'skillpassport', environment: 'test', backend: 'db-a', actor: 'u', subject: 'u' },
    load: vi.fn(async () => ({ value: { name: 'Private learner' }, cacheable: true })),
    validate: (value: unknown) => !!value && typeof value === 'object' && typeof (value as { name?: unknown }).name === 'string', now: () => time };
  return { args, rows, setTime: (value: number) => { time = value; } };
}
describe('private expiry-based context cache', () => {
  it('reuses a fresh snapshot without reloading its sources', async () => {
    const { args } = setup(); expect(await cachedContext(args)).toEqual({ name: 'Private learner' });
    expect(await cachedContext(args)).toEqual({ name: 'Private learner' });
    expect(args.load).toHaveBeenCalledTimes(1);
    expect(args.cache.put.mock.calls[0]![2]).toEqual({ expirationTtl: 120 });
    expect(args.cache.put.mock.calls[0]![0]).not.toContain('Private learner');
  });
  it.each(['actor', 'subject', 'environment', 'backend', 'platform', 'tenant'] as const)('isolates %s', async field => {
    const { args } = setup(); await cachedContext(args);
    await cachedContext({ ...args, scope: { ...args.scope, [field]: 'different' } });
    expect(args.load).toHaveBeenCalledTimes(2);
  });
  it('changes keys on schema version changes', async () => {
    const { args } = setup(); await cachedContext(args);
    await cachedContext({ ...args, version: 'career/2' });
    expect(args.load).toHaveBeenCalledTimes(2);
  });
  it('does not extend expiry on a hit and reloads at the expiry boundary', async () => {
    const { args, setTime } = setup(); await cachedContext(args);
    setTime(1119999); await cachedContext(args);
    expect(args.cache.put).toHaveBeenCalledTimes(1);
    setTime(1120000); await cachedContext(args);
    expect(args.load).toHaveBeenCalledTimes(2);
  });
  it.each(['expired', 'future', 'checksum', 'invalid-json', 'scope'])( 'ignores %s cache entries', async kind => {
    const { args, rows, setTime } = setup(); await cachedContext(args);
    const [key, raw] = [...rows][0]!; const entry = JSON.parse(raw);
    if (kind === 'expired') setTime(1120001);
    if (kind === 'future') setTime(999999);
    if (kind === 'checksum') entry.payload = '{"name":"tampered"}';
    if (kind === 'scope') entry.identity = 'wrong';
    rows.set(key, kind === 'invalid-json' ? '{' : JSON.stringify(entry));
    await cachedContext(args); expect(args.load).toHaveBeenCalledTimes(2);
  });
  it('does not cache failed/partial source reads or oversized snapshots', async () => {
    const { args } = setup();
    args.load.mockResolvedValueOnce({ value: { name: 'partial' }, cacheable: false });
    await cachedContext(args); expect(args.cache.put).not.toHaveBeenCalled();
    args.load.mockResolvedValueOnce({ value: { name: 'x'.repeat(300000) }, cacheable: true });
    await cachedContext(args); expect(args.cache.put).not.toHaveBeenCalled();
  });
  it('bypasses caching without a binding or scope', async () => {
    const { args } = setup();
    await cachedContext({ ...args, cache: undefined });
    await cachedContext({ ...args, scope: { ...args.scope, environment: '' } });
    expect(args.cache.get).not.toHaveBeenCalled();
  });
  it('serves canonical context during KV read/write outages', async () => {
    const { args } = setup();
    args.cache.get.mockRejectedValue(new Error('unavailable')); args.cache.put.mockRejectedValue(new Error('unavailable'));
    expect(await cachedContext(args)).toEqual({ name: 'Private learner' });
  });
  it('bounds a hung KV read instead of blocking canonical context', async () => {
    const { args } = setup();
    args.cache.get.mockImplementation(async () => new Promise<string | null>(() => undefined));
    expect(await cachedContext(args)).toEqual({ name: 'Private learner' });
  });
});
