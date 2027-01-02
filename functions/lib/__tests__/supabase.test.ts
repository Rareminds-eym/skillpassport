// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createSupabaseAdminClient, getServiceClient, supabaseSecretRest } from '../supabase';
import type { PagesEnv } from '../types';

const env = {
  SUPABASE_URL: 'https://database.example.test',
  SUPABASE_SECRET_KEY: 'sb_secret_test_fixture',
} as PagesEnv;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Database clients bypass built-in authentication', () => {
  for (const [name, factory] of [
    ['admin', () => createSupabaseAdminClient(env)],
    ['service helper', () => getServiceClient(env)],
  ] as const) {
    it(`${name} preserves database API headers without creating a GoTrue client`, async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('[]', {
        headers: { 'Content-Type': 'application/json' },
      }));
      const client = factory();
      expect(() => client.auth.getSession()).toThrow('configured with the accessToken option');
      const { error } = await client.from('users').select('id');
      expect(error).toBeNull();
      expect(fetchSpy).toHaveBeenCalledOnce();
      const [url, options] = fetchSpy.mock.calls[0];
      expect(String(url)).toBe('https://database.example.test/rest/v1/users?select=id');
      const headers = new Headers(options?.headers);
      expect(headers.get('Authorization')).toBe(`Bearer ${env.SUPABASE_SECRET_KEY}`);
      expect(headers.get('apikey')).toBe(env.SUPABASE_SECRET_KEY);
    });
  }

  it('direct PostgREST callers send the secret key only in the apikey header', () => {
    expect(supabaseSecretRest(env)).toEqual({
      restUrl: 'https://database.example.test/rest/v1',
      headers: { apikey: env.SUPABASE_SECRET_KEY },
    });
  });

  it('names the missing secret key', () => {
    const withoutKey = { ...env, SUPABASE_SECRET_KEY: undefined };
    expect(() => createSupabaseAdminClient(withoutKey)).toThrow('SUPABASE_SECRET_KEY');
    expect(() => getServiceClient(withoutKey)).toThrow('SUPABASE_SECRET_KEY');
    expect(() => supabaseSecretRest(withoutKey)).toThrow('SUPABASE_SECRET_KEY');
  });

  it('the frontend has no Supabase client', () => {
    expect(existsSync(fileURLToPath(new URL('../../../src/shared/api/supabaseClient.ts', import.meta.url).href))).toBe(false);
  });
});
