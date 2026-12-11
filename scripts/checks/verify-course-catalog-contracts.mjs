import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../../', import.meta.url));
process.chdir(root);
const owners = ['src/features/courses/model/useCourses.ts',
  'src/features/courses/model/useCourseEnrollment.ts',
  'src/features/courses/model/__tests__/courseCatalogHooks.test.tsx',
  'src/features/courses/api/courseApiContracts.ts',
  'src/features/courses/api/courseCatalogContracts.ts',
  'src/features/courses/api/courseProgressContracts.ts',
  'src/shared/lib/queryKeys/courses.ts'].map(path => resolve(root, path));
const config = ts.readConfigFile(resolve(root, 'tsconfig.app.json'), ts.sys.readFile);
assert.equal(config.error, undefined);
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
assert.deepEqual(parsed.errors, []);
const scoped = diagnostics => diagnostics.filter(item => !item.file || owners.includes(resolve(item.file.fileName)));
const host = ts.createCompilerHost(parsed.options);
const read = host.readFile.bind(host);
host.readFile = path => resolve(path) === owners[0]
  ? read(path) + '\nconst invalidProgressContract: number = "invalid"; void invalidProgressContract;\n'
  : read(path);
assert.ok(scoped(ts.getPreEmitDiagnostics(ts.createProgram(owners, parsed.options, host)))
  .some(item => item.code === 2322), 'Compiler failed to reject an invalid contract');
const program = ts.createProgram(owners, parsed.options);
owners.forEach(path => assert.ok(program.getSourceFile(path)));
const diagnostics = scoped(ts.getPreEmitDiagnostics(program));
if (diagnostics.length) console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
  getCurrentDirectory: () => root, getCanonicalFileName: name => name, getNewLine: () => '\n',
}));
assert.equal(diagnostics.length, 0, 'Course progress owners do not type-check');
for (const args of [
  ['node_modules/eslint/bin/eslint.js', ...owners, 'scripts/checks/verify-course-catalog-contracts.mjs'],
  ['node_modules/vitest/vitest.mjs', 'run', '--config', 'vitest.ci.config.js', owners[2]],
]) {
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 1024 * 1024 });
  if (result.error || result.status !== 0) {
    process.stderr.write(result.stdout || ''); process.stderr.write(result.stderr || '');
    throw new Error('Course progress verification failed');
  }
}
console.log('COURSE_CATALOG_CONTRACTS_VERIFIED');
