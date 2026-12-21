import { createClient, SupabaseClient } from '@supabase/supabase-js';
import type { PagesEnv } from './types';

/**
 * Supabase API keys: the publishable key resolves to the `anon` role (RLS applies);
 * a secret key resolves to `service_role` and bypasses RLS.
 */
type SupabaseKeyName = 'SUPABASE_PUBLISHABLE_KEY' | 'SUPABASE_SECRET_KEY';
type SupabaseKeyEnv = Pick<PagesEnv, 'SUPABASE_URL' | 'VITE_SUPABASE_URL' | SupabaseKeyName>;
type SupabaseConfig = { url: string; key: string };
function requireSupabaseConfig(
  url: string | undefined,
  env: SupabaseKeyEnv,
  keyName: SupabaseKeyName,
): SupabaseConfig {
  const key = env[keyName];
  if (!url || !key) {
    throw new Error(`Missing required Supabase environment variables (SUPABASE_URL, ${keyName})`);
  }
  return { url, key };
}

function createKeyedClient({ url, key }: SupabaseConfig): SupabaseClient {
  // Supplying the token disables the SDK's Supabase Auth client (SSO owns identity).
  // The gateway accepts the API key as Bearer only because it equals the apikey header.
  return createClient(url, key, { accessToken: async () => key });
}

/** Client using the publishable key. Row Level Security applies. */
export function createSupabaseClient(env: SupabaseKeyEnv): SupabaseClient {
  return createKeyedClient(requireSupabaseConfig(env.SUPABASE_URL || env.VITE_SUPABASE_URL, env, 'SUPABASE_PUBLISHABLE_KEY'));
}

/**
 * Client using the secret key. Bypasses Row Level Security: use only in
 * server-side Pages Functions after the request has been authorized.
 */
export function createSupabaseAdminClient(env: SupabaseKeyEnv): SupabaseClient {
  return createKeyedClient(requireSupabaseConfig(env.SUPABASE_URL || env.VITE_SUPABASE_URL, env, 'SUPABASE_SECRET_KEY'));
}

/** Secret-key client reading SUPABASE_URL only; otherwise as {@link createSupabaseAdminClient}. */
export function getServiceClient(env: SupabaseKeyEnv): SupabaseClient {
  return createKeyedClient(requireSupabaseConfig(env.SUPABASE_URL, env, 'SUPABASE_SECRET_KEY'));
}

/**
 * Base URL and headers for direct PostgREST calls with the secret key.
 * API keys are not JWTs, so they travel only in the `apikey` header.
 */
export function supabaseSecretRest(env: SupabaseKeyEnv): { restUrl: string; headers: { apikey: string } } {
  const { url, key } = requireSupabaseConfig(env.SUPABASE_URL, env, 'SUPABASE_SECRET_KEY');
  return { restUrl: `${url}/rest/v1`, headers: { apikey: key } };
}

/**
 * Extract authorization token from request headers
 */
export function getAuthToken(request: Request): string | null {
  const authHeader = request.headers.get('authorization');
  if (!authHeader) return null;

  const parts = authHeader.split(' ');
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') {
    return null;
  }

  return parts[1];
}
