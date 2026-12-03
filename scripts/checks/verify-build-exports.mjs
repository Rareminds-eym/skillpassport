import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileEnvironment } from '../lib/compile-environment.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
assert.ok(!process.env.BROWSERSLIST_IGNORE_OLD_DATA, 'Browser-data verification requires stale-data warnings to remain enabled.');
const resolutionFailure = output => {
  // Include module paths only; compiler output may otherwise expose environment values.
  const match = output.match(/(?:Could not resolve|Failed to resolve import|Cannot find module|Cannot find package|Could not load) ["'`]([@A-Za-z0-9_./-]+)["'`]/);
  const codes = [...new Set(output.match(/\[[A-Z][A-Z_]+\]/g) ?? [])];
  const missing = output.match(/ENOENT[^\n]*['"]([@A-Za-z0-9_./-]+)['"]/);
  return `${match ? ` Unresolved module: ${match[1]}.` : ''}${missing ? ` Missing path: ${missing[1]}.` : ''}${codes.length ? ` Diagnostic codes: ${codes.join(', ')}.` : ''}`;
};
const buildFailure = result => {
  const output = (result.stdout + result.stderr).replace(/\x1b\[[0-9;]*m/g, '');
  let message = output.match(/(?:Error:|FATAL ERROR:|error:) ([^\n]+)/)?.[1] ?? result.stderr.slice(-2000);
  for (const [key, value] of Object.entries(process.env)) {
    if (/(?:KEY|TOKEN|SECRET|PASSWORD)/i.test(key) && value) message = message.replaceAll(value, '[redacted]');
  }
  message = message.replace(/https?:\/\/[^\s]+/g, '[URL redacted]').replace(/[A-Za-z0-9+/_=-]{32,}/g, '[opaque value redacted]').replace(/\s+/g, ' ').slice(0, 1600);
  return ` exit=${result.status}; signal=${result.signal}; code=${result.error?.code ?? 'none'}.${resolutionFailure(output)}${message ? ` ${message}` : ''}`;
};
const hasNamespaceConflict = output => output.includes('[NAMESPACE_CONFLICT]');
const hasDeprecatedChunkingWarning = output => /manualChunks[^\n]*(?:deprecated|removed)|(?:deprecated|removed)[^\n]*manualChunks/i.test(output);
const hasLegacyConfigWarning = output => output.includes('Both esbuild and oxc options were set') ||
  output.includes("unsupported by `configLoader: 'native'`");
const hasStaleBrowserDataWarning = output => /Browserslist:.*(?:caniuse-lite|browsers data).*(?:old|outdated)/i.test(output);
// Positive and negative controls keep a broken warning detector from certifying a build.
assert.equal(hasDeprecatedChunkingWarning('output.manualChunks is deprecated; use codeSplitting'), true);
assert.equal(hasDeprecatedChunkingWarning('Deprecated: output.manualChunks'), true);
assert.equal(hasDeprecatedChunkingWarning('build completed'), false);
assert.equal(hasNamespaceConflict('[NAMESPACE_CONFLICT] duplicate export'), true);
assert.equal(hasNamespaceConflict('build completed'), false);
assert.equal(hasLegacyConfigWarning('Both esbuild and oxc options were set'), true);
assert.equal(hasLegacyConfigWarning("features that are unsupported by `configLoader: 'native'`"), true);
assert.equal(hasLegacyConfigWarning('build completed'), false);
assert.equal(hasStaleBrowserDataWarning('Browserslist: browsers data (caniuse-lite) is 6 months old.'), true);
assert.equal(hasStaleBrowserDataWarning('Browserslist: caniuse-lite is outdated.'), true);
assert.equal(hasStaleBrowserDataWarning('build completed'), false);
const output = mkdtempSync(join(tmpdir(), 'skillpassport-exports-'));
try {
  for (const mode of ['development', 'qa', 'production']) {
    const result = spawnSync(process.execPath, [
      '--input-type=module', '-e',
      "import { compileFrontend } from './scripts/lib/compile-environment.mjs'; await compileFrontend({ root: process.cwd(), mode: process.argv[1], outDir: process.argv[2] });",
      mode, join(output, mode),
    ], { cwd: root, env: compileEnvironment(process.env), encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 120000 });
    if (result.error || result.status !== 0) throw new Error(`${mode} build failed.${buildFailure(result)}`);
    if (hasDeprecatedChunkingWarning(result.stdout + result.stderr)) throw new Error(`${mode} build uses deprecated manual chunking.`);
    if (hasNamespaceConflict(result.stdout + result.stderr)) throw new Error(`${mode} build has ambiguous namespace exports.`);
    if (hasLegacyConfigWarning(result.stdout + result.stderr)) throw new Error(`${mode} build has legacy transform or config-loader warnings.`);
    if (hasStaleBrowserDataWarning(result.stdout + result.stderr)) throw new Error(`${mode} build has stale Browserslist data warnings.`);
    console.log(`${mode}: build passed with zero namespace, transform-overlap, native-loader, or stale browser-data warnings`);
  }
  const functions = spawnSync(process.execPath, [
    join(root, 'node_modules/wrangler/bin/wrangler.js'), 'pages', 'functions', 'build', '--outdir', join(output, 'functions'),
  ], { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 120000 });
  if (functions.error || functions.status !== 0) throw new Error('Pages Functions compilation failed; no deployment was attempted.');
  console.log('Pages Functions: local compilation passed');
  console.log('BUILD_EXPORTS_VERIFIED');
} finally {
  rmSync(output, { recursive: true, force: true });
}
