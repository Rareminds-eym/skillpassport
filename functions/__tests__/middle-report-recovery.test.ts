// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ report: vi.fn(), from: vi.fn(), upsert: vi.fn(), updates: vi.fn(), stored: null as any, saveError: false }));
vi.mock('../api/assessment/services/core/report-generator', () => ({ generateMiddleSchoolReports: f.report }));
vi.mock('../lib/supabase', () => ({ getServiceClient: () => ({ from: f.from }) }));
import { analyzeMiddleSchool } from '../api/assessment/services/analyzers/analysis-middle-school';
import { resultHandler } from '../api/assessment/handlers/result';
import { MIDDLE_SCHOOL_STAGE_CONTRACT } from '../api/assessment/prompts/reports/middle-school-contract';
const attempt = { id: 'attempt', learner_id: 'learner', grade_level: 'middle', all_responses: { q: 4 } };
const context = () => ({ request: new Request('https://fixture.invalid/api/assessment/result?attemptId=attempt'), env: {}, data: { user: { sub: 'owner' } } }) as any;
function completeReport() {
  return { assessmentReport: 'Measured report', thinking_styles: [], stage_guidance: Object.fromEntries(Object.keys(MIDDLE_SCHOOL_STAGE_CONTRACT).map(k => [k, { sections: {} }])) };
}
beforeEach(() => {
  vi.clearAllMocks(); f.saveError = false; f.stored = { growth_map: { capability_wheel: [{}] }, gemini_results: null }; f.report.mockResolvedValue(null);
  f.from.mockImplementation((table: string) => {
    const data = table === 'personal_assessment_attempts' ? attempt : table === 'learners' ? { id: 'learner' } : table === 'personal_assessment_results' ? f.stored : null;
    const q: any = { select: () => q, eq: () => q, in: () => q, single: async () => ({ data }), maybeSingle: async () => ({ data }),
      upsert: (row: any) => { f.upsert(row); return Promise.resolve({ error: null }); },
      update: (row: any) => { f.updates(row); return { eq: async () => ({ error: f.saveError ? { message: 'private driver detail' } : null }) }; },
      then: (resolve: any) => resolve({ data: table === 'personal_assessment_questions'
        ? [{ id: 'q', section_id: 's', question_type: 'rating', metadata: { strength_type: 'Curiosity', capability_area: 'Self / EQ' } }]
        : [{ id: 's', name: 'middle_strengths_character', response_scale: [{value:1,label:'Starting'},{value:5,label:'Confident'}] }], error: null }),
    }; return q;
  });
});
describe('middle-school report completion boundary', () => {
  it('keeps answers/scores and returns retryable failure when inference fails', async () => {
    const response = await analyzeMiddleSchool(context(), { from: f.from }, 'attempt', 'learner');
    expect(response.status).toBe(503); expect(await response.json()).toMatchObject({ success: false, code: 'ASSESSMENT_REPORT_INCOMPLETE' });
    expect(f.upsert).toHaveBeenCalledWith(expect.objectContaining({ attempt_id: 'attempt', strength_scores: expect.any(Array) }));
    expect(f.updates).not.toHaveBeenCalled();
  });
  it('does not acknowledge success when generated report persistence fails', async () => {
    f.report.mockResolvedValue(completeReport()); f.saveError = true;
    const response = await analyzeMiddleSchool(context(), { from: f.from }, 'attempt', 'learner');
    expect(response.status).toBe(503); expect(await response.text()).not.toContain('private driver detail');
  });
  it('acknowledges a saved report without changing measured scores', async () => {
    f.report.mockResolvedValue(completeReport());
    const response = await analyzeMiddleSchool(context(), { from: f.from }, 'attempt', 'learner');
    expect(response.status).toBe(200); expect(await response.json()).toMatchObject({ success: true, reportsGenerated: true });
    expect(f.updates).toHaveBeenCalledWith(expect.objectContaining({ gemini_results: expect.objectContaining({ assessmentReport: 'Measured report' }) }));
  });
  it('marks old score-only results for explicit analysis retry without starting inference on GET', async () => {
    const response = await resultHandler(context());
    expect(await response.json()).toMatchObject({ hasResult: false, result: null, analysisRequired: true, attempt: { gradeLevel: 'middle' } });
    expect(f.report).not.toHaveBeenCalled();
  });
  it('serves complete middle-school reports normally', async () => {
    f.stored.gemini_results = completeReport();
    expect(await (await resultHandler(context())).json()).toMatchObject({ hasResult: true, analysisRequired: false });
  });
  it('never exposes a foreign attempt or offers its recovery', async () => {
    attempt.learner_id = 'foreign';
    try { expect((await resultHandler(context())).status).toBe(403); } finally { attempt.learner_id = 'learner'; }
    expect(f.report).not.toHaveBeenCalled();
  });
});
