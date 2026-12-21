import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../../', import.meta.url));
process.chdir(root);
const arguments_ = process.argv.slice(2);
assert.ok(arguments_.length <= 1 && arguments_.every(argument => argument === '--measure-project'), 'Choose explicit project measurement or the default scoped check');
const measureProject = arguments_.includes('--measure-project');
const fixture = resolve(root, 'functions/__typechecks__/auth-guards.ts');
const orgFixture = resolve(root, 'functions/__tests__/enforcement/org-scoping.test.ts');
const environmentOwner = resolve(root, 'functions/lib/types.ts');
const owner = resolve(root, 'functions/lib/auth.ts');
const dispatcher = resolve(root, 'functions/api/user/[[path]].ts');
const dispatcherSource = readFileSync(dispatcher, 'utf8');
const baseline = JSON.parse(readFileSync(new URL('./fixtures/auth-guard-baseline.json', import.meta.url), 'utf8'));
const adminOwners = ['functions/api/learners/actions.ts', 'functions/api/settings/[[path]].ts',
  'functions/__tests__/enforcement/per-endpoint-deny.test.ts'].map(path => {
  const file = resolve(root, path);
  const source = readFileSync(file, 'utf8');
  const emitted = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, removeComments: true,
  } }).outputText;
  assert.equal(createHash('sha256').update(emitted).digest('hex'), baseline.adminPagesOwners[path].emittedSha256,
    `The Pages context correction changed runtime JavaScript: ${path}`);
  return { file, source };
});
const scopedOwners = new Set([owner, dispatcher, fixture, orgFixture, environmentOwner, ...adminOwners.map(item => item.file)]);
const emitted = ts.transpileModule(readFileSync(owner, 'utf8'), { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, removeComments: true,
} }).outputText;
assert.equal(createHash('sha256').update(emitted).digest('hex'), baseline.emittedSha256, 'The type correction changed runtime JavaScript');
const orgSource = readFileSync(orgFixture, 'utf8');
const orgEmitted = ts.transpileModule(orgSource, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, removeComments: true,
} }).outputText;
assert.equal(createHash('sha256').update(orgEmitted).digest('hex'), baseline.orgScopeFixture.emittedSha256, 'The fixture type correction changed runtime authority tests');
const environmentEmitted = ts.transpileModule(readFileSync(environmentOwner, 'utf8'), { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, removeComments: true,
} }).outputText;
assert.equal(createHash('sha256').update(environmentEmitted).digest('hex'), baseline.environmentTypes.emittedSha256, 'The environment type correction changed runtime JavaScript');
const configPath = resolve(root, 'tsconfig.functions.json');
const config = ts.readConfigFile(configPath, ts.sys.readFile);
assert.equal(config.error, undefined);
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
assert.deepEqual(parsed.errors, []);
const source = readFileSync(fixture, 'utf8');
const check = ({ guardExtra = '', orgExtra = '', dispatcherExtra = '', adminExtra = '', measure = false } = {}) => {
  const host = ts.createCompilerHost(parsed.options);
  const read = host.readFile.bind(host);
  host.readFile = path => {
    const admin = adminOwners.find(item => item.file === resolve(path));
    return resolve(path) === fixture ? source + guardExtra
      : resolve(path) === orgFixture ? orgSource + orgExtra
      : resolve(path) === dispatcher ? dispatcherSource + dispatcherExtra
      : admin ? admin.source + adminExtra : read(path);
  };
  const program = ts.createProgram(measure ? parsed.fileNames : [fixture, orgFixture, environmentOwner, dispatcher, ...adminOwners.map(item => item.file)], parsed.options, host);
  assert.ok(program.getSourceFile(owner));
  assert.ok(program.getSourceFile(orgFixture));
  assert.ok(program.getSourceFile(dispatcher));
  for (const item of adminOwners) assert.ok(program.getSourceFile(item.file));
  const diagnostics = ts.getPreEmitDiagnostics(program);
  const scoped = diagnostics.filter(item => !item.file || scopedOwners.has(resolve(item.file.fileName)));
  return { scoped, outside: diagnostics.length - scoped.length, total: diagnostics.length };
};
// The same compiler path must reject a deliberately invalid response contract.
const guardExtra = '\nexport const syntheticInvalidResponse: Response = 42;\n'
  + 'export const syntheticUnknownBinding: PagesEnv = { SYNTHETIC_UNKNOWN_BINDING: "isolated" };\n'
  + 'export const syntheticInvalidBindingValue: PagesEnv = { SUPABASE_URL: 42 };\n'
  + 'export const syntheticIncompleteContext: AuthenticatedPagesContext = { request: new Request("https://example.test"), env: {} };\n';
const negative = check({
  guardExtra,
  orgExtra: '\nexport const syntheticInvalidOrgResponse: Response = 42;\n',
  dispatcherExtra: '\nexport function syntheticUnusedCallback(syntheticUnusedParameter: unknown) { return undefined; }\n',
  adminExtra: '\nexport const syntheticInvalidAdminResponse: Response = 42;\n',
});
assert.ok(negative.scoped.some(item => item.code === 2322 && item.file && resolve(item.file.fileName) === fixture), 'Type-error negative control did not fail');
assert.ok(negative.scoped.some(item => item.code === 2322 && item.file && resolve(item.file.fileName) === orgFixture), 'Org fixture type-error negative control did not fail');
assert.ok(negative.scoped.some(item => item.code === 6133 && item.file && resolve(item.file.fileName) === dispatcher
  && item.file.getLineAndCharacterOfPosition(item.start ?? 0).line === dispatcherSource.split('\n').length), 'Dispatcher unused-parameter negative control did not fail');
for (const admin of adminOwners) {
  assert.ok(negative.scoped.some(item => item.code === 2322 && item.file && resolve(item.file.fileName) === admin.file
    && item.file.getLineAndCharacterOfPosition(item.start ?? 0).line === admin.source.split('\n').length), 'Admin Pages owner type-error control did not fail');
}
for (const [marker, code] of [['syntheticUnknownBinding', 2353], ['syntheticInvalidBindingValue', 2322], ['syntheticIncompleteContext', 2322]]) {
  const injected = source + guardExtra;
  const index = injected.indexOf(marker);
  assert.notEqual(index, -1, 'Negative control marker must exist');
  const line = injected.slice(0, index).split('\n').length - 1;
  assert.ok(negative.scoped.some(item => item.code === code && item.file && resolve(item.file.fileName) === fixture
    && item.file.getLineAndCharacterOfPosition(item.start ?? 0).line === line), `Negative control was accepted: ${marker}`);
}
const actual = check({ measure: measureProject });
if (actual.scoped.length) {
  console.error(ts.formatDiagnosticsWithColorAndContext(actual.scoped, {
    getCurrentDirectory: () => root, getCanonicalFileName: name => name, getNewLine: () => '\n',
  }));
}
assert.equal(actual.scoped.length, 0, 'Authorization guard call contracts do not type-check');
console.log(measureProject
  ? `Auth owners, user dispatcher and fixtures: zero diagnostics; full Functions project still has ${actual.total} diagnostics.`
  : `Auth owners, user dispatcher and fixtures: zero diagnostics; ${actual.outside} transitive diagnostics in other modules remain uncertified.`);
console.log('AUTH_GUARD_TYPES_VERIFIED');
