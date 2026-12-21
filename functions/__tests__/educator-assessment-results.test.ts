// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  tablesAccessed: [] as string[],
}));

vi.mock('../lib/auth', () => ({
  getContextUser: (ctx: any) => ({ ...ctx.data.user, id: ctx.data.user.sub }),
}));

vi.mock('../lib/supabase', () => ({
  getServiceClient: () => ({ from: mocks.from }),
}));

import { handleFetchEducatorAssessmentResults } from '../api/educator/handlers/assessment';

const USER_ID = '10000000-0000-4000-8000-000000000001';
const EDUCATOR_ID = '20000000-0000-4000-8000-000000000001';
const SCHOOL_ID = '30000000-0000-4000-8000-000000000001';
const CLASS_ID = '40000000-0000-4000-8000-000000000001';
const LEARNER_ID = '50000000-0000-4000-8000-000000000001';
const LEARNER_USER_ID = '60000000-0000-4000-8000-000000000001';
const RESULT_ID = '70000000-0000-4000-8000-000000000001';

function ctx() {
  return {
    request: new Request('https://fixture.invalid/api/educator/actions', { method: 'POST' }),
    env: {},
    data: { user: { sub: USER_ID, email: 'educator@school.test' } },
  } as any;
}

describe('handleFetchEducatorAssessmentResults', () => {
  let educatorRow: any;
  let assignmentsRows: any[];
  let learnerRows: any[];
  let resultRows: any[];
  let capturedResultInIds: any[];

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.tablesAccessed = [];
    educatorRow = { id: EDUCATOR_ID, school_id: SCHOOL_ID, role: 'educator' };
    assignmentsRows = [{ class_id: CLASS_ID }];
    learnerRows = [
      {
        id: LEARNER_ID,
        user_id: LEARNER_USER_ID,
        name: 'Class Learner',
        email: 'learner@school.test',
        enrollmentNumber: 'ENR-101',
        grade: '8',
        program_id: null,
        programs: { id: 'prog-1', name: 'Middle School' },
      },
    ];
    resultRows = [
      {
        id: RESULT_ID,
        learner_id: LEARNER_ID,
        stream_id: 'middle_school',
        riasec_code: 'RIA',
        aptitude_overall: 85,
        employability_readiness: 'Developing',
        knowledge_score: 80,
        status: 'completed',
        created_at: '2026-12-03T04:00:00.000Z',
        career_fit: null,
        skill_gap: null,
        gemini_results: null,
        overall_summary: null,
        platform_courses: null,
        roadmap: null,
        riasec_scores: {},
        aptitude_scores: {},
        profile_snapshot: null,
        personal_assessment_streams: { name: 'Middle School' },
      },
    ];
    capturedResultInIds = [];

    mocks.from.mockImplementation((table: string) => {
      mocks.tablesAccessed.push(table);
      if (table === 'school_educators' || table === 'college_lecturers') {
        const q: any = {
          select: () => q,
          eq: () => q,
          ilike: () => q,
          limit: () => q,
          maybeSingle: async () => ({ data: table === 'school_educators' ? educatorRow : null, error: null }),
        };
        return q;
      }
      if (table === 'organizations') {
        const q: any = {
          select: () => q,
          eq: () => q,
          maybeSingle: async () => ({ data: { name: 'Demo School' }, error: null }),
        };
        return q;
      }
      if (table === 'school_educator_class_assignments') {
        const q: any = {
          select: () => q,
          eq: async () => ({ data: assignmentsRows, error: null }),
        };
        return q;
      }
      if (table === 'learners') {
        let chained = false;
        const q: any = {
          select: () => q,
          eq: () => q,
          or: () => q,
          not: () => q,
          in: async () => ({ data: learnerRows, error: null }),
          then: (resolve: any) => {
            if (!chained) {
              chained = true;
              return Promise.resolve({ data: learnerRows, error: null }).then(resolve);
            }
            return Promise.resolve({ data: [], error: null }).then(resolve);
          },
        };
        return q;
      }
      if (table === 'personal_assessment_results') {
        const q: any = {
          select: () => q,
          in: (_col: string, ids: any[]) => {
            capturedResultInIds = ids;
            return q;
          },
          order: async () => ({ data: resultRows, error: null }),
        };
        return q;
      }
      throw new Error(`Unexpected table: ${table}`);
    });
  });

  it('queries personal_assessment_results using learners.id for assigned-class learners', async () => {
    const res = await handleFetchEducatorAssessmentResults(ctx(), Date.now());
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.success).toBe(true);
    expect(body.data.schoolName).toBe('Demo School');
    expect(body.data.results).toHaveLength(1);
    expect(capturedResultInIds).toEqual([LEARNER_ID]);
    expect(mocks.tablesAccessed).toContain('personal_assessment_results');
    expect(mocks.tablesAccessed).not.toContain('assessment_results');
    expect(body.data.results[0]).toMatchObject({
      id: RESULT_ID,
      learner_id: LEARNER_ID,
      learner_name: 'Class Learner',
      program_name: 'Middle School',
      stream_name: 'Middle School',
      school_name: 'Demo School',
    });
  });

  it('returns empty results when educator has no assigned classes', async () => {
    assignmentsRows = [];
    const res = await handleFetchEducatorAssessmentResults(ctx(), Date.now());
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.success).toBe(true);
    expect(body.data).toEqual({ results: [], schoolName: 'Demo School' });
    expect(mocks.tablesAccessed).not.toContain('personal_assessment_results');
  });

  it('returns empty results when user has no school_educators record', async () => {
    educatorRow = null;
    const res = await handleFetchEducatorAssessmentResults(ctx(), Date.now());
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.success).toBe(true);
    expect(body.data).toEqual({ results: [], schoolName: '' });
    expect(mocks.tablesAccessed).not.toContain('learners');
  });
});
