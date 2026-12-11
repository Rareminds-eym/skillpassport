import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../../', import.meta.url));
process.chdir(root);
const args = process.argv.slice(2);
assert.ok(args.length <= 1 && args.every(arg => arg === '--measure-project'));
const owners = ['src/pages/admin/schoolAdmin/SkillCurricular.tsx',
  'src/features/college-admin/api/clubsService.ts', 'src/features/college-admin/api/competitionsService.ts',
  'src/pages/admin/schoolAdmin/__tests__/SkillCurricular.test.tsx'].map(path => resolve(root, path));
const owner = owners[0];
const source = readFileSync(owner, 'utf8');
const config = ts.readConfigFile(resolve(root, 'tsconfig.app.json'), ts.sys.readFile);
assert.equal(config.error, undefined);
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
assert.deepEqual(parsed.errors, []);
function compile(extra, measure = false) {
  const host = ts.createCompilerHost(parsed.options);
  const read = host.readFile.bind(host);
  host.readFile = path => resolve(path) === owner ? source + extra : read(path);
  const program = ts.createProgram(measure ? parsed.fileNames : owners, parsed.options, host);
  for (const path of owners) assert.ok(program.getSourceFile(path), 'Scoped owner must be compiled');
  // Focused CI certifies these owners, including their resolved imported types.
  // Measuring unrelated transitive diagnostics belongs to the explicit full run.
  const diagnostics = measure ? ts.getPreEmitDiagnostics(program)
    : ts.sortAndDeduplicateDiagnostics(owners.flatMap(path => ts.getPreEmitDiagnostics(program, program.getSourceFile(path))));
  return { diagnostics, scoped: diagnostics.filter(item => !item.file || owners.includes(resolve(item.file.fileName))) };
}
const negative = compile('\nexport const syntheticInvalidCurricularResponse: Response = 42;\n');
assert.ok(negative.scoped.some(item => item.code === 2322 && item.file && resolve(item.file.fileName) === owner
  && item.file.getLineAndCharacterOfPosition(item.start ?? 0).line === source.split('\n').length), 'Injected invalid contract must fail');
const actual = compile('', args.includes('--measure-project'));
if (actual.scoped.length) console.error(ts.formatDiagnosticsWithColorAndContext(actual.scoped, {
  getCurrentDirectory: () => root, getCanonicalFileName: name => name, getNewLine: () => '\n',
}));
assert.equal(actual.scoped.length, 0, 'Curricular owners must type-check');
console.log(args.includes('--measure-project')
  ? `Curricular owners: zero diagnostics; full application still has ${actual.diagnostics.length} diagnostics.`
  : 'Curricular owners: zero diagnostics; transitive diagnostics remain uncertified.');
console.log('CURRICULAR_CONTRACTS_VERIFIED');
