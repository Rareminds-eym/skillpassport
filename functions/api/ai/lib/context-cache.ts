export interface ContextCacheBinding {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options: { expirationTtl: number }): Promise<void>;
}
export interface ContextCacheScope {
  platform: string; environment: string; backend: string; actor: string; subject: string; tenant?: string;
}
const TTL_SECONDS = 120;
const MAX_BYTES = 256 * 1024;
async function bounded<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Context cache dependency timeout')), 1000);
    })]);
  } finally { if (timer !== undefined) clearTimeout(timer); }
}
const hash = async (value: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))].map(v => v.toString(16).padStart(2, '0')).join('');

/** Private backend context only. Authorization precedes this call on every request.
 * Context may remain stale until its fixed expiry; hits do not extend its lifetime.
 */
export async function cachedContext<T>(args: {
  cache?: ContextCacheBinding; scope: ContextCacheScope; version: string;
  load: () => Promise<{ value: T; cacheable: boolean }>;
  validate: (value: unknown) => boolean;
  now?: () => number;
}): Promise<T> {
  const now = args.now ?? Date.now;
  const fresh = async () => (await args.load()).value;
  if (!args.cache || !args.scope.environment || !args.scope.backend || !args.scope.actor || !args.scope.subject) return fresh();
  const identity = JSON.stringify([args.version, args.scope.platform, args.scope.environment, args.scope.backend,
    args.scope.actor, args.scope.subject, args.scope.tenant ?? null]);
  const key = `ai-context:v2:${await hash(identity)}`;
  try {
    const raw = await bounded(args.cache.get(key));
    if (raw && new TextEncoder().encode(raw).byteLength <= MAX_BYTES) {
      const entry = JSON.parse(raw) as { identity?: unknown; createdAt?: unknown; expiresAt?: unknown; payload?: unknown; checksum?: unknown };
      if (entry.identity === await hash(identity) && typeof entry.createdAt === 'number' && typeof entry.expiresAt === 'number'
          && entry.createdAt <= now() && entry.expiresAt > now() && entry.expiresAt - entry.createdAt === TTL_SECONDS * 1000
          && typeof entry.payload === 'string' && entry.checksum === await hash(entry.payload)) {
        const value: unknown = JSON.parse(entry.payload);
        if (args.validate(value)) return value as T;
      }
    }
  } catch { /* Cache failure/corruption never replaces canonical context loading. */ }
  const result = await args.load();
  if (result.cacheable && args.validate(result.value)) {
    try {
      const payload = JSON.stringify(result.value); const createdAt = now();
      const entry = JSON.stringify({ identity: await hash(identity), createdAt, expiresAt: createdAt + TTL_SECONDS * 1000,
        payload, checksum: await hash(payload) });
      if (new TextEncoder().encode(entry).byteLength <= MAX_BYTES) await bounded(args.cache.put(key, entry, { expirationTtl: TTL_SECONDS }));
    } catch { /* Failed writes do not fail an otherwise valid request. */ }
  }
  return result.value;
}
