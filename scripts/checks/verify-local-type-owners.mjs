import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { ESLint } from 'eslint';
import { proofRecords, proofSource, verifyHistorical } from './qa-proof-followups.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const fixture = JSON.parse(readFileSync(new URL('./fixtures/local-type-owners.json', import.meta.url), 'utf8'));
verifyHistorical(fileURLToPath(import.meta.url));
fixture.files = proofRecords(fixture.files);
const config = ts.readConfigFile(resolve(root, 'tsconfig.app.json'), ts.sys.readFile);
assert.equal(config.error, undefined);
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
assert.deepEqual(parsed.errors, []);
const owners = Object.keys(fixture.files).map(path => resolve(root, path));
const originals = new Map(Object.entries(fixture.files).map(([path, record]) => [resolve(root, path), record.source]));
const currents = new Map(Object.keys(fixture.files).map(path => [resolve(root, path), proofSource(path)]));
const hash = source => createHash('sha256').update(source).digest('hex');
const emit = (source, fileName) => ts.transpileModule(source, {
  fileName, compilerOptions: { ...parsed.options, noEmit: false, removeComments: true },
}).outputText;
for (const [path, record] of Object.entries(fixture.files)) {
  assert.equal(hash(record.source), record.sourceSha256, 'Original source fixture is corrupt');
  const full = resolve(root, path);
  assert.equal(hash(emit(record.source, full)), record.runtimeSha256);
  const verify = source => assert.equal(hash(emit(source, full)), record.runtimeSha256, `Runtime changed: ${path}`);
  const current = currents.get(full);
  verify(current);
  assert.throws(() => verify(current + '\nconsole.log("synthetic-runtime-change");\n'), /Runtime changed/);
}
function compile(original, negative = false) {
  const host = ts.createCompilerHost(parsed.options);
  const read = host.readFile.bind(host);
  host.readFile = path => {
    const full = resolve(path);
    const source = (original ? originals : currents).get(full) ?? read(path);
    return negative && full === owners[0] ? source + '\nexport const syntheticWrongOwner: number = "invalid";\n' : source;
  };
  // Include the project's ambient declarations. Missing Vite globals in an
  // owner-only program are a harness error, not new application failures.
  const program = ts.createProgram([...owners, ...parsed.fileNames.filter(path => path.endsWith('.d.ts'))], parsed.options, host);
  const diagnostics = owners.flatMap(path => {
    const source = program.getSourceFile(path); assert.ok(source);
    return ts.getPreEmitDiagnostics(program, source);
  });
  return { program, diagnostics };
}
const before = compile(true), after = compile(false);
const counts = (items, key) => items.reduce((map, item) => {
  const label = key(item); map.set(label, (map.get(label) || 0) + 1); return map;
}, new Map());
const key = item => JSON.stringify([resolve(item.file.fileName), item.code, ts.flattenDiagnosticMessageText(item.messageText, '\n')]);
function subset(actual, baseline, message) {
  for (const [label, count] of actual) assert.ok(count <= (baseline.get(label) || 0), `${message}: ${label}`);
}
subset(counts(after.diagnostics, key), counts(before.diagnostics, key), 'New compiler diagnostic');
assert.ok(after.diagnostics.length < before.diagnostics.length, 'No compiler improvement');
const checker = after.program.getTypeChecker();
const canonical = symbol => symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
let bindings = 0;
for (const [path, route] of Object.entries(fixture.routes)) {
  const source = after.program.getSourceFile(resolve(root, path));
  const target = after.program.getSourceFile(resolve(root, route.owner)); assert.ok(target);
  const exports = new Map(checker.getExportsOfModule(checker.getSymbolAtLocation(target)).map(symbol => [symbol.name, canonical(symbol)]));
  const oldSource = ts.createSourceFile(resolve(root, path), fixture.files[path].source, ts.ScriptTarget.Latest, true);
  const elementsOf = declaration => ts.isImportDeclaration(declaration)
    ? declaration.importClause.namedBindings.elements : declaration.exportClause.elements;
  const oldRoutes = oldSource.statements.filter(item => (ts.isImportDeclaration(item) || ts.isExportDeclaration(item))
    && item.moduleSpecifier?.text === '@/features/learner-profile/model');
  const names = oldRoutes.flatMap(item => elementsOf(item).map(element => element.propertyName?.text || element.name.text));
  const expectedNames = names.filter(name => !(route.removedTypes || []).includes(name));
  const declarations = source.statements.filter(item => (ts.isImportDeclaration(item) || ts.isExportDeclaration(item))
    && item.moduleSpecifier?.text === route.target
    && elementsOf(item).some(element => expectedNames.includes(element.propertyName?.text || element.name.text)));
  assert.deepEqual(declarations.flatMap(item => elementsOf(item).map(element => element.propertyName?.text || element.name.text)).sort(),
    [...expectedNames].sort(), 'Every retained type must route to its canonical owner');
  assert.ok(declarations.length, `Missing canonical type route: ${path}`);
  assert.ok(!source.statements.some(item => item.moduleSpecifier?.text === '@/features/learner-profile/model'), `Wrong barrel remains: ${path}`);
  for (const declaration of declarations) {
    assert.ok(ts.isImportDeclaration(declaration) ? declaration.importClause?.isTypeOnly : declaration.isTypeOnly, `Redirects must be type-only: ${path}: ${declaration.getText()}`);
    const elements = ts.isImportDeclaration(declaration) ? declaration.importClause.namedBindings.elements : declaration.exportClause.elements;
    for (const element of elements) {
      const name = element.propertyName?.text || element.name.text;
      const symbol = checker.getSymbolAtLocation(element.name); assert.ok(symbol);
      assert.equal(canonical(symbol), exports.get(name), `Type owner differs: ${path} ${name}`);
      assert.ok(canonical(symbol).declarations.some(node => resolve(node.getSourceFile().fileName) === resolve(root, route.owner)), 'Do not substitute a placeholder alias');
      bindings++;
    }
  }
}
const queryFile = resolve(root, 'src/features/recruiter-copilot/api/queryParser.ts');
const queryModel = resolve(root, 'src/features/recruiter-copilot/model/index.ts');
const oldQuery = ts.createSourceFile(queryFile, originals.get(queryFile), ts.ScriptTarget.Latest, true).statements
  .find(item => ts.isInterfaceDeclaration(item) && item.name.text === 'ParsedRecruiterQuery');
const newQuery = after.program.getSourceFile(queryModel).statements
  .find(item => ts.isInterfaceDeclaration(item) && item.name.text === 'ParsedRecruiterQuery');
assert.equal(newQuery.getText().replace(/[ \t]+$/gm, ''), oldQuery.getText().replace(/[ \t]+$/gm, ''), 'Query interface must move without changing its contract');
const apiSymbol = checker.getSymbolAtLocation(after.program.getSourceFile(queryFile));
const modelSymbol = checker.getSymbolAtLocation(after.program.getSourceFile(queryModel));
assert.equal(canonical(checker.getExportsOfModule(apiSymbol).find(item => item.name === 'ParsedRecruiterQuery')),
  canonical(checker.getExportsOfModule(modelSymbol).find(item => item.name === 'ParsedRecruiterQuery')), 'Old query type export must retain identity');
assert.ok(compile(false, true).diagnostics.some(item => item.code === 2322 && resolve(item.file.fileName) === owners[0]), 'Compiler negative control failed');
const eslint = new ESLint({ cwd: root });
const lintKey = item => JSON.stringify([item.ruleId, item.severity, item.ruleId === 'react-hooks/exhaustive-deps'
  ? item.message.replace(/\(at line \d+\)/g, '(at line <source>)') : item.message]);
let lintRemoved = 0;
for (const full of owners) {
  const [originalResult] = await eslint.lintText(originals.get(full), { filePath: full });
  const [currentResult] = await eslint.lintText(currents.get(full), { filePath: full });
  assert.ok(originalResult && currentResult);
  subset(counts(currentResult.messages, lintKey), counts(originalResult.messages, lintKey), 'New lint report');
  lintRemoved += originalResult.errorCount - currentResult.errorCount;
}
const [negativeLint] = await eslint.lintText(currents.get(owners[0]) + '\nconst syntheticUnusedOwner = 1;\n', { filePath: owners[0] });
assert.ok(negativeLint.messages.some(item => item.ruleId === '@typescript-eslint/no-unused-vars' && item.message.includes('syntheticUnusedOwner')), 'Lint negative control failed');
const ownLint = await eslint.lintFiles([fileURLToPath(import.meta.url)]);
assert.equal(ownLint.reduce((sum, item) => sum + item.errorCount, 0), 0, 'Verifier must pass lint');
console.log(JSON.stringify({ owners: owners.length, redirectedBindings: bindings,
  compilerReportsRemoved: before.diagnostics.length - after.diagnostics.length,
  compilerReportsRetained: after.diagnostics.length, lintErrorsRemoved: lintRemoved }));
console.log('LOCAL_TYPE_OWNERS_VERIFIED');
