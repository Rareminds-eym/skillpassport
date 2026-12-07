import { beforeEach, expect, it, vi } from 'vitest';
import { combineAndRankCourses, getCoursesForSkillGap, getCoursesForMultipleSkillGaps, getDirectSkillMatches, getSemanticSkillMatches } from '../skillGapMatcher';
import { MAX_COURSES_PER_SKILL_GAP, SKILL_SIMILARITY_THRESHOLD } from '../config';
import type { SkillEmbeddingCourse, SkillMatchCourse } from '../matchingTypes';

const boundary = vi.hoisted(() => ({ generateSkillEmbedding: vi.fn(), fetchCoursesWithEmbeddings: vi.fn(), fetchCoursesBySkillName: vi.fn() }));
vi.mock('../embeddingService', () => ({ generateSkillEmbedding: boundary.generateSkillEmbedding }));
vi.mock('../courseRepository', () => ({ fetchCoursesWithEmbeddings: boundary.fetchCoursesWithEmbeddings, fetchCoursesBySkillName: boundary.fetchCoursesBySkillName }));
beforeEach(() => {
  vi.resetAllMocks();
  boundary.generateSkillEmbedding.mockResolvedValue([1, 0]);
  boundary.fetchCoursesWithEmbeddings.mockResolvedValue([]);
  boundary.fetchCoursesBySkillName.mockResolvedValue([]);
});
const row = (course_id: string, embedding: number[] | null = [1, 0]): SkillEmbeddingCourse => ({ course_id, title: 'SQL Practice', skills: ['SQL'], embedding });
const direct = (course_id: string, strength: number): SkillMatchCourse => ({ ...row(course_id), match_type: 'direct', match_strength: strength, matched_skill: 'SQL' });

it('returns direct repository rows without rewriting fields or skill names', async () => {
  const rows = [direct('direct', 0.8)];
  boundary.fetchCoursesBySkillName.mockResolvedValue(rows);
  expect(await getDirectSkillMatches('SQL')).toBe(rows);
  expect(boundary.fetchCoursesBySkillName).toHaveBeenCalledWith('SQL');
});
it('uses real cosine ranking, configured threshold and existing semantic result projection', async () => {
  const rows = [row('opposite', [-1, 0]), row('middle', [0, 1]), row('best')];
  const result = await getSemanticSkillMatches('SQL', rows);
  expect(result.map(course => course.course_id)).toEqual([
    { id: 'best', score: 1 }, { id: 'middle', score: 0 }, { id: 'opposite', score: -1 },
  ].filter(item => item.score >= SKILL_SIMILARITY_THRESHOLD).map(item => item.id));
  expect(result[0]).toMatchObject({ match_type: 'semantic', match_strength: 1, _similarity: 1, skills: ['SQL'], target_outcomes: [] });
  expect(result[0]).not.toHaveProperty('embedding');
  expect(boundary.fetchCoursesWithEmbeddings).not.toHaveBeenCalled();
});
it('retains the five semantic candidate limit before the configured final limit', async () => {
  expect(await getSemanticSkillMatches('SQL', Array.from({ length: 8 }, (_, i) => row(`candidate-${i}`)))).toHaveLength(5);
});
it('retains array-only eligibility and empty-array prefetch semantics', async () => {
  boundary.fetchCoursesWithEmbeddings.mockResolvedValue([{ ...row('string'), embedding: '[1,0]' }, row('null', null), row('valid')]);
  expect((await getSemanticSkillMatches('SQL')).map(course => course.course_id)).toEqual(['valid']);
  boundary.fetchCoursesWithEmbeddings.mockClear();
  expect(await getSemanticSkillMatches('SQL', [])).toEqual([]);
  expect(boundary.fetchCoursesWithEmbeddings).not.toHaveBeenCalled();
});
it('retains existing no-match returns on provider and repository failures', async () => {
  boundary.generateSkillEmbedding.mockRejectedValueOnce(new Error('synthetic provider failure'));
  expect(await getSemanticSkillMatches('SQL')).toEqual([]);
  expect(boundary.fetchCoursesWithEmbeddings).not.toHaveBeenCalled();
  boundary.fetchCoursesWithEmbeddings.mockRejectedValueOnce(new Error('synthetic repository failure'));
  expect(await getSemanticSkillMatches('SQL')).toEqual([]);
});
it('merges duplicates, caps boosts, preserves direct metadata and does not mutate input matches', () => {
  const rows = [direct('shared', 0.9), direct('other', 0)];
  const original = structuredClone(rows);
  const result = combineAndRankCourses(rows, [{ ...direct('shared', 1), match_type: 'semantic' }, { ...direct('semantic', 0.8), match_type: 'semantic' }], 'sql');
  expect(result.map(course => course.course_id)).toEqual(['shared', 'semantic', 'other']);
  expect(result[0]).toMatchObject({ relevance_score: 100, match_type: 'direct', match_reasons: ['Directly teaches SQL', 'Strong semantic match to skill'] });
  expect(result[1].match_reasons).toEqual(['Semantically related to skill']);
  expect(rows).toEqual(original);
});
it('preserves last direct duplicate and repeated semantic boost behavior', () => {
  const result = combineAndRankCourses([direct('shared', -1), { ...direct('shared', 0), title: 'Last direct' }], [direct('shared', 1), direct('shared', 1)], 'sql');
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({ title: 'Last direct', relevance_score: 70 });
  expect(result[0].match_reasons).toHaveLength(3);
});
it('applies the configured final limit and real explanations to ranked matches', async () => {
  boundary.fetchCoursesBySkillName.mockResolvedValue(Array.from({ length: MAX_COURSES_PER_SKILL_GAP + 2 }, (_, i) => direct(`course-${i}`, 1)));
  const result = await getCoursesForSkillGap({ skill: 'SQL' }, []);
  expect(result).toHaveLength(MAX_COURSES_PER_SKILL_GAP);
  expect(result[0]).toMatchObject({ skill_gap_addressed: 'SQL', why_this_course: 'This course directly covers SQL, helping you build proficiency in this area.' });
});
it('ignores absent skills without I/O and retains enclosing failure returns', async () => {
  for (const gap of [null, undefined, { skill: '' }]) expect(await getCoursesForSkillGap(gap)).toEqual([]);
  expect(boundary.fetchCoursesBySkillName).not.toHaveBeenCalled();
  boundary.fetchCoursesBySkillName.mockRejectedValueOnce(new Error('synthetic direct failure'));
  expect(await getCoursesForSkillGap({ skill: 'SQL' })).toEqual([]);
});
it('fetches semantic candidates once and reuses them across valid skills', async () => {
  boundary.fetchCoursesWithEmbeddings.mockResolvedValue([row('shared')]);
  const result = await getCoursesForMultipleSkillGaps([null, { skill: '' }, { skill: 'SQL' }, undefined, { skill: 'Data' }]);
  expect(Object.keys(result)).toEqual(['SQL', 'Data']);
  expect(result.SQL[0].skill_gap_addressed).toBe('SQL');
  expect(result.Data[0].skill_gap_addressed).toBe('Data');
  expect(boundary.fetchCoursesWithEmbeddings).toHaveBeenCalledOnce();
  expect(boundary.fetchCoursesBySkillName.mock.calls).toEqual([['SQL'], ['Data']]);
});
it('retains empty batch results and failure return without extra requests', async () => {
  for (const gaps of [null, undefined, []]) expect(await getCoursesForMultipleSkillGaps(gaps)).toEqual({});
  expect(boundary.fetchCoursesWithEmbeddings).not.toHaveBeenCalled();
  boundary.fetchCoursesWithEmbeddings.mockRejectedValue(new Error('synthetic preload failure'));
  expect(await getCoursesForMultipleSkillGaps([{ skill: 'SQL' }])).toEqual({});
  expect(boundary.fetchCoursesBySkillName).not.toHaveBeenCalled();
});
