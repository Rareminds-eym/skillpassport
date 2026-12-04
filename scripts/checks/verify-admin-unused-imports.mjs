import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { ESLint } from 'eslint';
import { proofRecords, proofSource, verifyHistorical } from './qa-proof-followups.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const fixture = JSON.parse(readFileSync(new URL('./fixtures/admin-unused-imports.json', import.meta.url), 'utf8'));
// Retain the original admin proof and its established CI entry point. The
// same source/runtime/compiler controls cover the additive entity/feature batch.
const extension = JSON.parse(readFileSync(new URL('./fixtures/entity-feature-unused-imports.json', import.meta.url), 'utf8'));
for (const [path, record] of Object.entries(extension.files)) {
  assert.ok(!Object.hasOwn(fixture.files, path), 'Do not replace an earlier import proof');
  fixture.files[path] = record;
}
const typeOwners = JSON.parse(readFileSync(new URL('./fixtures/local-type-owners.json', import.meta.url), 'utf8'));
verifyHistorical(fileURLToPath(import.meta.url));
fixture.files = proofRecords(fixture.files);
typeOwners.files = proofRecords(typeOwners.files);
const hash = source => createHash('sha256').update(source).digest('hex');
const config = ts.readConfigFile(resolve(root, 'tsconfig.app.json'), ts.sys.readFile);
assert.equal(config.error, undefined);
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
assert.deepEqual(parsed.errors, []);
const entries = Object.entries(fixture.files);
assert.ok(entries.length, 'No import corrections declared');
const originals = new Map();
const currents = new Map();
const owners = entries.map(([path]) => resolve(root, path));
const sourceFile = (source, path) => ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
const imports = file => file.statements.filter(ts.isImportDeclaration);
function bindings(statement) {
  const clause = statement.importClause;
  if (!clause) return [];
  const names = clause.namedBindings;
  return [
    ...(clause.name ? [{ name: clause.name.text, kind: 'default', type: clause.isTypeOnly }] : []),
    ...(names ? ts.isNamespaceImport(names)
      ? [{ name: names.name.text, kind: 'namespace', type: clause.isTypeOnly }]
      : names.elements.map(item => ({ name: item.name.text, kind: item.propertyName?.text || item.name.text,
        type: clause.isTypeOnly || item.isTypeOnly })) : []),
  ];
}
function reconstruct(path, current, record) {
  // Later type ownership repairs may follow this import-removal batch. Undo
  // only their exact type-only redirect before applying the retained patches;
  // keep the original source hash and compare the actual final runtime below.
  const route = typeOwners.routes[path];
  if (route) {
    const previous = typeOwners.files[path];
    assert.equal(hash(previous.source), previous.sourceSha256, 'Type-owner source fixture is corrupt');
    const file = sourceFile(previous.source, path);
    let expected = previous.source;
    const redirects = imports(file).filter(item => item.moduleSpecifier.text === '@/features/learner-profile/model');
    assert.ok(redirects.length, 'Missing original type redirect');
    for (const item of [...redirects].reverse()) {
      assert.ok(item.importClause?.namedBindings && ts.isNamedImports(item.importClause.namedBindings));
      const replacement = item.getText(file).replace(/^import /, 'import type ')
        .replace("'@/features/learner-profile/model'", `'${route.target}'`);
      expected = expected.slice(0, item.getStart(file)) + replacement + expected.slice(item.end);
    }
    // These exact form-state annotations accompany the finance redirect.
    // Runtime equality below still rejects every behavior/dependency change.
    for (const edit of route.typeEdits || []) {
      assert.equal(expected.split(edit.before).length, 2, 'Ambiguous subsequent type annotation');
      expected = expected.replace(edit.before, edit.after);
    }
    assert.equal(current, expected, `Only the declared type redirect may follow unused-import removal: ${path}`);
    current = previous.source;
  }
  let offset = 0;
  const edits = record.edits.map(edit => {
    const position = edit.start + offset;
    assert.equal(current.slice(position, position + edit.after.length), edit.after, `Import patch changed: ${path}`);
    offset += edit.after.length - edit.before.length;
    return { ...edit, position };
  });
  let original = current;
  for (const edit of [...edits].reverse()) {
    original = original.slice(0, edit.position) + edit.before + original.slice(edit.position + edit.after.length);
  }
  assert.equal(hash(original), record.sourceSha256, `Original source cannot reconstruct: ${path}`);
  return original;
}
const emit = (source, fileName) => ts.transpileModule(source, {
  fileName, compilerOptions: { ...parsed.options, noEmit: false, removeComments: true },
}).outputText;
function runtime(source, path) {
  const file = ts.createSourceFile(path + '.js', emit(source, path), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  return {
    dependencies: imports(file).map(item => item.moduleSpecifier.text),
    body: ts.createPrinter({ removeComments: true }).printList(ts.ListFormat.MultiLine,
      ts.factory.createNodeArray(file.statements.filter(item => !ts.isImportDeclaration(item))), file),
  };
}
function verifyRuntime(path, current, original) {
  assert.deepEqual(runtime(current, path), runtime(original, path), `Runtime code or module loading changed: ${path}`);
}
for (const [path, record] of entries) {
  const full = resolve(root, path);
  const current = proofSource(path);
  const original = reconstruct(path, current, record);
  assert.equal(hash(emit(original, full)), record.runtimeSha256);
  const originalFile = sourceFile(original, full);
  for (const edit of record.edits) {
    const before = imports(originalFile).find(item => item.getStart(originalFile) === edit.start);
    assert.ok(before?.importClause, 'Only binding imports may change');
    assert.equal(original.slice(edit.start, before.end), edit.before);
    const afterFile = sourceFile(edit.after, full);
    assert.ok(afterFile.statements.length <= 1);
    const after = afterFile.statements[0];
    if (after) {
      assert.ok(ts.isImportDeclaration(after));
      assert.equal(after.moduleSpecifier.text, before.moduleSpecifier.text, 'Do not replace module paths');
      const existing = new Set(bindings(before).map(item => JSON.stringify(item)));
      for (const item of bindings(after)) assert.ok(existing.has(JSON.stringify(item)), 'Do not add or rewrite bindings');
    }
    assert.ok(bindings(before).length > (after ? bindings(after).length : 0), 'Each patch must remove a binding');
  }
  verifyRuntime(full, current, original);
  assert.throws(() => reconstruct(path, current + '\nconsole.log("synthetic-runtime-change");\n', record), /cannot reconstruct|Only the declared type redirect/);
  assert.throws(() => verifyRuntime(full, current + '\nconsole.log("synthetic-runtime-change");\n', original), /Runtime code or module loading changed/);
  assert.throws(() => verifyRuntime(full, current + '\nimport "synthetic-dependency-change";\n', original), /Runtime code or module loading changed/);
  originals.set(full, original); currents.set(full, current);
}
function compile(sources, negative = false) {
  const host = ts.createCompilerHost(parsed.options);
  const read = host.readFile.bind(host);
  host.readFile = path => {
    const full = resolve(path);
    const source = sources.get(full) ?? read(path);
    return negative && full === owners[0]
      ? source + '\nexport const syntheticWrongImportContract: number = "invalid";\n' : source;
  };
  const program = ts.createProgram([...owners, ...parsed.fileNames.filter(path => path.endsWith('.d.ts'))], parsed.options, host);
  return owners.flatMap(path => {
    const source = program.getSourceFile(path); assert.ok(source);
    return ts.getPreEmitDiagnostics(program, source);
  });
}
const key = diagnostic => JSON.stringify([resolve(diagnostic.file.fileName), diagnostic.code,
  ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')]);
const counts = (values, toKey) => values.reduce((map, item) => {
  const label = toKey(item); map.set(label, (map.get(label) || 0) + 1); return map;
}, new Map());
function subset(actual, before, message) {
  for (const [label, count] of actual) assert.ok(count <= (before.get(label) || 0), `${message}: ${label}`);
}
const before = compile(originals);
const after = compile(currents);
const beforeCounts = counts(before, key), afterCounts = counts(after, key);
subset(afterCounts, beforeCounts, 'New compiler diagnostic');
let removed = 0;
for (const [path, record] of entries) {
  for (const [label, count] of counts(record.removedReports, item => JSON.stringify([resolve(root, path), item.code, item.message]))) {
    assert.ok((beforeCounts.get(label) || 0) >= count, 'Original unused binding not independently reproduced');
    assert.ok((beforeCounts.get(label) || 0) - (afterCounts.get(label) || 0) >= count, 'Unused import diagnostic was not removed');
    removed += count;
  }
}
const negative = compile(currents, true);
assert.ok(negative.some(item => item.code === 2322 && resolve(item.file.fileName) === owners[0]), 'Compiler negative control failed');
const eslint = new ESLint({ cwd: root });
// This rule embeds source line numbers in its prose. Import-only edits move
// those locations; preserve the rule, severity and all remaining message text.
const lintKey = item => JSON.stringify([item.ruleId, item.severity,
  item.ruleId === 'react-hooks/exhaustive-deps' ? item.message.replace(/\(at line \d+\)/g, '(at line <source>)') : item.message]);
const hookWarning = line => ({ ruleId: 'react-hooks/exhaustive-deps', severity: 1,
  message: `Dependency changes on every render (at line ${line})` });
assert.equal(lintKey(hookWarning(3)), lintKey(hookWarning(5)));
assert.notEqual(lintKey(hookWarning(3)), lintKey({ ...hookWarning(3), message: 'Different dependency warning (at line 3)' }));
assert.notEqual(lintKey(hookWarning(3)), lintKey({ ...hookWarning(3), severity: 2 }));
let lintRemoved = 0;
for (const full of owners) {
  const [originalResult] = await eslint.lintText(originals.get(full), { filePath: full });
  const [currentResult] = await eslint.lintText(currents.get(full), { filePath: full });
  assert.ok(originalResult && currentResult, 'Every changed owner must be linted');
  subset(counts(currentResult.messages, lintKey), counts(originalResult.messages, lintKey), 'New lint report');
  lintRemoved += originalResult.errorCount - currentResult.errorCount;
}
const [lintNegative] = await eslint.lintText(currents.get(owners[0]) + '\nconst syntheticUnusedImportControl = 1;\n', { filePath: owners[0] });
assert.ok(lintNegative.messages.some(item => item.ruleId === '@typescript-eslint/no-unused-vars'
  && item.message.includes('syntheticUnusedImportControl')), 'Lint negative control failed');
const ownLint = await eslint.lintFiles([fileURLToPath(import.meta.url)]);
assert.equal(ownLint.reduce((sum, item) => sum + item.errorCount, 0), 0, 'Verifier must pass lint');
console.log(JSON.stringify({ files: owners.length, removedCompilerReports: removed, removedLintErrors: lintRemoved,
  retainedCompilerReports: after.length }));
console.log('ADMIN_UNUSED_IMPORTS_VERIFIED');
