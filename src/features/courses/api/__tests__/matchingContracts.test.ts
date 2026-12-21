import { beforeEach, expect, it, vi } from 'vitest';
import * as fc from 'fast-check';
import { calculateRelevanceScore, parseEmbedding, generateMatchReasons, identifySkillGapsAddressed, generateWhyThisCourse } from '../utils';
import { matchCoursesForRole } from '../roleBasedMatcher';
import type { RoleMatchCourse } from '../matchingTypes';
const embedding = vi.hoisted(() => ({ generateEmbedding: vi.fn() }));
vi.mock('../embeddingService', () => embedding);
beforeEach(() => { vi.resetAllMocks(); embedding.generateEmbedding.mockResolvedValue([1, 0]); });

it('checks the actual relevance function bounds, endpoints and monotonicity', () => {
  expect([-2, -1, 0, 1, 2].map(calculateRelevanceScore)).toEqual([0, 0, 50, 100, 100]);
  fc.assert(fc.property(fc.double({ min: -100, max: 100, noNaN: true }), fc.double({ min: -100, max: 100, noNaN: true }), (a, b) => {
    const score = calculateRelevanceScore(a);
    expect(Number.isInteger(score)).toBe(true);
    expect(score).toBeGreaterThanOrEqual(0); expect(score).toBeLessThanOrEqual(100);
    if (a <= b) expect(score).toBeLessThanOrEqual(calculateRelevanceScore(b));
  }));
});
it('preserves the existing array, JSON, raw vector and permissive invalid-number parsing behavior', () => {
  const vector = [1, 2];
  expect(parseEmbedding(vector)).toBe(vector);
  expect(parseEmbedding('[1,2]')).toEqual(vector);
  expect(parseEmbedding('1,2')).toEqual(vector);
  expect(parseEmbedding('[1,2')).toEqual(vector);
  expect(parseEmbedding('1,2]')).toEqual(vector);
  expect(parseEmbedding(null)).toBeNull(); expect(parseEmbedding({})).toBeNull();
  expect(parseEmbedding('bad')).toEqual([NaN]);
  expect(parseEmbedding('["existing permissive value"]')).toEqual(['existing permissive value']);
});
it('prioritizes skill reasons and then career domains, with the existing default reason', () => {
  const profile = { skillGap: { priorityA: [{ skill: 'data' }], priorityB: [{ skill: 'communication' }] },
    careerFit: { clusters: [{ domains: ['finance'] }] } };
  expect(generateMatchReasons({ skills: ['Data Analysis', 'Communication'], description: 'Finance skills' }, profile)).toEqual([
    'Addresses priority skill: Data Analysis', 'Develops skill: Communication', 'Relevant to finance domain',
  ]);
  expect(generateMatchReasons({}, {})).toEqual(['Matches your career profile']);
});
it('deduplicates addressed skills across priorities and matches title, description and skill terms', () => {
  const profile = { skillGap: { priorityA: [{ skill: 'SQL' }, {}, { skill: 'Writing' }], priorityB: [{ skill: 'SQL' }, { skill: 'Data' }] } };
  expect(identifySkillGapsAddressed({ skills: ['SQL Programming'], title: 'Writing', description: 'Data' }, profile)).toEqual(['SQL', 'Writing', 'Data']);
  expect(identifySkillGapsAddressed({}, {})).toEqual([]);
});
it.each([
  { course: { matched_skill: 'SQL' }, expected: 'This course directly covers SQL, helping you build proficiency in this area.' },
  { course: { matched_skill: 'Database' }, expected: 'This course teaches Database, which is closely related to SQL.' },
  { course: { skills: ['SQL Basics'] }, expected: 'This course covers SQL Basics, which will help develop your SQL skills.' },
  { course: { title: 'SQL Practice' }, expected: 'This course focuses on SQL as indicated by its title and curriculum.' },
  { course: { description: 'Learn SQL' }, expected: 'This course content addresses SQL concepts and applications.' },
  { course: { match_type: 'semantic' }, expected: 'This course content is semantically aligned with SQL development.' },
  { course: {}, expected: 'This course can help you develop skills related to SQL.' },
])('preserves the explanation for $course', ({ course, expected }) => {
  expect(generateWhyThisCourse(course, { skill: 'SQL' })).toBe(expected);
});
function row(course_id: string, embeddingValue: unknown, title = 'Software programming'): RoleMatchCourse {
  return { course_id, title, code: course_id, description: 'Learning', duration: 'Short', category: 'Technical',
    course_type: 'workshop', skills: ['Programming'], target_outcomes: ['Practice'], embedding: embeddingValue };
}
it('ranks actual vector matches, limits results and removes internal scoring fields', async () => {
  const result = await matchCoursesForRole('Software Developer', 'Technology', [row('opposite', [-1, 0]), row('middle', [0, 1]), row('best', '[1,0]')], 2);
  expect(result.map(course => course.course_id)).toEqual(['best', 'middle']);
  expect(result.map(course => course.relevance_score)).toEqual([100, 50]);
  expect(result[0]).toMatchObject({ course_type: 'workshop', match_reason: 'Matched to Software Developer role', skills: ['Programming'], target_outcomes: ['Practice'] });
  result.forEach(course => expect(course).not.toHaveProperty('_similarity'));
  expect(embedding.generateEmbedding).toHaveBeenCalledOnce();
  expect(embedding.generateEmbedding.mock.calls[0][0]).toContain('Job Role: Software Developer');
});
it('retains existing keyword matching when embedding generation fails', async () => {
  embedding.generateEmbedding.mockRejectedValue(new Error('Provider unavailable'));
  const result = await matchCoursesForRole('Accountant', 'Finance', [row('other', null, 'Painting'), row('finance', null, 'Accounting finance taxation')], 1);
  expect(result).toHaveLength(1); expect(result[0].course_id).toBe('finance');
  expect(result[0].match_reason).toBe('Strong domain match for Accountant');
  expect(result[0]).not.toHaveProperty('_matchCount'); expect(result[0]).not.toHaveProperty('_domainMatchCount');
});
it('retains existing keyword/popularity behavior when course embeddings are unavailable', async () => {
  const result = await matchCoursesForRole('Unrelated Role', '', [row('first', null, 'Painting'), row('second', null, 'Music')], 1);
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({ course_id: 'first', relevance_score: 50, match_reason: 'Recommended course' });
});
it('returns no matches for empty inputs without invoking the embedding provider', async () => {
  expect(await matchCoursesForRole(' ')).toEqual([]);
  expect(await matchCoursesForRole('Accountant', '', [])).toEqual([]);
  expect(embedding.generateEmbedding).not.toHaveBeenCalled();
});
