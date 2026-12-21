import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { ESLint } from 'eslint';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const root = fileURLToPath(new URL('../../', import.meta.url));
process.chdir(root);
const owners = ['functions/api/courses/[[path]].ts',
  'functions/lib/course-progress-access.ts',
  'functions/__tests__/course-progress-access.test.ts'].map(path => resolve(root, path));
const config = ts.readConfigFile(resolve(root, 'tsconfig.functions.json'), ts.sys.readFile);
assert.equal(config.error, undefined);
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
assert.deepEqual(parsed.errors, []);
const scoped = diagnostics => diagnostics.filter(item => !item.file || owners.includes(resolve(item.file.fileName)));
const host = ts.createCompilerHost(parsed.options);
const read = host.readFile.bind(host);
host.readFile = path => resolve(path) === owners[0]
  ? read(path) + '\nconst invalidProgressContract: number = "invalid"; void invalidProgressContract;\n'
  : read(path);
assert.ok(scoped(ts.getPreEmitDiagnostics(ts.createProgram(owners, parsed.options, host)))
  .some(item => item.code === 2322), 'Compiler failed to reject an invalid contract');
const program = ts.createProgram(owners, parsed.options);
owners.forEach(path => assert.ok(program.getSourceFile(path)));
const diagnostics = scoped(ts.getPreEmitDiagnostics(program));
if (diagnostics.length) console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
  getCurrentDirectory: () => root, getCanonicalFileName: name => name, getNewLine: () => '\n',
}));
assert.equal(diagnostics.length, 0, 'Course progress owners do not type-check');
// This legacy multi-domain route already has 33 errors. Preserve and measure
// those reports rather than hiding them or attributing them to this change.
const fixture = JSON.parse(readFileSync(new URL('./fixtures/course-progress-route.json', import.meta.url), 'utf8'));
assert.equal(createHash('sha256').update(fixture.source).digest('hex'), fixture.sha256);
const eslint = new ESLint({ cwd: root });
const [baseline] = await eslint.lintText(fixture.source, { filePath: owners[0] });
assert.equal(baseline.errorCount, fixture.errors);
assert.equal(baseline.warningCount, fixture.warnings);
const [current] = await eslint.lintFiles([owners[0]]);
const signatures = result => result.messages.map(item => JSON.stringify([
  item.ruleId, item.severity, item.message.replaceAll(root, '<root>/'),
])).sort();
assert.deepEqual(signatures(current), signatures(baseline), 'Route lint changed from its retained legacy baseline');
const [negative] = await eslint.lintText(readFileSync(owners[0], 'utf8') + '\nconst injectedAny: any = 0; void injectedAny;\n', { filePath: owners[0] });
assert.ok(negative.errorCount > current.errorCount, 'Linter failed to reject an injected any');
for (const args of [
  ['node_modules/eslint/bin/eslint.js', ...owners.slice(1), 'scripts/checks/verify-course-progress-access.mjs'],
  ['node_modules/vitest/vitest.mjs', 'run', '--config', 'vitest.ci.config.js', owners[2]],
]) {
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 1024 * 1024 });
  if (result.error || result.status !== 0) {
    process.stderr.write(result.stdout || ''); process.stderr.write(result.stderr || '');
    throw new Error('Course progress verification failed');
  }
}
console.log('COURSE_PROGRESS_ACCESS_VERIFIED');
