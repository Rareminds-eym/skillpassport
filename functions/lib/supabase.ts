import { createClient, SupabaseClient } from '@supabase/supabase-js';
import type { PagesEnv } from './types';

/**
 * The database is reached only from these server-side Functions, with the
 * secret API key (`sb_secret_...`). It runs as `service_role` and bypasses
 * Row Level Security, so every caller must authorize the request first.
 */
type SupabaseKeyEnv = Pick<PagesEnv, 'SUPABASE_URL' | 'SUPABASE_SECRET_KEY'>;
type SupabaseConfig = { url: string; key: string };

function requireSecretConfig(env: SupabaseKeyEnv): SupabaseConfig {
  const url = env.SUPABASE_URL;
  const key = env.SUPABASE_SECRET_KEY;
  if (!url || !key) {
    throw new Error('Missing required Supabase environment variables (SUPABASE_URL, SUPABASE_SECRET_KEY)');
  }
  return { url, key };
}

function createSecretClient({ url, key }: SupabaseConfig): SupabaseClient {
  // Supplying the token disables the SDK's Supabase Auth client (SSO owns identity).
  // The gateway accepts the API key as Bearer only because it equals the apikey header.
  return createClient(url, key, { accessToken: async () => key });
}

/** Secret-key client. Use only after the request has been authorized. */
export function getServiceClient(env: SupabaseKeyEnv): SupabaseClient {
  return createSecretClient(requireSecretConfig(env));
}

/** Same client as {@link getServiceClient}; both names are used across Functions. */
export const createSupabaseAdminClient = getServiceClient;

/**
 * Base URL and headers for direct PostgREST calls with the secret key.
 * API keys are not JWTs, so they travel only in the `apikey` header.
 */
export function supabaseSecretRest(env: SupabaseKeyEnv): { restUrl: string; headers: { apikey: string } } {
  const { url, key } = requireSecretConfig(env);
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
