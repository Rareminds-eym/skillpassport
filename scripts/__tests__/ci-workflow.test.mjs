import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { parse } from 'yaml';
import { verifyCiBuild } from '../checks/verify-ci-build.mjs';
import { compileEnvironment } from '../lib/compile-environment.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const workflow = () => parse(readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8'));
const install = 'npm ci --ignore-scripts --no-audit --no-fund';
const qualityCommands = ['node node_modules/typescript/bin/tsc --noEmit -p tsconfig.app.json',
  'node node_modules/typescript/bin/tsc --noEmit -p tsconfig.functions.json', 'node node_modules/eslint/bin/eslint.js .'];
function validateWorkflow(value) {
  assert.deepEqual(value.permissions, { contents: 'read' });
  assert.deepEqual(new Set(Object.keys(value.on)), new Set(['push', 'pull_request', 'workflow_dispatch']));
  assert.ok(value.on.push && value.on.pull_request);
  for (const event of ['push', 'pull_request']) {
    assert.deepEqual(new Set(value.on[event].branches), new Set(['main', 'production', 'dev', 'qa-environment']));
  }
  const input = value.on.workflow_dispatch.inputs.deploy_production;
  assert.equal(input.type, 'boolean'); assert.equal(input.default, false);
  const release = value.jobs['deploy-production'];
  assert.deepEqual(new Set(release.needs), new Set(['lint-and-validate', 'verify-build', 'quality']));
  assert.equal(release.if, "${{ github.event_name == 'workflow_dispatch' && inputs.deploy_production && github.ref == 'refs/heads/production' }}");
  assert.equal(release.environment, 'production');
  assert.equal(release.steps[0].with.ref, '${{ github.sha }}');
  assert.equal(release['continue-on-error'], undefined);
  for (const name of ['verify-build', 'quality']) {
    const job = value.jobs[name];
    assert.equal(job.if, undefined); assert.equal(job['continue-on-error'], undefined);
    assert.equal(job.steps[0].with.ref, '${{ github.event.pull_request.head.sha || github.sha }}');
    const installation = job.steps.find(step => step.run === install);
    assert.ok(installation); assert.deepEqual(installation.env, { NPM_TOKEN: '${{ secrets.NPM_TOKEN }}' });
    assert.equal(job.env, undefined);
    for (const step of job.steps) {
      assert.equal(step['continue-on-error'], undefined);
      if (step.run !== install) assert.equal(step.env, undefined);
      if (step.run) assert.doesNotMatch(step.run, /(?:\|\|\s*true|--allow-db-unavailable|pages deploy|migration up|db push)/);
    }
  }
  const buildStep = value.jobs['verify-build'].steps.find(step => step.run === 'node scripts/checks/verify-ci-build.mjs');
  assert.ok(buildStep); assert.equal(buildStep.if, undefined);
  for (const command of qualityCommands) {
    const step = value.jobs.quality.steps.find(step => step.run === command);
    assert.ok(step); assert.equal(step.if, '${{ !cancelled() }}');
  }
}
test('workflow requires build and full-quality success plus explicit revision-specific production opt-in', () => validateWorkflow(workflow()));
test('workflow oracle rejects bypassed dependencies, automatic releases, skipped quality and error suppression', () => {
  for (const mutate of [
    value => { value.on.push.branches = value.on.push.branches.filter(branch => branch !== 'qa-environment'); },
    value => { value.on.pull_request.branches = value.on.pull_request.branches.filter(branch => branch !== 'qa-environment'); },
    value => { value.jobs['deploy-production'].needs = ['lint-and-validate']; },
    value => { value.jobs['deploy-production'].if = "github.ref == 'refs/heads/production'"; },
    value => { value.on.workflow_dispatch.inputs.deploy_production.default = true; },
    value => { value.jobs.quality['continue-on-error'] = true; },
    value => { value.jobs.quality.steps.find(step => step.run === qualityCommands[0]).if = 'false'; },
    value => { value.jobs['verify-build'].steps.find(step => step.run?.includes('verify-ci-build')).run += ' || true'; },
  ]) { const value = workflow(); mutate(value); assert.throws(() => validateWorkflow(value)); }
});
test('compile fixtures strip ambient browser/database values while retaining the toolchain environment', () => {
  const env = compileEnvironment({ PATH: 'synthetic-path', VITE_OPENAI_API_KEY: 'synthetic-private', VITE_SUPABASE_URL: 'https://foreign.invalid', SUPABASE_SECRET_KEY: 'synthetic-private' });
  assert.equal(env.PATH, 'synthetic-path');
  assert.equal(env.VITE_OPENAI_API_KEY, undefined); assert.equal(env.SUPABASE_SECRET_KEY, undefined);
  assert.equal(env.VITE_SUPABASE_URL, 'https://compile-fixture.invalid');
  assert.equal(env.VITE_SUPABASE_PUBLISHABLE_KEY, 'sb_publishable_compile_fixture');
});
test('real verification compiler excludes synthetic env files and ambient process values in every mode', () => {
  const directory = mkdtempSync(join(tmpdir(), 'skillpassport-compile-isolation-'));
  try {
    writeFileSync(join(directory, 'index.html'), '<script type="module" src="/entry.js"></script>');
    writeFileSync(join(directory, 'entry.js'), 'console.warn(import.meta.env.VITE_AUDIT_MARKER, import.meta.env.VITE_SUPABASE_URL);');
    for (const filename of ['.env', '.env.local', '.env.development', '.env.development.local', '.env.qa', '.env.production']) {
      writeFileSync(join(directory, filename), 'VITE_AUDIT_MARKER=synthetic-file-contamination\nVITE_SUPABASE_URL=https://synthetic-file.invalid\n');
    }
    const script = `import assert from 'node:assert/strict';
      import { loadEnv, build } from 'vite';
      import { compileFrontend } from './scripts/lib/compile-environment.mjs';
      const root = process.argv[1];
      for (const mode of ['development', 'qa', 'production']) {
        assert.equal(loadEnv(mode, root).VITE_AUDIT_MARKER, 'synthetic-file-contamination');
        const contaminated = await build({root,mode,build:{write:false}});
        assert.ok(contaminated.output.some(item => item.type === 'chunk' && item.code.includes('synthetic-file-contamination')));
        const output = await compileFrontend({root,mode,outDir:root + '/dist-' + mode});
        const source = output.output.filter(item => item.type === 'chunk').map(item => item.code).join('');
        assert.ok(source.includes('https://compile-fixture.invalid'));
        assert.ok(!source.includes('synthetic-file-contamination'));
        assert.ok(!source.includes('synthetic-process-contamination'));
        assert.ok(!source.includes('synthetic-file.invalid'));
      }
      console.log('COMPILE_INPUT_ISOLATION_VERIFIED');`;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script, directory], {
      cwd: root, env: compileEnvironment({ ...process.env, VITE_AUDIT_MARKER: 'synthetic-process-contamination' }),
      encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, 'Synthetic compile-input isolation must pass');
    assert.match(result.stdout, /COMPILE_INPUT_ISOLATION_VERIFIED/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
test('CI runner invokes local verified owners and passes isolated compile inputs to every command', () => {
  const calls = [];
  verifyCiBuild({ environment: { PATH: 'synthetic-path', VITE_PROVIDER_KEY: 'synthetic-private' }, run: (command, args, options) => {
    calls.push({ command, args }); assert.equal(command, process.execPath); assert.equal(options.cwd, root);
    assert.equal(options.env.VITE_PROVIDER_KEY, undefined); assert.equal(options.env.VITE_SUPABASE_PUBLISHABLE_KEY, 'sb_publishable_compile_fixture');
    return { status: 0 };
  } });
  assert.equal(calls.at(-1).args[0], 'scripts/checks/verify-build-exports.mjs');
  assert.ok(calls.some(call => call.args.includes('scripts/__tests__/ci-workflow.test.mjs')));
  assert.ok(calls.some(call => call.args.includes('scripts/__tests__/browser-artifact.test.mjs')));
  assert.ok(calls.some(call => call.args.includes('scripts/__tests__/eslint-imports.test.mjs')));
  assert.ok(calls.some(call => call.args.includes('scripts/checks/verify-dashboard-contracts.mjs')));
  assert.ok(calls.some(call => call.args.includes('scripts/checks/verify-shared-utility-contracts.mjs')));
  assert.ok(calls.some(call => call.args.includes('scripts/checks/verify-entity-model-contracts.mjs')));
  assert.ok(calls.some(call => call.args.includes('scripts/checks/verify-course-progress-contracts.mjs')));
  assert.ok(calls.some(call => call.args.includes('scripts/checks/verify-course-progress-access.mjs')));
  assert.ok(calls.some(call => call.args.includes('scripts/checks/verify-course-progress-query.mjs')));
  assert.ok(calls.some(call => call.args.includes('scripts/checks/verify-course-playback-contracts.mjs')));
  assert.ok(calls.some(call => call.args.includes('scripts/checks/verify-course-catalog-contracts.mjs')));
  assert.ok(calls.some(call => call.args.includes('scripts/checks/verify-course-matching-contracts.mjs')));
  assert.ok(calls.some(call => call.args.includes('scripts/checks/verify-admin-unused-imports.mjs')));
  assert.ok(calls.some(call => call.args.includes('scripts/checks/verify-local-type-owners.mjs')));
  assert.ok(calls.some(call => call.args.includes('src/entities/__tests__/model-contracts.test.ts')));
  assert.ok(calls.some(call => call.args.includes('scripts/checks/verify-curricular-contracts.mjs')));
  assert.ok(calls.some(call => call.args.includes('scripts/checks/verify-curricular-security.mjs')));
  assert.ok(calls.some(call => call.args.includes('scripts/checks/verify-career-path-server.mjs')));
  assert.ok(calls.some(call => call.args.includes('functions/__tests__/career-path-server.test.ts')));
  assert.ok(calls.some(call => call.args.includes('functions/__tests__/career-flow-boundaries.test.ts')));
  assert.ok(calls.some(call => call.args.includes('src/features/counselling/api/__tests__/careerPathCompletion.test.ts')));
  assert.ok(calls.some(call => call.args.includes('functions/__tests__/curricular-access.test.ts')));
  assert.ok(calls.some(call => call.args.includes('src/pages/admin/schoolAdmin/__tests__/SkillCurricular.test.tsx')));
  assert.ok(calls.some(call => call.args.includes('functions/__tests__/property/shared-utilities.property.test.ts')));
  assert.ok(calls.some(call => call.args.includes('functions/__tests__/educator-data-access.test.ts')));
  assert.ok(calls.some(call => call.args.includes('vitest.ci.config.js')));
  for (const call of calls) assert.doesNotMatch(call.args.join(' '), /pages deploy|migration up|db push/);
});
test('CI runner stops on nonzero, signaled and unavailable commands without leaking child diagnostics', () => {
  for (const failure of [{ status: 1, stderr: 'synthetic-private' }, { status: 0, signal: 'SIGTERM' }, { status: null, error: new Error('synthetic-private') }]) {
    let calls = 0;
    assert.throws(() => verifyCiBuild({ run: () => { calls++; return failure; } }), error => {
      assert.match(error.message, /CI verification failed: configuration types/); assert.doesNotMatch(error.message, /synthetic-private/); return true;
    });
    assert.equal(calls, 1);
  }
});
