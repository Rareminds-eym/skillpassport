// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  resolveUserOrganization: vi.fn(),
}));

vi.mock('../lib/auth', () => ({
  withAuth: (handler: any) => handler,
  getContextUser: (ctx: any) => ({ ...ctx.data.user, id: ctx.data.user.sub }),
}));

vi.mock('../lib/supabase', () => ({
  getServiceClient: () => ({ from: mocks.from }),
}));

vi.mock('../lib/resolve-organization', () => ({
  resolveUserOrganization: mocks.resolveUserOrganization,
}));

import { onRequestPost } from '../api/school-admin/actions';

const ADMIN_ID = '10000000-0000-4000-8000-000000000001';
const ORG_ID = '20000000-0000-4000-8000-000000000001';
const LEARNER_ID = '30000000-0000-4000-8000-000000000001';
const RESULT_ID = '40000000-0000-4000-8000-000000000001';

function ctx(user: Record<string, any>) {
  return {
    request: new Request('https://fixture.invalid/api/school-admin/actions', {
      method: 'POST',
      body: JSON.stringify({ action: 'fetchAssessmentResults' }),
    }),
    env: {},
    data: { user },
  } as any;
}

describe('school-admin fetchAssessmentResults', () => {
  let orgRow: any;
  let memberRow: any;
  let educatorRow: any;
  let learnersRows: any[];
  let resultRows: any[];

  beforeEach(() => {
    vi.clearAllMocks();
    orgRow = null;
    memberRow = null;
    educatorRow = null;
    learnersRows = [
      {
        id: LEARNER_ID,
        user_id: '50000000-0000-4000-8000-000000000001',
        name: 'Hybrid Learner',
        email: 'learner@hybrid.test',
        enrollmentNumber: 'ENR001',
        grade: '8',
        program_id: null,
        programs: null,
      },
    ];
    resultRows = [
      {
        id: RESULT_ID,
        learner_id: LEARNER_ID,
        stream_id: 'middle_school',
        riasec_code: 'RIA',
        riasec_scores: {},
        aptitude_overall: 82,
        aptitude_scores: {},
        employability_readiness: 'Developing',
        knowledge_score: 75,
        status: 'completed',
        created_at: '2026-12-02T10:00:00.000Z',
        career_fit: null,
        skill_gap: null,
        gemini_results: null,
        overall_summary: null,
        platform_courses: null,
        roadmap: null,
        profile_snapshot: null,
        personal_assessment_streams: { name: 'Middle School' },
      },
    ];
    mocks.resolveUserOrganization.mockResolvedValue(null);
    mocks.from.mockImplementation((table: string) => {
      if (table === 'organizations') {
        const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: orgRow, error: null }) };
        return q;
      }
      if (table === 'organization_members') {
        const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: memberRow, error: null }) };
        return q;
      }
      if (table === 'school_educators') {
        const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: educatorRow, error: null }) };
        return q;
      }
      if (table === 'learners') {
        const q: any = { select: () => q, eq: async () => ({ data: learnersRows, error: null }) };
        return q;
      }
      if (table === 'personal_assessment_results') {
        const q: any = {
          select: () => q,
          in: () => q,
          order: async () => ({ data: resultRows, error: null }),
        };
        return q;
      }
      throw new Error(`Unexpected table access: ${table}`);
    });
  });

  it('returns assessment results for a hybrid school admin whose organization email is NULL via JWT org_id and admin_id', async () => {
    orgRow = { id: ORG_ID, name: 'Hybrid High School', admin_id: ADMIN_ID, email: null };

    const res = await onRequestPost(ctx({ sub: ADMIN_ID, email: 'admin@hybrid.test', org_id: ORG_ID }));
    expect(res.status).toBe(200);
    const body = await res.json() as any;
    expect(body.success).toBe(true);
    expect(body.data.schoolName).toBe('Hybrid High School');
    expect(body.data.results).toHaveLength(1);
    expect(body.data.results[0]).toMatchObject({
      id: RESULT_ID,
      learner_name: 'Hybrid Learner',
      school_id: ORG_ID,
      school_name: 'Hybrid High School',
    });
    expect(mocks.resolveUserOrganization).not.toHaveBeenCalled();
  });

  it('falls back to resolveUserOrganization when JWT org_id is absent (e.g. hybrid org resolved by admin_id or educator)', async () => {
    mocks.resolveUserOrganization.mockResolvedValue({ organizationId: ORG_ID, source: 'admin' });
    orgRow = { id: ORG_ID, name: 'Hybrid Fallback School' };

    const res = await onRequestPost(ctx({ sub: ADMIN_ID, email: 'admin@hybrid.test' }));
    expect(res.status).toBe(200);
    const body = await res.json() as any;
    expect(body.success).toBe(true);
    expect(body.data.schoolName).toBe('Hybrid Fallback School');
    expect(body.data.results).toHaveLength(1);
    expect(mocks.resolveUserOrganization).toHaveBeenCalledWith(expect.anything(), {
      userId: ADMIN_ID,
      email: 'admin@hybrid.test',
      orgType: 'school',
    });
  });

  it('does not return results for a JWT org_id when user is not admin, member, or educator of that school', async () => {
    orgRow = { id: ORG_ID, name: 'Other School', admin_id: '99999999-0000-4000-8000-000000000099', email: 'other@school.test' };

    const res = await onRequestPost(ctx({ sub: ADMIN_ID, email: 'admin@hybrid.test', org_id: ORG_ID }));
    expect(res.status).toBe(200);
    const body = await res.json() as any;
    expect(body.success).toBe(true);
    expect(body.data).toEqual({ schoolName: '', results: [] });
  });
});
