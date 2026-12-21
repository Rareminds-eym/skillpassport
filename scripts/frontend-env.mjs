const FRONTEND_SUPABASE_VARIABLES = new Set(['VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY']);
const PUBLISHABLE_KEY = /^sb_publishable_[A-Za-z0-9_-]+$/;

// Publishable keys are public by design; this blocks secret, legacy or malformed keys from the bundle.
export function validateFrontendEnvironment(env) {
  const names = Object.keys(env).filter(name => name.startsWith('VITE_'));
  const secrets = names.filter(name => String(env[name] ?? '').trim().startsWith('sb_secret_'));
  if (secrets.length) {
    throw new Error(`Remove ${secrets.join(', ')}: Supabase secret keys must never be frontend variables.`);
  }
  const unsupported = names.filter(name => name.startsWith('VITE_SUPABASE_') && !FRONTEND_SUPABASE_VARIABLES.has(name));
  if (unsupported.length) {
    throw new Error(`Remove ${unsupported.join(', ')}: the frontend accepts only ${[...FRONTEND_SUPABASE_VARIABLES].join(' and ')}.`);
  }
  const publicKey = env.VITE_SUPABASE_PUBLISHABLE_KEY;
  if (!publicKey) throw new Error('Set VITE_SUPABASE_PUBLISHABLE_KEY for the frontend build.');
  if (env.SUPABASE_PUBLISHABLE_KEY && env.SUPABASE_PUBLISHABLE_KEY !== publicKey) {
    throw new Error('VITE_SUPABASE_PUBLISHABLE_KEY and SUPABASE_PUBLISHABLE_KEY conflict; configure the same publishable key.');
  }
  if (!PUBLISHABLE_KEY.test(publicKey)) {
    throw new Error('VITE_SUPABASE_PUBLISHABLE_KEY must be a Supabase publishable key.');
  }
  let databaseUrl;
  try { databaseUrl = new URL(env.VITE_SUPABASE_URL); }
  catch { throw new Error('Set VITE_SUPABASE_URL to a valid HTTP or HTTPS URL.'); }
  if (!['http:', 'https:'].includes(databaseUrl.protocol) || databaseUrl.username || databaseUrl.password) {
    throw new Error('VITE_SUPABASE_URL must use HTTP or HTTPS without embedded credentials.');
  }
}
