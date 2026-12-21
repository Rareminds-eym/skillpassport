// JWT metadata classifies public credentials; it does not authenticate them.
export function validateFrontendEnvironment(env) {
  if (env.VITE_SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('Remove VITE_SUPABASE_SERVICE_ROLE_KEY: service credentials must never be frontend variables.');
  }
  const publicKey = env.VITE_SUPABASE_ANON_KEY;
  if (!publicKey) throw new Error('Set VITE_SUPABASE_ANON_KEY for the frontend build.');
  if (env.SUPABASE_ANON_KEY && env.SUPABASE_ANON_KEY !== publicKey) {
    throw new Error('VITE_SUPABASE_ANON_KEY and SUPABASE_ANON_KEY conflict; configure the same public key.');
  }
  if (publicKey.trim().startsWith('sb_secret_')) {
    throw new Error('Use a public Supabase publishable or anon key; secret keys must never be frontend variables.');
  }
  if (/\s/.test(publicKey)) throw new Error('The Supabase public key is malformed.');
  let payload;
  const publishablePrefix = 'sb_publishable_';
  if (!publicKey.startsWith(publishablePrefix) || publicKey.length === publishablePrefix.length) {
    const segments = publicKey.split('.');
    if (segments.length !== 3 || segments.some(segment => !segment)) {
      throw new Error('Use a Supabase publishable or legacy anon key.');
    }
    try { payload = JSON.parse(Buffer.from(segments[1], 'base64url').toString()); }
    catch { throw new Error('The Supabase public key is malformed.'); }
    if (!payload || payload.role !== 'anon' || (payload.ref !== undefined && typeof payload.ref !== 'string')) {
      throw new Error('Use the selected Supabase project’s public anon key.');
    }
  }
  let databaseUrl;
  try { databaseUrl = new URL(env.VITE_SUPABASE_URL); }
  catch { throw new Error('Set VITE_SUPABASE_URL to a valid HTTP or HTTPS URL.'); }
  if (!['http:', 'https:'].includes(databaseUrl.protocol) || databaseUrl.username || databaseUrl.password) {
    throw new Error('VITE_SUPABASE_URL must use HTTP or HTTPS without embedded credentials.');
  }
  return payload;
}
