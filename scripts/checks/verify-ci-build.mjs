import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileEnvironment } from '../lib/compile-environment.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
export function verifyCiBuild({ run = spawnSync, environment = process.env } = {}) {
  const env = compileEnvironment(environment);
  const checks = [
    ['configuration types', ['node_modules/typescript/bin/tsc', '--noEmit', '-p', 'tsconfig.node.json']],
    ['configuration lint', ['node_modules/eslint/bin/eslint.js', 'vite.config.ts']],
    ['build and workflow contracts', ['--test', 'scripts/__tests__/clean-install-inputs.test.mjs', 'scripts/__tests__/pages-config.test.mjs', 'scripts/__tests__/vite-build.test.mjs', 'scripts/__tests__/verification-fixtures.test.mjs', 'scripts/__tests__/ci-workflow.test.mjs', 'scripts/__tests__/browser-artifact.test.mjs', 'scripts/__tests__/eslint-imports.test.mjs']],
    ...['pages-context-imports', 'auth-guard-contracts', 'shared-utility-contracts', 'entity-model-contracts', 'admin-unused-imports', 'local-type-owners', 'course-contracts', 'course-progress-contracts', 'course-progress-access', 'course-progress-query', 'course-playback-contracts', 'course-catalog-contracts', 'course-matching-contracts', 'educator-review', 'dashboard-contracts', 'curricular-contracts', 'curricular-security', 'career-path-server'].map(name => [name, [`scripts/checks/verify-${name}.mjs`]]),
    ['application contracts', ['node_modules/vitest/vitest.mjs', 'run', '--config', 'vitest.ci.config.js',
      'functions/__tests__/api/recommendation-surfaces.test.ts',
      'functions/__tests__/property/shared-utilities.property.test.ts',
      'src/entities/__tests__/model-contracts.test.ts',
      'src/features/educator-copilot/api/index.test.ts', 'src/features/assessment/index.test.ts', 'src/features/subscription/api/index.test.ts',
      'src/features/subscription/api/paymentsApiService.test.ts', 'src/features/subscription/api/razorpayService.test.ts',
      'functions/__tests__/educator-data-access.test.ts', 'functions/__tests__/educator-header-identity.test.ts',
      'functions/__tests__/curricular-access.test.ts',
      'functions/__tests__/career-path-server.test.ts', 'src/features/counselling/api/__tests__/careerPathCompletion.test.ts',
      'functions/__tests__/career-flow-boundaries.test.ts',
      'src/features/notifications/model/__tests__/useNotifications.identity.test.tsx',
      'src/features/notifications/model/__tests__/retained-audit.test.tsx',
      'src/pages/educator/__tests__/Assessments.assignments.test.tsx', 'src/features/educator/api/assignmentsService.test.ts',
      'src/pages/admin/schoolAdmin/__tests__/SkillCurricular.test.tsx',
      'src/features/college-admin/ui/__tests__/AssignmentFileUpload.services.test.tsx']],
    ['frontend modes and Functions compilation', ['scripts/checks/verify-build-exports.mjs']],
  ];
  for (const [label, args] of checks) {
    const result = run(process.execPath, args.map(arg => arg.startsWith('node_modules/') ? join(root, arg) : arg), {
      cwd: root, env, encoding: 'utf8', timeout: 480000, maxBuffer: 8 * 1024 * 1024,
    });
    // Child output can include registry/environment data; report only the owned check.
    if (result.error || result.signal || result.status !== 0) throw new Error(`CI verification failed: ${label} (exit ${result.status ?? 'unavailable'}).`);
    console.log(`Verified: ${label}`);
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { verifyCiBuild(); console.log('CI_BUILD_VERIFIED'); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
