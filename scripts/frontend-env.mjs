// The browser never talks to Supabase: data access goes through Pages Functions.
// Reject any Supabase variable or secret key that Vite could inline into the bundle.
export function validateFrontendEnvironment(env) {
  const names = Object.keys(env).filter(name => name.startsWith('VITE_'));
  const secrets = names.filter(name => String(env[name] ?? '').trim().startsWith('sb_secret_'));
  if (secrets.length) {
    throw new Error(`Remove ${secrets.join(', ')}: Supabase secret keys must never be frontend variables.`);
  }
  const supabase = names.filter(name => name.startsWith('VITE_SUPABASE_'));
  if (supabase.length) {
    throw new Error(`Remove ${supabase.join(', ')}: the frontend does not connect to Supabase.`);
  }
}
