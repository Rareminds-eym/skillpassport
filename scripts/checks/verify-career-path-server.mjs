import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { ESLint } from 'eslint';

const root = fileURLToPath(new URL('../../', import.meta.url));
process.chdir(root);
const service = resolve(root, 'src/features/counselling/api/aiCareerPathService.ts');
const browser = resolve(root, 'src/features/counselling/api/careerPathCompletion.ts');
const server = resolve(root, 'functions/api/career/path-completion.ts');
const shared = resolve(root, 'shared/career-path.ts');
function verifyBrowserBoundary(source) {
  assert.ok(!/import\.meta\.env|dangerouslyAllowBrowser|new\s+OpenAI\s*\(|https:\/\/openrouter\.ai\/api\//.test(source),
    'This service must not use browser provider secrets or call the provider directly');
}
for (const owner of [service, browser]) {
  const source = readFileSync(owner, 'utf8');
  verifyBrowserBoundary(source);
  assert.throws(() => verifyBrowserBoundary(source + '\nconst injected = import.meta.env.VITE_OPENAI_API_KEY;'),
    'The browser-secret negative control must be rejected');
}
function compile(project, owners, invalid = false) {
  const config = ts.readConfigFile(resolve(root, project), ts.sys.readFile);
  assert.equal(config.error, undefined);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  assert.deepEqual(parsed.errors, []);
  const host = ts.createCompilerHost(parsed.options);
  const read = host.readFile.bind(host);
  host.readFile = path => {
    const source = read(path);
    return invalid && resolve(path) === server ? source + '\nexport const invalidCareerResponse: Response = 42;\n' : source;
  };
  const program = ts.createProgram(owners, parsed.options, host);
  return ts.sortAndDeduplicateDiagnostics(owners.flatMap(path => {
    const source = program.getSourceFile(path);
    assert.ok(source, 'Boundary owner must be compiled');
    return ts.getPreEmitDiagnostics(program, source);
  }));
}
assert.ok(compile('tsconfig.functions.json', [server], true).some(item => item.code === 2322
  && item.file && resolve(item.file.fileName) === server), 'Invalid server response control must fail');
const configuration = resolve(root, 'functions/api/shared/ai-config.ts');
const functionOwners = [server, shared, configuration, resolve(root, 'functions/__tests__/career-path-server.test.ts')];
const appOwners = [browser, shared, resolve(root, 'src/features/counselling/api/__tests__/careerPathCompletion.test.ts')];
const diagnostics = [
  ...compile('tsconfig.functions.json', functionOwners),
  ...compile('tsconfig.app.json', appOwners),
];
if (diagnostics.length) console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
  getCurrentDirectory: () => root, getCanonicalFileName: path => path, getNewLine: () => '\n',
}));
assert.equal(diagnostics.length, 0, 'New boundary owners and regressions must type-check');
// The legacy service's unrelated unused role-overview parser remains in the full-quality backlog.
const eslint = new ESLint({ cwd: root });
// Existing central configuration retains full-project lint debt; its types are checked above.
const results = await eslint.lintFiles([...new Set([...functionOwners, ...appOwners])].filter(owner => owner !== configuration).concat(fileURLToPath(import.meta.url)));
const errors = results.reduce((count, result) => count + result.errorCount, 0);
if (errors) console.error(await (await eslint.loadFormatter('stylish')).format(results));
assert.equal(errors, 0, 'New boundary code and regressions must lint');
console.log('CAREER_PATH_SERVER_VERIFIED');
