import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ cached: null as unknown, rpc: vi.fn(), legacy: vi.fn(), embedding: vi.fn() }));
vi.mock('../../../../lib/supabase', () => ({ createSupabaseAdminClient: () => ({
  from: () => { const chain: any = { select: () => chain, eq: () => chain, is: () => chain, order: () => chain, limit: () => chain, maybeSingle: async () => ({ data: mocks.cached }) }; return chain; }, rpc: mocks.rpc,
}) }));
vi.mock('../../../embedding/services/embeddingWorkerClient', () => ({ callEmbeddingWorker: mocks.embedding }));
vi.mock('../../../shared/ai-config', async original => ({ ...await original<object>(), callCloudflareWithRetry: mocks.legacy, getCloudflareConfig: () => ({ ai: {} }) }));
import { generateKnowledgeQuestions } from '../../../question-generation/handlers/career-knowledge';
import { generateAptitudeQuestions } from '../../../question-generation/handlers/career-aptitude';
import { generateCollegeCareerClusters, generateMiddleSchoolCareerClusters } from '../../../assessment/services/core/career-cluster-generator';
import { handleGenerateProgramCareerPaths } from '../../../analyze-assessment/handlers/program-career-paths';
const secret = 'college-flow-test-secret-at-least-32-characters';
const execution = { actorId: 'authenticated-user', scope: 'owned-attempt' };
function environment(text: unknown) {
  const intelligentCore = vi.fn(async (_r: any) => Response.json({ data: { executionId: 'execution', text: JSON.stringify(text) } }));
  return { env: { AI_SERVICE_SECRET: secret, AI_SERVICE: { intelligentCore }, AI_EMBEDDING_SERVICE: { embedText: vi.fn(async () => ({ embedding: Array(1536).fill(0.1), dimensions: 1536, model: 'google/gemini-embedding-2-preview', task_type: 'RETRIEVAL_QUERY' })) } } as any, intelligentCore };
}
const words = ['algebra', 'biology', 'chemistry', 'dynamics', 'economics', 'friction', 'geometry', 'hydraulics', 'inference', 'jurisdiction', 'kinematics', 'literature', 'magnetism', 'neuroscience', 'optics', 'probability', 'quantum', 'relativity', 'statistics', 'thermodynamics'];
const questions = words.map((word, i) => ({ question: `Solve ${word} problem ${i}`, options: { A: 'First', B: 'Second', C: 'Third', D: 'Fourth' }, correct_answer: 'A', skill_tag: word }));
beforeEach(() => {
  vi.clearAllMocks(); mocks.cached = null; mocks.rpc.mockResolvedValue({ data: null }); mocks.embedding.mockResolvedValue(Array(1536).fill(0.1));
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
describe('college flow migration', () => {
  it('generates college knowledge through the Worker and preserves canonical question persistence', async () => {
    const { env, intelligentCore } = environment({ questions });
    const result = await generateKnowledgeQuestions(env, 'engineering', 'Engineering', null, 20, 'learner', 'attempt', 'college', true, execution);
    expect(result).toHaveLength(20); expect(result[0].uuid).toBeTruthy();
    expect(intelligentCore).toHaveBeenCalledTimes(1); expect(mocks.legacy).not.toHaveBeenCalled();
    expect(mocks.rpc).toHaveBeenCalledWith('get_or_create_shared_questions', expect.objectContaining({ p_grade_level: 'college', p_question_type: 'knowledge', p_questions: expect.any(Array) }));
  });
  it('reuses the existing canonical set without any model dispatch', async () => {
    mocks.cached = { questions: [{ id: 'canonical' }] };
    const { env, intelligentCore } = environment({ questions });
    expect(await generateKnowledgeQuestions(env, 'engineering', 'Engineering', null, 20, 'learner', 'attempt', 'college', true, execution)).toEqual([{ id: 'canonical' }]);
    expect(intelligentCore).not.toHaveBeenCalled(); expect(mocks.legacy).not.toHaveBeenCalled();
  });
  it('generates and persists the complete two-batch college aptitude set', async () => {
    const { env, intelligentCore } = environment({ questions });
    const batch = () => Array.from({ length: 25 }, () => ({ ...questions[0], question: `Evaluate ${crypto.randomUUID()}` }));
    intelligentCore.mockImplementation(async () => Response.json({ data: { executionId: 'execution', text: JSON.stringify({ questions: batch() }) } }));
    const result = await generateAptitudeQuestions(env, 'engineering', 5, 'learner', 'attempt', 'college', execution);
    expect(result).toHaveLength(50); expect(intelligentCore).toHaveBeenCalledTimes(2);
    expect(mocks.rpc).toHaveBeenCalledWith('get_or_create_shared_questions', expect.objectContaining({ p_question_type: 'aptitude', p_grade_level: 'college' }));
    expect(mocks.legacy).not.toHaveBeenCalled();
  });
  it('stops remediation after an uncertain college completion instead of dispatching further batches', async () => {
    const { env, intelligentCore } = environment({ questions: questions.slice(0, 19) });
    intelligentCore.mockResolvedValueOnce(Response.json({ data: { executionId: 'execution', text: JSON.stringify({ questions: questions.slice(0, 19) }) } })).mockRejectedValue(new Error('Lost acknowledgement'));
    await expect(generateKnowledgeQuestions(env, 'engineering', 'Engineering', null, 20, 'learner', 'attempt', 'college', true, execution)).rejects.toThrow('EXECUTION_PENDING');
    expect(intelligentCore).toHaveBeenCalledTimes(2); expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('routes program career paths through the same registered track action', async () => {
    const { env, intelligentCore } = environment([{ role: 'Engineer', salary: { min: 50000, max: 60000 }, matchScore: 80 }]);
    const request = new Request('https://fixture.invalid/program-career-paths', { method: 'POST', body: JSON.stringify({ programName: 'Engineering', programCategory: 'STEM', learnerProfile: { riasecScores: { R: 80, I: 90, A: 40, S: 40, E: 40, C: 50 } } }) });
    expect((await handleGenerateProgramCareerPaths(request, env, 'authenticated-user')).status).toBe(200);
    expect(intelligentCore.mock.calls[0]![0]).toMatchObject({ actor: { actorId: 'authenticated-user' }, action: 'assessment.college.tracks' });
    expect(mocks.legacy).not.toHaveBeenCalled();
  });
  it('leaves school generation on its existing provider path', async () => {
    mocks.legacy.mockResolvedValue(JSON.stringify({ questions })); const { env, intelligentCore } = environment({ questions });
    await generateKnowledgeQuestions(env, 'science', 'Science', ['Science'], 20, 'learner', 'attempt', 'higher_secondary', false, execution);
    expect(mocks.legacy).toHaveBeenCalled(); expect(intelligentCore).not.toHaveBeenCalled();
  });
  it('stops college aptitude at an uncertain execution without a provider fallback or second batch', async () => {
    const { env, intelligentCore } = environment({ questions }); intelligentCore.mockRejectedValue(new Error('Lost acknowledgement'));
    await expect(generateAptitudeQuestions(env, 'engineering', 5, 'learner', 'attempt', 'college', execution)).rejects.toThrow('EXECUTION_PENDING');
    expect(intelligentCore).toHaveBeenCalledTimes(1); expect(mocks.legacy).not.toHaveBeenCalled(); expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('uses Worker track narratives but computes scores and restricts occupation IDs in the platform', async () => {
    const candidates = Array.from({ length: 6 }, (_, i) => ({ role_family_role_id: `role-${i}`, role_name: `Engineering Role ${i}`, role_code: `R${i}`, riasec_codes: ['I', 'R'], hybrid_score: 0.8, riasec_alignment: 0.8, stream_aligned: true }));
    mocks.rpc.mockResolvedValue({ data: candidates });
    const clusters = Array.from({ length: 3 }, (_, i) => ({ title: `Cluster ${i}`, occupationIds: [`role-${i * 2}`, `role-${i * 2 + 1}`], matchScore: 99999 }));
    const { env, intelligentCore } = environment({ clusters, overallSummary: 'Evidence-based direction' });
    const result = await generateCollegeCareerClusters({ rpc: mocks.rpc }, { riasec_code: 'IRA', riasec_scores: { I: 90, R: 80 }, strength_scores: [], stream: 'Engineering' }, env, {}, execution);
    expect(result?.clusters).toHaveLength(3);
    for (const cluster of result!.clusters as any[]) {
      expect(cluster.matchScore).toBeGreaterThanOrEqual(0); expect(cluster.matchScore).toBeLessThanOrEqual(100);
      expect(cluster.occupationIds.every((id: string) => candidates.some(c => c.role_family_role_id === id))).toBe(true);
    }
    expect(intelligentCore.mock.calls[0]![0].action).toBe('assessment.college.tracks');
    expect(mocks.legacy).not.toHaveBeenCalled(); expect(mocks.embedding).not.toHaveBeenCalled();
    expect(env.AI_EMBEDDING_SERVICE.embedText).toHaveBeenCalledWith(expect.any(String), 'RETRIEVAL_QUERY');
  });
  it('does not fall back to the old Worker when college embedding configuration is missing', async () => {
    const { env, intelligentCore } = environment({}); delete env.AI_EMBEDDING_SERVICE;
    const result = await generateCollegeCareerClusters({ rpc: mocks.rpc }, { riasec_code: 'IRA', riasec_scores: { I: 90 }, strength_scores: [], stream: 'Engineering' }, env, {}, execution);
    expect(result).toBeNull(); expect(mocks.embedding).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled(); expect(intelligentCore).not.toHaveBeenCalled();
  });
  it('keeps school RAG embeddings on the existing Worker', async () => {
    mocks.rpc.mockResolvedValue({ data: [] }); const { env } = environment({});
    await generateMiddleSchoolCareerClusters({ rpc: mocks.rpc }, { riasec_code: 'IRA', riasec_scores: { I: 90 }, strength_scores: [] }, env);
    expect(mocks.embedding).toHaveBeenCalledWith(expect.any(String), env, 'RETRIEVAL_QUERY');
    expect(env.AI_EMBEDDING_SERVICE.embedText).not.toHaveBeenCalled();
  });
});
