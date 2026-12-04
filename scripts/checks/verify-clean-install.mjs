import assert from 'node:assert/strict';
import { compileEnvironment } from '../lib/compile-environment.mjs';
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const root = fileURLToPath(new URL('../../', import.meta.url));
export const isolatedFiles = ['package.json', 'package-lock.json', 'vite.config.ts', 'vitest.config.js', 'vitest.ci.config.js', 'tsconfig.node.json',
    'tsconfig.json', 'tsconfig.app.json', 'tsconfig.functions.json', 'index.html', 'postcss.config.js', 'tailwind.config.js',
    'wrangler.toml', 'wrangler.dev.toml', 'wrangler.qa.toml',
    'scripts/build-pages.mjs', 'scripts/__tests__/pages-config.test.mjs', 'scripts/__tests__/clean-install-inputs.test.mjs', 'scripts/checks/verify-clean-install.mjs', 'scripts/checks/qa-proof-followups.mjs', 'scripts/frontend-env.mjs', 'scripts/frontend-env.d.mts', 'scripts/lib/compile-environment.mjs', 'scripts/lib/browser-artifact.mjs', 'scripts/__tests__/browser-artifact.test.mjs', 'scripts/__tests__/vite-build.test.mjs',
    'scripts/checks/verify-build-exports.mjs', 'scripts/checks/verify-pages-context-imports.mjs',
    'scripts/checks/verify-auth-guard-contracts.mjs', 'scripts/checks/verify-course-contracts.mjs',
    'scripts/checks/verify-course-progress-contracts.mjs',
    'scripts/checks/verify-course-progress-access.mjs',
    'scripts/checks/verify-course-progress-query.mjs',
    'scripts/checks/verify-course-playback-contracts.mjs',
    'scripts/checks/verify-course-catalog-contracts.mjs',
    'scripts/checks/verify-course-matching-contracts.mjs', 'scripts/checks/verify-admin-unused-imports.mjs', 'scripts/checks/verify-local-type-owners.mjs',
    'scripts/checks/verify-shared-utility-contracts.mjs',
    'scripts/checks/verify-entity-model-contracts.mjs',
    'scripts/checks/verify-curricular-contracts.mjs',
    'scripts/checks/verify-curricular-security.mjs',
    'scripts/checks/verify-career-path-server.mjs',
    'scripts/checks/verify-role-loading.mjs', 'scripts/checks/verify-educator-review.mjs', 'scripts/checks/verify-dashboard-contracts.mjs',
    'scripts/__tests__/verification-fixtures.test.mjs', 'scripts/__tests__/ci-workflow.test.mjs',
    'scripts/checks/verify-ci-build.mjs', '.github/workflows/ci.yml', 'eslint.config.js', '.kiro/eslint/fsd-rules.js',
    '.kiro/eslint/import-plugin.js', 'scripts/__tests__/eslint-imports.test.mjs'];
export const isolatedDirectories = ['src', 'public', 'functions', 'shared', 'workspace-support', 'scripts/checks/fixtures'];
export const installationTimeoutMs = 90000;
export function ciTimeoutMs() {
  const workflow = parse(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'));
  const minutes = workflow.jobs['verify-build']['timeout-minutes'];
  assert.ok(Number.isSafeInteger(minutes) && minutes > 0, 'CI must declare a positive verification timeout');
  return minutes * 60000;
}

export function verifyCleanInstall() {
  const directory = mkdtempSync(join(tmpdir(), 'skillpassport-clean-install-'));
  const originalLock = readFileSync(join(root, 'package-lock.json'));
  const buildEnvironment = compileEnvironment(process.env);
  const copy = name => {
    const target = join(directory, name);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(root, name), target);
  };
  const run = (command, args, label, timeout = installationTimeoutMs) => {
    const result = spawnSync(command, args, {
      cwd: directory, env: buildEnvironment, encoding: 'utf8', timeout, maxBuffer: 4 * 1024 * 1024,
    });
    // npm diagnostics can contain private registry information; never echo them.
    if (result.error || result.status !== 0) {
      const detail = args[0] === 'scripts/checks/verify-build-exports.mjs' ? result.stderr.match(/^Error: ([^\n]+)/m)?.[1]
        : args[0] === 'scripts/checks/verify-ci-build.mjs' ? result.stderr.match(/^CI verification failed: [^\n]+/m)?.[0] : undefined;
      const progress = [...(result.stdout ?? '').matchAll(/^Verified: ([A-Za-z /-]+)$/gm)].at(-1)?.[1];
      const termination = result.error?.code === 'ETIMEDOUT' ? 'timeout' : result.signal ? 'signal' : 'exit';
      throw new Error(`${label} failed (${termination} ${result.status ?? 'unavailable'}).${detail ? ` ${detail}` : ''}${progress ? ` Last verified stage: ${progress}.` : ''}`);
    }
    console.log(`Verified: ${label}`);
  };
  try {
    for (const name of isolatedFiles) copy(name);
    for (const name of isolatedDirectories) {
      cpSync(join(root, name), join(directory, name), {
        recursive: true,
        filter(source) {
          assert.equal(lstatSync(source).isSymbolicLink(), false, 'Isolated source must not link back to the original checkout.');
          return true;
        },
      });
    }
    if (existsSync(join(root, '.npmrc'))) {
      copy('.npmrc');
      chmodSync(join(directory, '.npmrc'), 0o600);
    }
    // Disable lifecycle scripts: this check certifies dependency resolution and the
    // exercised compiler/native build modules, without running unrelated installers.
    run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], 'Isolated locked installation');
    assert.deepEqual(readFileSync(join(directory, 'package-lock.json')), originalLock);
    // The CI owner runs configuration types, native/fixture probes and auth/course
    // contracts once, alongside the remaining build and application checks.
    run(process.execPath, ['scripts/checks/verify-ci-build.mjs'], 'Isolated complete CI build verification', ciTimeoutMs());
    assert.deepEqual(readFileSync(join(root, 'package-lock.json')), originalLock);
    console.log('CLEAN_INSTALL_VERIFIED');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) verifyCleanInstall();
