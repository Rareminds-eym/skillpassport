// Explicit isolated build fixtures. These values never authenticate to a service.
export function compileEnvironment(environment) {
  return {
    ...Object.fromEntries(Object.entries(environment).filter(([key]) => !key.startsWith('VITE_') && !key.startsWith('SUPABASE_'))),
    VITE_SUPABASE_URL: 'https://compile-fixture.invalid',
    VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_compile_fixture',
  };
}

/** Compile verification fixtures without reading any application env files. */
export async function compileFrontend({ root, mode, outDir }) {
  const { build } = await import('vite');
  return build({ root, mode, envDir: false, build: { outDir } });
}
