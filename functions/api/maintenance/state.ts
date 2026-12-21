import { createSupabaseClient, getServiceClient } from '../../lib/supabase'
import type { PagesEnv, PagesFunction } from '../../lib/types'
import { jsonResponse } from '../../lib/response'

/**
 * GET /api/maintenance/state — public maintenance status.
 *
 * Without a bypass header the response is `{ maintenance_mode }`, identical for
 * every visitor, so it is shared through the edge cache. With the
 * `X-Maintenance-Bypass` header the server compares the presented code to the
 * stored token and adds `bypass_valid`; that response is never cached. The
 * stored token itself never leaves the server.
 */

const MAINTENANCE_MODE_KEY = 'maintenance_mode'
const BYPASS_TOKEN_KEY = 'maintenance_bypass_token'
const BYPASS_HEADER = 'X-Maintenance-Bypass'
/** How long the shared public response stays in the edge cache. */
const PUBLIC_STATE_CACHE_SECONDS = 30
const NO_STORE = { 'Cache-Control': 'no-store' }

async function sha256(value: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
}

/** Constant-time comparison; hashing first makes both inputs the same length. */
async function matchesBypassToken(presented: string, stored: string): Promise<boolean> {
  const [presentedHash, storedHash] = await Promise.all([sha256(presented), sha256(stored)])
  return crypto.subtle.timingSafeEqual(presentedHash, storedHash)
}

function publicStateCacheKey(request: Request): Request {
  const url = new URL(request.url)
  url.search = ''
  return new Request(url.toString(), { method: 'GET' })
}

export const onRequestGet: PagesFunction<PagesEnv> = async (context) => {
  const { request, env } = context
  try {
    const presentedToken = request.headers.get(BYPASS_HEADER)

    if (presentedToken === null) {
      const cache = caches.default
      const cacheKey = publicStateCacheKey(request)
      const cached = await cache.match(cacheKey)
      if (cached) {
        return jsonResponse(await cached.json(), 200, NO_STORE)
      }

      const { data, error } = await createSupabaseClient(env)
        .from('app_config')
        .select('value')
        .eq('key', MAINTENANCE_MODE_KEY)
        .maybeSingle()

      if (error) {
        return jsonResponse({ error: 'Failed to fetch maintenance config' }, 500, NO_STORE)
      }

      const body = { maintenance_mode: data?.value ?? 'false' }
      context.waitUntil(cache.put(cacheKey, new Response(JSON.stringify(body), {
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': `max-age=${PUBLIC_STATE_CACHE_SECONDS}`,
        },
      })))
      return jsonResponse(body, 200, NO_STORE)
    }

    const { data, error } = await getServiceClient(env)
      .from('app_config')
      .select('key, value')
      .in('key', [MAINTENANCE_MODE_KEY, BYPASS_TOKEN_KEY])

    if (error) {
      return jsonResponse({ error: 'Failed to fetch maintenance config' }, 500, NO_STORE)
    }

    const modeConfig = data?.find(d => d.key === MAINTENANCE_MODE_KEY)
    const storedToken = data?.find(d => d.key === BYPASS_TOKEN_KEY)?.value

    return jsonResponse({
      maintenance_mode: modeConfig?.value ?? 'false',
      bypass_valid: typeof storedToken === 'string' && storedToken.length > 0
        ? await matchesBypassToken(presentedToken, storedToken)
        : false,
    }, 200, NO_STORE)
  } catch {
    return jsonResponse({ error: 'Internal server error' }, 500, NO_STORE)
  }
}
