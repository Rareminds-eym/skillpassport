import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { ESLint } from 'eslint';

const root = fileURLToPath(new URL('../../', import.meta.url));
const domains = ['assessment', 'certificate', 'course', 'project', 'message', 'organization', 'subscription'];
const models = domains.flatMap(domain => ['index', 'utils', 'validation'].map(name => `src/entities/${domain}/model/${name}.ts`));
const owners = models.map(path => resolve(root, path));
const testOwner = resolve(root, 'src/entities/__tests__/model-contracts.test.ts');
const checked = [...owners, testOwner];
const runtime = JSON.parse(readFileSync(new URL('./fixtures/entity-model-runtime.json', import.meta.url), 'utf8'));
const verifyRuntime = (path, source) => {
  const emitted = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, removeComments: true,
  } }).outputText;
  assert.equal(createHash('sha256').update(emitted).digest('hex'), runtime.files[path], `Runtime changed in type-only correction: ${path}`);
};
for (const [path] of Object.entries(runtime.files)) {
  const source = readFileSync(resolve(root, path), 'utf8');
  verifyRuntime(path, source);
  assert.throws(() => verifyRuntime(path, source + '\nconsole.log("synthetic-runtime-change");\n'), /Runtime changed/);
}
const config = ts.readConfigFile(resolve(root, 'tsconfig.app.json'), ts.sys.readFile);
assert.equal(config.error, undefined);
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
assert.deepEqual(parsed.errors, []);
for (const path of owners) {
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
  const references = source.statements.filter(statement => statement.moduleSpecifier?.text === './types');
  assert.ok(references.length, 'Each model must reference its canonical local domain types');
  assert.ok(!source.statements.some(statement => statement.moduleSpecifier?.text === '@/shared/types'), 'Domain models must not substitute unrelated shared types');
}
function compile(negative) {
  const host = ts.createCompilerHost(parsed.options);
  const read = host.readFile.bind(host);
  host.readFile = path => {
    const source = read(path);
    return negative && domains.some(domain => resolve(path) === resolve(root, `src/entities/${domain}/model/index.ts`))
      ? source + '\nexport const syntheticInvalidEntityResponse: Response = 42;\n' : source;
  };
  const program = ts.createProgram(checked, parsed.options, host);
  return ts.sortAndDeduplicateDiagnostics(checked.flatMap(path => {
    const source = program.getSourceFile(path);
    assert.ok(source);
    return ts.getPreEmitDiagnostics(program, source);
  }));
}
const negative = compile(true);
for (const domain of domains) {
  const path = resolve(root, `src/entities/${domain}/model/index.ts`);
  assert.ok(negative.some(item => item.code === 2322 && item.file?.fileName === path
    && ts.flattenDiagnosticMessageText(item.messageText, ' ').includes('Response')), 'Each model must reject invalid types');
}
const actual = compile(false);
if (actual.length) console.error(ts.formatDiagnosticsWithColorAndContext(actual, {
  getCurrentDirectory: () => root, getCanonicalFileName: path => path, getNewLine: () => '\n',
}));
assert.equal(actual.length, 0, 'Entity model owners must type-check');
const eslint = new ESLint({ cwd: root });
const results = await eslint.lintFiles([...owners, resolve(root, 'src/entities/assessment/index.ts'),
  resolve(root, 'src/entities/message/index.ts'), resolve(root, 'src/entities/subscription/index.ts'),
  resolve(root, 'src/entities/organization/index.ts'), testOwner]);
if (results.some(result => result.errorCount)) console.error(await (await eslint.loadFormatter('stylish')).format(results));
assert.equal(results.reduce((count, result) => count + result.errorCount, 0), 0, 'Changed entity owners must pass lint');
console.log('ENTITY_MODEL_CONTRACTS_VERIFIED');
