import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import ts from 'typescript';
import { readFileSync } from 'node:fs';

const root = fileURLToPath(new URL('../../', import.meta.url));
process.chdir(root);
const config = ts.readConfigFile(resolve(root, 'tsconfig.functions.json'), ts.sys.readFile);
assert.equal(config.error, undefined);
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
assert.deepEqual(parsed.errors, []);
const owners = ['functions/api/educator/handlers/courses.ts', 'functions/lib/educator-course-access.ts',
  'functions/__typechecks__/educator-courses.ts', 'functions/__tests__/educator-courses-access.test.ts'].map(path => resolve(root, path));
// Prove that this compiler path detects the original missing-client defect.
const original = readFileSync(new URL('./fixtures/educator-courses-context.ts.txt', import.meta.url), 'utf8');
const controlHost = ts.createCompilerHost(parsed.options);
const read = controlHost.readFile.bind(controlHost);
controlHost.readFile = path => resolve(path) === owners[0] ? original : read(path);
const control = ts.createProgram([owners[2]], parsed.options, controlHost);
assert.ok(ts.getPreEmitDiagnostics(control).some(item => item.file &&
  resolve(item.file.fileName) === owners[0] && item.code === 2304), 'Original missing-client defect escaped the compiler oracle');
const program = ts.createProgram([owners[2], owners[3]], parsed.options);
owners.forEach(path => assert.ok(program.getSourceFile(path)));
const diagnostics = ts.getPreEmitDiagnostics(program);
const scoped = diagnostics.filter(item => !item.file || owners.includes(resolve(item.file.fileName)));
if (scoped.length) console.error(ts.formatDiagnosticsWithColorAndContext(scoped, {
  getCurrentDirectory: () => root, getCanonicalFileName: name => name, getNewLine: () => '\n',
}));
assert.equal(scoped.length, 0, 'Changed course contracts do not type-check');
console.log(`Course owners type-check; ${diagnostics.length - scoped.length} transitive diagnostics remain outside this scope.`);
console.log('COURSE_CONTRACTS_VERIFIED');
