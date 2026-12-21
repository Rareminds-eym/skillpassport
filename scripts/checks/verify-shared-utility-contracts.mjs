import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../../', import.meta.url));
process.chdir(root);
const args = process.argv.slice(2);
assert.ok(args.length <= 1 && args.every(arg => arg === '--measure-project'));
const owner = resolve(root, 'functions/__tests__/property/shared-utilities.property.test.ts');
const source = readFileSync(owner, 'utf8');
const config = ts.readConfigFile(resolve(root, 'tsconfig.functions.json'), ts.sys.readFile);
assert.equal(config.error, undefined);
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
assert.deepEqual(parsed.errors, []);
const compile = extra => {
  const host = ts.createCompilerHost(parsed.options);
  const read = host.readFile.bind(host);
  host.readFile = path => resolve(path) === owner ? source + extra : read(path);
  const program = ts.createProgram(args.includes('--measure-project') ? parsed.fileNames : [owner], parsed.options, host);
  assert.ok(program.getSourceFile(owner));
  const diagnostics = ts.getPreEmitDiagnostics(program);
  return { diagnostics, scoped: diagnostics.filter(item => !item.file || resolve(item.file.fileName) === owner) };
};
const negative = compile('\nexport const syntheticInvalidSharedResponse: Response = 42;\n');
assert.ok(negative.scoped.some(item => item.code === 2322 && item.file
  && item.file.getLineAndCharacterOfPosition(item.start ?? 0).line === source.split('\n').length), 'Invalid property contract must be rejected');
const actual = compile('');
if (actual.scoped.length) console.error(ts.formatDiagnosticsWithColorAndContext(actual.scoped, {
  getCurrentDirectory: () => root, getCanonicalFileName: name => name, getNewLine: () => '\n',
}));
assert.equal(actual.scoped.length, 0, 'Shared utility property contracts do not type-check');
function checkAsyncAssertions(text) {
  const ast = ts.createSourceFile(owner, text, ts.ScriptTarget.Latest, true);
  let asynchronousProperties = 0;
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(ast) === 'fc.assert'
      && node.arguments.some(arg => ts.isCallExpression(arg) && arg.expression.getText(ast) === 'fc.asyncProperty')) {
      asynchronousProperties++;
      assert.ok(ts.isAwaitExpression(node.parent), 'Every asynchronous property assertion must be awaited');
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.ok(asynchronousProperties > 0, 'The async assertion oracle needs a positive control');
}
checkAsyncAssertions(source);
const unawaited = source.replace('await fc.assert(', 'fc.assert(');
assert.notEqual(unawaited, source, 'The unawaited negative control must change source');
assert.throws(() => checkAsyncAssertions(unawaited), /must be awaited/);
console.log(args.includes('--measure-project')
  ? `Shared utility property owner: zero diagnostics; full Functions project still has ${actual.diagnostics.length} diagnostics.`
  : `Shared utility property owner: zero diagnostics; ${actual.diagnostics.length} transitive diagnostics remain uncertified.`);
console.log('SHARED_UTILITY_CONTRACTS_VERIFIED');
