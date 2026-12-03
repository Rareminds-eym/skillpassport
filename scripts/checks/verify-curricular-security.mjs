import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { ESLint } from 'eslint';

const root = fileURLToPath(new URL('../../', import.meta.url));
process.chdir(root);
const owners = ['functions/lib/curricular-access.ts', 'functions/__tests__/curricular-access.test.ts'].map(path => resolve(root, path));
const handlers = ['functions/api/college-admin/clubs.ts', 'functions/api/college-admin/competitions.ts'].map(path => resolve(root, path));
const config = ts.readConfigFile(resolve(root, 'tsconfig.functions.json'), ts.sys.readFile);
assert.equal(config.error, undefined);
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
assert.deepEqual(parsed.errors, []);
function compile(extra, targets = [...owners, ...handlers]) {
  const host = ts.createCompilerHost(parsed.options);
  const read = host.readFile.bind(host);
  host.readFile = path => {
    const source = read(path);
    return resolve(path) === owners[0] ? source + extra : source;
  };
  const program = ts.createProgram(targets, parsed.options, host);
  return ts.sortAndDeduplicateDiagnostics(targets.flatMap(path => {
    const source = program.getSourceFile(path);
    assert.ok(source, 'Authorization owner must be compiled');
    return ts.getPreEmitDiagnostics(program, source);
  }));
}
// The injected owner error does not require compiling every handler test twice.
// Actual verification below still compiles both owners and their resolved imports.
const negative = compile('\nexport const invalidCurricularSecurityResponse: Response = 42;\n', [owners[0]]);
assert.ok(negative.some(item => item.code === 2322 && item.file && resolve(item.file.fileName) === owners[0]
  && ts.flattenDiagnosticMessageText(item.messageText, ' ').includes('Response')), 'Injected invalid authorization contract must fail');
const diagnostics = compile('');
if (diagnostics.length) console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
  getCurrentDirectory: () => root, getCanonicalFileName: path => path, getNewLine: () => '\n',
}));
assert.equal(diagnostics.length, 0, 'New curricular authorization owner and regressions must type-check');
const eslint = new ESLint({ cwd: root });
const results = await eslint.lintFiles([...owners, 'shared/curricular.ts', fileURLToPath(import.meta.url)]);
const errors = results.reduce((count, result) => count + result.errorCount, 0);
if (errors) console.error(await (await eslint.loadFormatter('stylish')).format(results));
assert.equal(errors, 0, 'New curricular authorization and verification code must lint');
console.log('CURRICULAR_SECURITY_VERIFIED');
