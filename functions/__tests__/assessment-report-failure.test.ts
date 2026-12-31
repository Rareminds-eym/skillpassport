// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ middleReport: vi.fn(), clusters: vi.fn(), remove: vi.fn(), update: vi.fn(), upsert: vi.fn() }));
vi.mock('../api/assessment/services/core/report-generator', () => ({ generateMiddleSchoolReports: mocks.middleReport }));
vi.mock('../api/assessment/services/core/career-cluster-generator', () => ({ generateCollegeCareerClusters: mocks.clusters }));
vi.mock('../api/assessment/services/generators/synthesis-college', () => ({ generateCollegeSynthesis: async () => null }));
vi.mock('../lib/lte-client', () => ({ createLTEClient: () => null }));

import { addLearnerName, analyzeMiddleSchool } from '../api/assessment/services/analyzers/analysis-middle-school';
import { analyzeCollege } from '../api/assessment/services/analyzers/analysis-college';

const scale = [1, 2, 3, 4, 5].map((value) => ({ value, label: String(value) }));

/** Minimal chainable client: every query resolves to the rows of its table. */
function database(rows: Record<string, unknown>, updateError: { message: string } | null = null) {
  return {
    from: (table: string) => {
      let result: { data: unknown; error: unknown } = { data: rows[table] ?? null, error: null };
      const query: any = new Proxy({}, {
        get: (_target, method: string) => {
          if (method === 'then') return (resolve: (value: unknown) => void) => resolve(result);
          return (...args: unknown[]) => {
            if (method === 'delete') mocks.remove(table);
            if (method === 'upsert') { mocks.upsert(table, args[0]); result = { data: { id: 'result' }, error: null }; }
            if (method === 'update') { mocks.update(table, args[0]); result = { data: null, error: updateError }; }
            return query;
          };
        },
      });
      return query;
    },
  } as any;
}

const middle = {
  personal_assessment_attempts: { id: 'attempt', grade_level: 'middle', stream_id: null, all_responses: { q1: 4 }, adaptive_aptitude_session_id: null },
  personal_assessment_questions: [{ id: 'q1', section_id: 's1', question_type: 'rating', metadata: { strength_type: 'Curiosity', capability_area: 'Self / EQ' } }],
  personal_assessment_sections: [{ id: 's1', name: 'middle_strengths_character', response_scale: scale }],
  learners: { name: 'Asha' },
};
const college = {
  personal_assessment_attempts: { id: 'attempt', grade_level: 'college', stream_id: 'college', all_responses: { q1: 4 }, adaptive_aptitude_session_id: null, learner_context: {} },
  personal_assessment_questions: [{ id: 'q1', section_id: 's1', question_type: 'likert', category_mapping: { type: 'R' }, metadata: {} }],
  personal_assessment_sections: [{ id: 's1', name: 'riasec', response_scale: scale }],
};
const context = { env: {} } as any;

beforeEach(() => vi.clearAllMocks());

describe('middle school report', () => {
  it('should keep the scores and report a retryable failure when the AI report is missing', async () => {
    mocks.middleReport.mockResolvedValue(null);
    const response = await analyzeMiddleSchool(context, database(middle), 'attempt', 'learner');
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: 'REPORT_GENERATION_FAILED' });
    expect(mocks.upsert).toHaveBeenCalledWith('personal_assessment_results', expect.objectContaining({ attempt_id: 'attempt' }));
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it('should report a failure when the report cannot be stored', async () => {
    mocks.middleReport.mockResolvedValue({ assessmentReport: 'x', thinking_styles: [] });
    expect((await analyzeMiddleSchool(context, database(middle, { message: 'offline' }), 'attempt', 'learner')).status).toBe(503);
  });

  it('should succeed when the report is stored', async () => {
    mocks.middleReport.mockResolvedValue({ assessmentReport: 'Done', thinking_styles: [] });
    expect((await analyzeMiddleSchool(context, database(middle), 'attempt', 'learner')).status).toBe(200);
  });
});

describe('learner name in the middle school report', () => {
  it('should add the name to the saved report without sending it to the AI', async () => {
    mocks.middleReport.mockResolvedValue({
      assessmentReport: 'Learner is curious.', thinking_styles: [],
      character_strengths_descriptions: [{ tag: 'Determined Learner' }],
      stage_guidance: { missions: { sections: { teacher: { desc: "Support Learner's growth" } } } },
    });
    await analyzeMiddleSchool(context, database(middle), 'attempt', 'learner');
    expect(JSON.stringify(mocks.middleReport.mock.calls)).not.toContain('Asha');
    expect(JSON.stringify(mocks.update.mock.calls)).toContain('Asha is curious.');
    expect(JSON.stringify(mocks.update.mock.calls)).toContain("Support Asha's growth");
    expect(JSON.stringify(mocks.update.mock.calls)).toContain('Determined Learner');
  });
  it('should replace only the placeholder word and insert names literally', () => {
    expect(addLearnerName("The Learner's map. Learner helps the learner and learners.", 'Asha')).toBe("Asha's map. Asha helps the learner and learners.");
    expect(addLearnerName({ Learner: ['Learner', 2, null] }, '$& Co')).toEqual({ Learner: ['$& Co', 2, null] });
    expect(addLearnerName('Learner', '  ')).toBe('Learner');
  });
});

describe('college report', () => {
  it('should keep the result when career matching fails, so a retry can be graded', async () => {
    mocks.clusters.mockRejectedValue(new Error('AI unavailable'));
    const response = await analyzeCollege(context, database(college), 'attempt', 'learner', 'user');
    expect(await response.json()).toMatchObject({ code: 'CLUSTER_GENERATION_FAILED' });
    expect(mocks.clusters).toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });
});
