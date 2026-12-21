import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../../', import.meta.url));
process.chdir(root);
for (const [configuration, paths] of [
  ['tsconfig.functions.json', ['functions/lib/read-all-rows.ts', 'functions/api/educator-copilot/actions.ts', 'functions/lib/educator-data-access.ts', 'functions/api/educator/actions.ts',
    'functions/api/educator/handlers/assignments.ts', 'functions/api/educator/handlers/educatorInfo.ts', 'functions/api/educator/handlers/learners.ts', 'functions/api/educator/handlers/utilities.ts',
    'functions/__tests__/educator-data-access.test.ts', 'functions/__tests__/educator-header-identity.test.ts']],
  ['tsconfig.app.json', ['src/pages/educator/__tests__/Assessments.assignments.test.tsx', 'src/features/educator/api/assignmentsService.test.ts', 'src/features/college-admin/ui/__tests__/AssignmentFileUpload.services.test.tsx', 'src/features/notifications/model/useNotifications.ts',
    'src/features/notifications/model/__tests__/useNotifications.identity.test.tsx',
    'src/features/notifications/model/__tests__/retained-audit.test.tsx']],
]) {
  const config = ts.readConfigFile(resolve(root, configuration), ts.sys.readFile);
  assert.equal(config.error, undefined);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  assert.deepEqual(parsed.errors, []);
  const owners = paths.map(path => resolve(root, path));
  const program = ts.createProgram(owners, parsed.options);
  const diagnostics = ts.getPreEmitDiagnostics(program);
  const scoped = diagnostics.filter(item => !item.file || owners.includes(resolve(item.file.fileName)));
  if (scoped.length) console.error(ts.formatDiagnosticsWithColorAndContext(scoped, {
    getCurrentDirectory: () => root, getCanonicalFileName: name => name, getNewLine: () => '\n',
  }));
  assert.equal(scoped.length, 0, 'Changed educator review contracts do not type-check');
  console.log(`${configuration}: changed contracts pass; ${diagnostics.length - scoped.length} transitive diagnostics remain outside this scope.`);
}
console.log('EDUCATOR_REVIEW_CONTRACTS_VERIFIED');
