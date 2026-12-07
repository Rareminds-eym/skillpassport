import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const root = fileURLToPath(new URL('../../', import.meta.url));
process.chdir(root);
const owners = ['src/features/courses/api/utils.ts',
  'src/features/courses/api/roleBasedMatcher.ts',
  'src/features/courses/api/__tests__/matchingContracts.test.ts',
  'src/features/courses/api/matchingTypes.ts',
  'src/features/courses/api/skillGapMatcher.ts',
  'src/features/courses/api/__tests__/skillGapContracts.test.ts',
  'src/features/courses/api/recommendationService.ts',
  'src/features/courses/api/profileBuilder.ts',
  'src/features/courses/api/courseRepository.ts',
  'src/features/courses/api/recommendationContracts.ts',
  'src/features/courses/api/__tests__/recommendationContracts.test.ts'].map(path => resolve(root, path));
const fixture = JSON.parse(readFileSync(new URL('./fixtures/course-matching-runtime.json', import.meta.url), 'utf8'));
const emit = source => ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, removeComments: true,
} }).outputText;
for (const [path, original] of Object.entries(fixture.files)) {
  assert.equal(createHash('sha256').update(original.source).digest('hex'), original.sha256);
  // Reviewed typing/lint edits plus awaited profile calls and exact Pages
  // decoding. Ranking, constants and existing fallback policies stay unchanged.
  const expected = original.source
    .replace("import { generateProfileAndSkillEmbeddings } from './embeddingBatch';\n", '')
    .replace("const logger = getLogger('recommendation-service');", "import { readCoursePayload } from './courseApiContracts';\nimport { recommendationCoursesSchema } from './recommendationContracts';\n\nconst logger = getLogger('recommendation-service');")
    .replaceAll('profileText = buildProfileText(assessmentResults);', 'profileText = await buildProfileText(assessmentResults);')
    .replace('.map(k => k.trim()', '.map((k) => k.trim()')
    .replace('} catch (error) {\n        // Continue', '} catch {\n        // Continue')
    .replaceAll('} catch (error) {\n      return', '} catch {\n      return')
    .replace('(technicalRes?.data || []).map', 'readCoursePayload(technicalRes, recommendationCoursesSchema).map')
    .replace('(softRes?.data || []).map', 'readCoursePayload(softRes, recommendationCoursesSchema).map')
    .replaceAll('.map(({ _matchCount, _fieldMatchCount, ...course }) => course)', '.map(({ _matchCount, _fieldMatchCount, ...course }) => { void _matchCount; void _fieldMatchCount; return course; })')
    .replaceAll('.map(({ _similarity, ...course }) => course)', '.map(({ _similarity, ...course }) => { void _similarity; return course; })')
    .replaceAll('.filter(course => course.embedding && Array.isArray(course.embedding))', '.filter((course) => !!(course.embedding && Array.isArray(course.embedding)))')
    .replace('} catch (error) {\n      return [];', '} catch {\n      return [];')
    .replace('    if (courseMap.has(course.course_id)) {\n      // Course already exists from direct match - boost its score\n      const existing = courseMap.get(course.course_id);', '    const existing = courseMap.get(course.course_id);\n    if (existing) {\n      // Course already exists from direct match - boost its score')
    .replace("import { getLogger } from '@/shared/config/logging';\n\nconst logger = getLogger('course-utils');", '')
    .replace('/[\\[\\]]/g', '/[[\\]]/g')
    .replace("import { calculateRelevanceScore } from './utils';\nimport { parseEmbedding } from './utils';", "import { calculateRelevanceScore, parseEmbedding } from './utils';")
    .replace('.filter(course => {\n        const hasEmbedding', '.filter((course) => {\n        const hasEmbedding')
    .replace('return hasEmbedding;', 'return !!hasEmbedding;')
    .replace('.map(({ _similarity, ...course }) => course);', '.map(({ _similarity, ...course }) => { void _similarity; return course; });')
    .replace('.map(({ _matchCount, _domainMatchCount, ...course }) => course);', '.map(({ _matchCount, _domainMatchCount, ...course }) => { void _matchCount; void _domainMatchCount; return course; });');
  const source = readFileSync(resolve(root, path), 'utf8');
  const verify = candidate => assert.equal(createHash('sha256').update(emit(candidate)).digest('hex'), createHash('sha256').update(emit(expected)).digest('hex'), `Unapproved runtime change: ${path}`);
  verify(source);
  assert.throws(() => verify(source + '\nconsole.log("synthetic-runtime-change");\n'), /Unapproved runtime change/);
}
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
assert.equal(diagnostics.length, 0, 'Course matching owners do not type-check');
for (const args of [
  ['node_modules/eslint/bin/eslint.js', ...owners, 'scripts/checks/verify-course-matching-contracts.mjs'],
  ['node_modules/vitest/vitest.mjs', 'run', '--config', 'vitest.ci.config.js', owners[2], owners[5], owners[10]],
]) {
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 1024 * 1024 });
  if (result.error || result.status !== 0) {
    process.stderr.write(result.stdout || ''); process.stderr.write(result.stderr || '');
    throw new Error('Course matching verification failed');
  }
}
console.log('COURSE_MATCHING_CONTRACTS_VERIFIED');
