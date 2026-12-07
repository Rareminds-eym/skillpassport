import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('../../', import.meta.url));
const manifest = JSON.parse(readFileSync(new URL('./fixtures/pages-context-manifest.json', import.meta.url), 'utf8'));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const matches = (bytes, expected) => digest(bytes) === expected;
assert.equal(matches(Buffer.from('fixture'), digest(Buffer.from('fixture'))), true);
assert.equal(matches(Buffer.from('changed fixture'), digest(Buffer.from('fixture'))), false);
const names = process.argv[2] ? [process.argv[2]] : Object.keys(manifest);
for (const name of names) {
  assert.ok(Object.hasOwn(manifest, name), 'Unknown context migration group');
  assert.ok(manifest[name].length > 0);
  for (const entry of manifest[name]) {
    const bytes = readFileSync(resolve(root, entry.path));
    // Later owner repairs have their own runtime/access/type regression gates. Keep
    // proving the original type-only migration against its immutable snapshot;
    // continue checking the live import rather than freezing its runtime body.
    const followups = {
      'functions/api/courses/[[path]].ts': 'course-progress-context.ts.txt',
      'functions/api/college-admin/clubs.ts': 'curricular-clubs-context.ts.txt',
      'functions/api/college-admin/competitions.ts': 'curricular-competitions-context.ts.txt',
      'functions/api/school-admin/actions.ts': 'curricular-school-actions-context.ts.txt',
      'functions/api/educator-copilot/actions.ts': 'educator-copilot-context.ts.txt',
      'functions/api/educator/handlers/courses.ts': 'educator-courses-context.ts.txt',
      'functions/api/educator/handlers/educatorInfo.ts': 'educator-info-context.ts.txt',
      'functions/api/educator/actions.ts': 'educator-actions-context.ts.txt',
      'functions/api/educator/handlers/utilities.ts': 'educator-utilities-context.ts.txt',
      'functions/api/educator/handlers/assignments.ts': 'educator-assignments-context.ts.txt',
      'functions/api/educator/handlers/learners.ts': 'educator-learners-context.ts.txt',
      'functions/api/educator/dashboard/[[path]].ts': 'educator-dashboard-types.ts.txt',
    };
    if (entry.snapshot !== undefined) assert.match(entry.snapshot, /^qa-merge\/[a-zA-Z0-9_.-]+\.txt$/, 'Invalid historical snapshot path');
    const followup = entry.snapshot ?? followups[entry.path];
    let migrated = followup
      ? readFileSync(new URL('./fixtures/' + followup, import.meta.url)) : bytes;
    let liveImport = entry.new;
    if (entry.path === 'functions/api/settings/[[path]].ts') {
      const source = bytes.toString('utf8');
      const corrected = 'onRequestPost = withAuth(requireAdmin(async (context: AuthenticatedContext) => {';
      assert.equal(source.split(corrected).length, 2, 'Missing reviewed settings Pages annotation');
      const [identityImport, pagesImport] = entry.new.split('\n');
      assert.ok(identityImport && pagesImport, 'Expected the original two-import settings migration');
      liveImport = pagesImport;
      migrated = Buffer.from(identityImport + '\n' + source.replace(corrected,
        'onRequestPost = withAuth(requireAdmin(async (context: ContextWithUser) => {'));
    }
    // Reverse only the reviewed unused parameter names. Hashes still freeze
    // every other byte of this dispatcher, including its authentication calls.
    if (entry.path === 'functions/api/user/[[path]].ts') {
      const renamed = 'async (_authContext: AuthenticatedContext) => {';
      const current = bytes.toString('utf8');
      assert.equal(current.split(renamed).length - 1, 11, 'Unexpected user dispatcher parameter cleanup');
      migrated = Buffer.from(current.replaceAll(renamed, 'async (authContext: AuthenticatedContext) => {'));
    }
    assert.ok(matches(migrated, entry.after), `Unexpected edits or missing context migration: ${entry.path}`);
    const source = migrated.toString('utf8');
    assert.equal(source.split(entry.new).length, 2, `Ambiguous replacement: ${entry.path}`);
    assert.equal(bytes.toString('utf8').split(liveImport).length, 2, `Missing live Pages context import: ${entry.path}`);
    const original = source.replace(entry.new, entry.old);
    assert.ok(matches(Buffer.from(original), entry.before), `Changes exceed the type import contract: ${entry.path}`);
  }
}
console.log('CONTEXT_IMPORTS_VERIFIED');
