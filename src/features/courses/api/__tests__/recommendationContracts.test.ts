import { beforeEach, expect, it, vi } from 'vitest';
import { apiSuccess } from '../../../../../functions/lib/response';
import { buildProfileText } from '../profileBuilder';
import { getRecommendedCourses, getRecommendedCoursesByType, fallbackKeywordMatching } from '../recommendationService';
import { fetchBasicCourses, fetchCoursesWithEmbeddings, fetchCoursesBySkillType, fetchCoursesBySkillName } from '../courseRepository';
import { readCoursePayload } from '../courseApiContracts';
import { recommendationCoursesSchema } from '../recommendationContracts';
import { MAX_RECOMMENDATIONS, MIN_SIMILARITY_THRESHOLD, DEFAULT_FALLBACK_SCORE } from '../config';
import type { CourseMatchProfile } from '../matchingTypes';

const io = vi.hoisted(() => ({ fetch: vi.fn(), generateEmbedding: vi.fn(), getDomainKeywordsWithCache: vi.fn() }));
vi.mock('@/shared/api/ssoClient', () => ({ ssoClient: { fetch: io.fetch } }));
vi.mock('../embeddingService', () => ({ generateEmbedding: io.generateEmbedding }));
vi.mock('../fieldDomainService', () => ({ getDomainKeywordsWithCache: io.getDomainKeywordsWithCache }));
const row = (course_id: string, embedding: number[] | null = [1, 0]) => ({ course_id, title: 'SQL Practice', code: 'SYNTHETIC', description: 'SQL learning', duration: 'Short', category: 'Technical', skills: ['SQL'], target_outcomes: ['Practice'], embedding, status: 'Database-owned status', extra_column: 'Retained' });
const profile: CourseMatchProfile = { skillGap: { priorityA: [{ skill: 'SQL' }] } };
beforeEach(() => {
  vi.resetAllMocks();
  io.getDomainKeywordsWithCache.mockResolvedValue('Data, SQL');
  io.generateEmbedding.mockImplementation(async (text: unknown) => {
    if (typeof text !== 'string') throw new Error('Expected resolved profile text');
    return [1, 0];
  });
  io.fetch.mockImplementation(async () => apiSuccess([]));
});

it('builds the real profile in priority order using the consumed assessment fields', async () => {
  const text = await buildProfileText({ stream: 'Synthetic field', branch_field: 'Unused branch',
    skillGap: { priorityA: [{ skill: 'SQL' }, {}], priorityB: [{ skill: 'Writing' }], currentStrengths: ['Logic'], recommendedTrack: 'Practice' },
    careerFit: { clusters: [{ title: '' }, { title: 'Analyst', domains: ['Data'], roles: { entry: ['Junior analyst'] } }, { title: 'Writer' }, { title: 'Engineer' }, { title: 'Excluded' }] },
    employability: { improvementAreas: ['Teamwork'], strengthAreas: ['Communication'] }, riasec: { code: 'ISA' }, aptitude: { topStrengths: ['Numerical'] } });
  expect(text.split('\n\n')).toEqual(['Learner Field of Study: Synthetic field', 'Domain Focus: Data, SQL', 'Priority Skills to Develop: SQL', 'Secondary Skills to Develop: Writing', 'Current Strengths: Logic', 'Recommended Learning Track: Practice', 'Career Interests: Analyst, Writer, Engineer', 'Target Domains: Data', 'Target Roles: Junior analyst', 'Areas to Improve: Teamwork', 'Employability Strengths: Communication', 'RIASEC Profile: ISA', 'Aptitude Strengths: Numerical']);
});
it('retains branch-field selection and profile behavior when domain lookup fails', async () => {
  io.getDomainKeywordsWithCache.mockRejectedValue(new Error('Synthetic unavailable domain service'));
  expect(await buildProfileText({ branch_field: 'Synthetic branch' })).toBe('Learner Field of Study: Synthetic branch');
  await expect(buildProfileText(null)).rejects.toThrow('Assessment results are required');
  await expect(buildProfileText({})).rejects.toThrow('must contain skill gaps or career clusters');
});
it('waits for the real asynchronous profile before embedding or repository I/O', async () => {
  let resolveKeywords!: (value: string) => void;
  io.getDomainKeywordsWithCache.mockImplementation(() => new Promise<string>(resolve => { resolveKeywords = resolve; }));
  io.fetch.mockImplementation(async () => apiSuccess([row('vector')]));
  const pending = getRecommendedCourses({ ...profile, stream: 'Synthetic field' });
  expect(io.generateEmbedding).not.toHaveBeenCalled(); expect(io.fetch).not.toHaveBeenCalled();
  resolveKeywords('SQL');
  const result = await pending;
  expect(io.generateEmbedding).toHaveBeenCalledWith(await buildProfileText(profile).then(text => `Learner Field of Study: Synthetic field\n\nDomain Focus: SQL\n\n${text}`));
  expect(result[0]).toMatchObject({ course_id: 'vector', relevance_score: 100, skill_gaps_addressed: ['SQL'], match_reasons: ['Addresses priority skill: SQL'] });
  expect(io.fetch).toHaveBeenCalledWith('/api/courses/embeddings', undefined);
  expect(result[0]).not.toHaveProperty('_similarity');
});
it('catches rejected profile construction in both entry points before provider or transport', async () => {
  expect(await getRecommendedCourses({})).toEqual([]);
  expect(await getRecommendedCoursesByType({})).toEqual({ technical: [], soft: [] });
  expect(io.generateEmbedding).not.toHaveBeenCalled(); expect(io.fetch).not.toHaveBeenCalled();
});
it('preserves configured semantic threshold and result limit', async () => {
  io.fetch.mockImplementation(async () => apiSuccess([row('opposite', [-1, 0]), row('middle', [0, 1]), ...Array.from({ length: MAX_RECOMMENDATIONS + 2 }, (_, i) => row(`best-${i}`))]));
  const result = await getRecommendedCourses(profile);
  expect(result).toHaveLength(MAX_RECOMMENDATIONS);
  expect(result.every(course => course.course_id.startsWith('best-') && course.relevance_score === 100)).toBe(true);
  expect(-1 < MIN_SIMILARITY_THRESHOLD).toBe(true);
});
it('awaits the profile and independently ranks both skill types with their existing per-type limit', async () => {
  io.fetch.mockImplementation(async (url: string) => apiSuccess(url.includes('technical') ? [row('technical-opposite', [-1, 0]), row('technical-best')] : [row('soft-opposite', [-1, 0]), row('soft-best')]));
  const result = await getRecommendedCoursesByType(profile, 1);
  expect(io.generateEmbedding.mock.calls[0][0]).toBe('Priority Skills to Develop: SQL');
  expect(result.technical.map(course => course.course_id)).toEqual(['technical-best']);
  expect(result.soft.map(course => course.course_id)).toEqual(['soft-best']);
  expect(result.technical[0]).toMatchObject({ skill_type: 'technical', relevance_score: 100 });
  expect(result.soft[0]).toMatchObject({ skill_type: 'soft', relevance_score: 100 });
  expect(io.fetch.mock.calls.map(call => call[0]).sort()).toEqual(['/api/courses/by-skill-type?skillType=soft', '/api/courses/by-skill-type?skillType=technical']);
});
it('retains the existing keyword path on embedding failure and field-weighted priority', async () => {
  io.generateEmbedding.mockRejectedValue(new Error('Synthetic provider failure'));
  io.fetch.mockImplementation(async () => apiSuccess([{ ...row('general'), title: 'Communication', description: '', skills: ['Communication'] }, { ...row('field'), title: 'Data SQL', description: '', skills: [] }]));
  const result = await getRecommendedCourses({ stream: 'Synthetic field', skillGap: { priorityA: [{ skill: 'Communication' }] } });
  expect(result.map(course => course.course_id)).toEqual(['field', 'general']);
  expect(result[0].match_reasons).toEqual(['Matched by field-specific keywords']);
  expect(result[0].relevance_score).toBe(80);
  expect(result[1].match_reasons).toEqual(['Matched by keywords']);
  expect(result[0]).not.toHaveProperty('_matchCount'); expect(result[0]).not.toHaveProperty('_fieldMatchCount');
  expect(io.fetch.mock.calls[0][0]).toBe(`/api/courses/basic?limit=${MAX_RECOMMENDATIONS}`);
});
it('retains existing by-category output after provider failure using actual Pages envelopes', async () => {
  io.generateEmbedding.mockRejectedValue(new Error('Synthetic provider failure'));
  io.fetch.mockImplementation(async (url: string) => apiSuccess([row(url.includes('technical') ? 'technical' : 'soft')]));
  const result = await getRecommendedCoursesByType(profile, 2);
  expect(result.technical[0]).toMatchObject({ course_id: 'technical', relevance_score: DEFAULT_FALLBACK_SCORE, skills: [], match_reasons: ['Recommended course'], skill_gaps_addressed: [] });
  expect(result.soft[0].course_id).toBe('soft');
  expect(io.fetch.mock.calls.map(call => call[0]).sort()).toEqual(['/api/courses/by-category?skillType=soft&limit=2', '/api/courses/by-category?skillType=technical&limit=2']);
});
it('validates the exact Pages envelope, retains legitimate empty lists and database/extra fields', async () => {
  io.fetch.mockImplementation(async () => apiSuccess([row('valid')]));
  expect(await fetchCoursesWithEmbeddings()).toEqual([row('valid')]);
  io.fetch.mockImplementation(async () => apiSuccess([]));
  expect(await fetchCoursesWithEmbeddings()).toEqual([]);
  expect(readCoursePayload(await apiSuccess([]).json(), recommendationCoursesSchema)).toEqual([]);
});
it.each([
  {}, { data: [] }, [], null,
  { success: true, data: [], error: null },
  { course_id: 'wrong-list' },
])('rejects invalid response structure through the existing repository failure return: %j', async payload => {
  io.fetch.mockResolvedValue(new Response(JSON.stringify(payload), { status: 200 }));
  expect(await fetchCoursesWithEmbeddings()).toEqual([]);
  expect(() => readCoursePayload(payload, recommendationCoursesSchema)).toThrow();
});
it.each([
  [{ ...row('invalid'), embedding: ['bad'] }], [{ ...row('invalid'), skills: 'SQL' }], [{ ...row('invalid'), title: null }],
  [{ ...row('invalid'), target_outcomes: {} }],
])('rejects malformed row data instead of claiming valid recommendation inputs: %j', async payload => {
  io.fetch.mockImplementation(async () => apiSuccess(payload));
  expect(await fetchCoursesWithEmbeddings()).toEqual([]);
  expect(() => readCoursePayload({ success: true, data: payload, error: null, meta: { requestId: 'synthetic', timestamp: 'synthetic' } }, recommendationCoursesSchema)).toThrow();
});
it('encodes repository queries and preserves direct-match metadata', async () => {
  io.fetch.mockImplementation(async () => apiSuccess([{ ...row('direct'), match_type: 'direct', match_strength: 0.8, matched_skill: 'SQL', proficiency_level: 'Database value' }]));
  expect((await fetchCoursesBySkillName('SQL / Data & tools'))[0]).toMatchObject({ match_strength: 0.8, proficiency_level: 'Database value' });
  expect(io.fetch.mock.calls[0][0]).toBe('/api/courses/by-skill-name?skillName=SQL%20%2F%20Data%20%26%20tools');
  await fetchCoursesBySkillType('Synthetic & type'); await fetchBasicCourses(3);
  expect(io.fetch.mock.calls.slice(1).map(call => call[0])).toEqual(['/api/courses/by-skill-type?skillType=Synthetic%20%26%20type', '/api/courses/basic?limit=3']);
});
it('retains absent-input, no-keyword, repository-failure and malformed-category results', async () => {
  expect(await getRecommendedCourses(null)).toEqual([]);
  expect(await getRecommendedCoursesByType(undefined)).toEqual({ technical: [], soft: [] });
  expect(await fallbackKeywordMatching({})).toEqual([]);
  expect(io.fetch).not.toHaveBeenCalled();
  io.fetch.mockRejectedValue(new Error('Synthetic transport failure'));
  expect(await fetchBasicCourses()).toEqual([]);
  expect(await getRecommendedCourses(profile)).toEqual([]);
  io.generateEmbedding.mockRejectedValue(new Error('Synthetic provider failure'));
  io.fetch.mockImplementation(async () => apiSuccess({ malformed: true }));
  expect(await getRecommendedCoursesByType(profile)).toEqual({ technical: [], soft: [] });
});

it('accepts nullable selected columns and rejects missing direct-match strength', async () => {
  const nullable = { ...row('nullable', null), code: null, description: null, duration: null, category: null, target_outcomes: null, status: null };
  io.fetch.mockImplementation(async () => apiSuccess([nullable]));
  expect(await fetchBasicCourses()).toEqual([nullable]);
  expect(await fetchCoursesBySkillName('SQL')).toEqual([]);
});
it('uses the actual API client HTTP failure path without accepting a response body as course data', async () => {
  io.fetch.mockImplementation(async () => new Response(JSON.stringify({ error: { message: 'Synthetic access denied', code: 'FORBIDDEN' } }), { status: 403 }));
  expect(await fetchCoursesWithEmbeddings()).toEqual([]);
  expect(await fetchCoursesBySkillType('technical')).toEqual([]);
  expect(await fetchCoursesBySkillName('SQL')).toEqual([]);
  expect(await fetchBasicCourses()).toEqual([]);
});
