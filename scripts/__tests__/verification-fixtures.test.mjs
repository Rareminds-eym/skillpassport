import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));
test('migration evidence runs from a standalone application copy and rejects live import corruption', () => {
  const directory = mkdtempSync(join(tmpdir(), 'context-proof-'));
  try {
    const app = join(directory, 'app');
    mkdirSync(join(app, 'scripts'), { recursive: true });
    cpSync(join(root, 'scripts/checks'), join(app, 'scripts/checks'), { recursive: true });
    const manifest = JSON.parse(readFileSync(join(app, 'scripts/checks/fixtures/pages-context-manifest.json'), 'utf8'));
    for (const entry of Object.values(manifest).flat()) {
      const destination = join(app, entry.path);
      mkdirSync(join(destination, '..'), { recursive: true });
      cpSync(join(root, entry.path), destination);
    }
    const run = () => spawnSync(process.execPath, [join(app, 'scripts/checks/verify-pages-context-imports.mjs')], { encoding: 'utf8', cwd: directory });
    assert.equal(run().status, 0, 'Standalone copy requires external task-local evidence');
    for (const entry of Object.values(manifest).flat().filter(entry => entry.snapshot)) {
      const live = join(app, entry.path);
      const source = readFileSync(live, 'utf8');
      writeFileSync(live, source.replace('AuthenticatedPagesContext as AuthenticatedContext', 'AuthenticatedContext'));
      assert.notEqual(run().status, 0, 'Invalid QA follow-up live import passed');
      writeFileSync(live, source);
      const snapshot = join(app, 'scripts/checks/fixtures', entry.snapshot);
      const original = readFileSync(snapshot, 'utf8');
      writeFileSync(snapshot, original + '\n// corrupted QA historical evidence');
      assert.notEqual(run().status, 0, 'Altered QA historical proof passed');
      writeFileSync(snapshot, original);
    }
    const dispatcher = join(app, 'functions/api/user/[[path]].ts');
    const dispatcherSource = readFileSync(dispatcher, 'utf8');
    for (const [before, after] of [
      ['AuthenticatedPagesContext as AuthenticatedContext', 'AuthenticatedContext'],
      ['async (_authContext: AuthenticatedContext)', 'async (otherContext: AuthenticatedContext)'],
      ['handleChangeRole(request, env, user.id)', 'handleChangeRole(request, env, user.email)'],
      ['return await handleGetUser(request, env);', 'return undefined;'],
    ]) {
      const corrupted = dispatcherSource.replace(before, after);
      assert.notEqual(corrupted, dispatcherSource, 'Dispatcher corruption control must change source');
      writeFileSync(dispatcher, corrupted);
      assert.notEqual(run().status, 0, 'Unreviewed dispatcher change passed the historical proof');
      writeFileSync(dispatcher, dispatcherSource);
    }
    const settings = join(app, 'functions/api/settings/[[path]].ts');
    const settingsSource = readFileSync(settings, 'utf8');
    for (const [before, after] of [
      ['AuthenticatedPagesContext as AuthenticatedContext', 'AuthenticatedContext'],
      ['withAuth(requireAdmin(async', 'withAuth(requireRole(async'],
      ['const env = context.env;', 'const env = {};'],
    ]) {
      const corrupted = settingsSource.replace(before, after);
      assert.notEqual(corrupted, settingsSource, 'Settings corruption control must change source');
      writeFileSync(settings, corrupted);
      assert.notEqual(run().status, 0, 'Unreviewed settings change passed the historical proof');
      writeFileSync(settings, settingsSource);
    }
    for (const [owner, fixture] of [
      ['../../courses/[[path]].ts', 'course-progress-context.ts.txt'],
      ['courses.ts', 'educator-courses-context.ts.txt'],
      ['educatorInfo.ts', 'educator-info-context.ts.txt'],
      ['../actions.ts', 'educator-actions-context.ts.txt'],
      ['utilities.ts', 'educator-utilities-context.ts.txt'],
      ['../../educator-copilot/actions.ts', 'educator-copilot-context.ts.txt'],
      ['assignments.ts', 'educator-assignments-context.ts.txt'],
      ['learners.ts', 'educator-learners-context.ts.txt'],
      ['../dashboard/[[path]].ts', 'educator-dashboard-types.ts.txt'],
      ['../../college-admin/clubs.ts', 'curricular-clubs-context.ts.txt'],
      ['../../college-admin/competitions.ts', 'curricular-competitions-context.ts.txt'],
      ['../../school-admin/actions.ts', 'curricular-school-actions-context.ts.txt'],
    ]) {
      const live = join(app, 'functions/api/educator/handlers', owner);
      const source = readFileSync(live, 'utf8');
      writeFileSync(live, source.replace('AuthenticatedPagesContext as AuthenticatedContext', 'AuthenticatedContext'));
      assert.notEqual(run().status, 0, 'Invalid live context import passed');
      writeFileSync(live, source);
      const snapshot = join(app, 'scripts/checks/fixtures', fixture);
      const historical = readFileSync(snapshot, 'utf8');
      writeFileSync(snapshot, historical + '\n// corrupted historical evidence');
      assert.notEqual(run().status, 0, 'Altered original migration proof passed');
      writeFileSync(snapshot, historical);
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('baseline consumers use application-owned fixtures', () => {
  for (const [script, fixture] of [
    ['verify-auth-guard-contracts.mjs', 'auth-guard-baseline.json'],
    ['verify-role-loading.mjs', 'role-loading-baseline.json'],
    ['verify-pages-context-imports.mjs', 'pages-context-manifest.json'],
    ['verify-entity-model-contracts.mjs', 'entity-model-runtime.json'],
  ]) {
    const source = readFileSync(join(root, 'scripts/checks', script), 'utf8');
    assert.doesNotMatch(source, /\.unlazy\//);
    assert.ok(source.includes(`./fixtures/${fixture}`));
    assert.ok(JSON.parse(readFileSync(join(root, 'scripts/checks/fixtures', fixture), 'utf8')));
  }
});
