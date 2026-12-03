import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import ts from 'typescript';

const root = fileURLToPath(new URL('../../', import.meta.url));
process.chdir(root);
const arguments_ = process.argv.slice(2);
assert.ok(arguments_.length <= 1 && arguments_.every(argument => argument === '--measure-project'), 'Choose the explicit project measurement option or the default owner check');
const measureProject = arguments_.includes('--measure-project');
const owner = resolve(root, 'functions/api/educator/dashboard/[[path]].ts');
const baseline = readFileSync(new URL('./fixtures/educator-dashboard-types.ts.txt', import.meta.url), 'utf8');
const live = readFileSync(owner, 'utf8');
assert.equal(createHash('sha256').update(baseline).digest('hex'), '1ddfe477f8d8d0921211e9be77043bc3c0a40cdfe4e2f0c95f04b717c4d87d42', 'Preserve the original type-repair evidence');

function runtime(source) {
  const removed = [];
  const tree = ts.createSourceFile(owner, source, ts.ScriptTarget.Latest, true);
  const transformed = ts.transform(tree, [context => node => {
    function visit(current, inSkillAnalytics = false) {
      if (ts.isFunctionDeclaration(current) && current.name?.text === 'capitalize') {
        removed.push('capitalize');
        return undefined;
      }
      const within = inSkillAnalytics || ts.isFunctionDeclaration(current) && current.name?.text === 'getSkillAnalytics';
      if (within && ts.isVariableStatement(current) && current.declarationList.declarations.length === 1
        && current.declarationList.declarations[0].name.getText(tree) === 'totalActivities') {
        removed.push('totalActivities');
        return undefined;
      }
      return ts.visitEachChild(current, child => visit(child, within), context);
    }
    return visit(node);
  }]);
  try {
    const printed = ts.createPrinter().printFile(transformed.transformed[0]);
    return { removed, code: ts.transpileModule(printed, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, removeComments: true },
    }).outputText };
  } finally { transformed.dispose(); }
}
const original = runtime(baseline);
assert.deepEqual(original.removed.sort(), ['capitalize', 'totalActivities']);
assert.deepEqual(runtime(live).removed, [], 'Remove the two unused declarations');
assert.equal(runtime(live).code, original.code, 'Type repair changed executable behavior');
assert.notEqual(runtime(baseline.replace('ADMIN_ROLES.includes(r)', 'false')).code, original.code, 'Runtime oracle must detect authorization changes');
assert.notEqual(runtime(baseline.replace(".eq('is_deleted', false)", ".eq('is_deleted', true)")).code, original.code, 'Runtime oracle must detect query changes');

const config = ts.readConfigFile(resolve(root, 'tsconfig.functions.json'), ts.sys.readFile);
assert.equal(config.error, undefined);
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
assert.deepEqual(parsed.errors, []);
const program = ts.createProgram(measureProject ? parsed.fileNames : [owner], parsed.options);
const diagnostics = ts.getPreEmitDiagnostics(program);
const scoped = diagnostics.filter(item => !item.file || resolve(item.file.fileName) === owner);
if (scoped.length) console.error(ts.formatDiagnosticsWithColorAndContext(scoped, {
  getCurrentDirectory: () => root, getCanonicalFileName: name => name, getNewLine: () => '\n',
}));
assert.equal(scoped.length, 0, 'Dashboard owner must type-check');
console.log(measureProject
  ? `Dashboard: zero diagnostics; full Functions project still has ${diagnostics.length} diagnostics.`
  : `Dashboard: zero diagnostics; ${diagnostics.length} transitive diagnostics remain outside this owner.`);

const eslint = new ESLint({ cwd: root });
const lint = async source => (await eslint.lintText(source, { filePath: owner })).flatMap(result => result.messages)
  .filter(message => message.severity === 2);
const requireCleanLint = messages => assert.equal(messages.length, 0, 'Dashboard owner must have zero lint errors');
const before = await lint(baseline);
const after = await lint(live);
requireCleanLint(after);
const lintMutation = live.replace('educatorData: { id: string; school_id: string; role: string };', 'educatorData: any;');
assert.notEqual(lintMutation, live, 'Lint mutation must modify the synthetic source');
const mutatedErrors = await lint(lintMutation);
assert.ok(mutatedErrors.some(message => message.ruleId === '@typescript-eslint/no-explicit-any'), 'ESLint must detect the added error location');
assert.throws(() => requireCleanLint(mutatedErrors), /zero lint errors/, 'A new error must fail regardless of historical counts');
console.log(`Dashboard lint: ${before.length} historical errors; zero current errors; controlled added error rejected. Full lint remains required.`);
console.log('DASHBOARD_CONTRACTS_VERIFIED');
