// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ orgType: null as string | null, learners: [] as Array<{ id: string; program_id: string }>, reads: [] as string[],
  rows: {} as Record<string, unknown[]> }));
vi.mock('../supabase', () => ({ getServiceClient: () => ({ from: (table: string) => {
  state.reads.push(table);
  const query: any = { select: () => query, eq: () => query, in: () => query, limit: () => query,
    maybeSingle: async () => ({ data: state.orgType ? { organization_type: state.orgType } : null, error: null }),
    then: (resolve: any) => resolve({ data: state.rows[table] ?? state.learners, error: null }) };
  return query;
} }) }));
import { requireInstitutionStaff, requireOwnInstitution } from '../admin-gate';
const ORG = '22222222-2222-4222-8222-222222222222';
const user = (roles: string[]) => ({ sub: 'u1', org_id: ORG, roles, user_metadata: {} });
const post = (path: string, body: Record<string, unknown> = {}) => new Request(`https://app.example.invalid${path}`,
  { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const status = async (path: string, roles: string[], body?: Record<string, unknown>) =>
  (await requireInstitutionStaff({} as never, post(path, body), user(roles)))?.status ?? 'allowed';
beforeEach(() => { state.rows = {}; state.orgType = null; state.learners = [{ id: 'own', program_id: 'p1' }]; state.reads = []; });

describe('institution staff gate', () => {
  it('ignores other APIs without a database read', async () => {
    expect(await status('/api/learners/profile', ['learner'])).toBe('allowed');
    expect(state.reads).toEqual([]);
  });
  it.each(['/api/college-admin/marks', '/api/college-admin', '/api/school-admin/actions', '/api/university-admin/actions',
    '/api/placement/actions', '/api/class-management/actions', '/api/kpi-dashboard/actions', '/api/admin-notifications'])
    ('denies a learner on %s', async path => { expect(await status(path, ['learner'])).toBe(403); });
  it.each([['college_admin'], ['school_admin'], ['university_admin'], ['college_educator'], ['educator']])
    ('allows staff role %s', async role => { expect(await status('/api/college-admin/finance', [role])).toBe('allowed'); });
  it.each([['super_admin'], ['rm_admin'], ['rm_manager']])
    ('denies platform role %s (no platform admin in SkillPassport)', async role => {
      expect(await status('/api/college-admin/finance', [role])).toBe(403);
    });
  it('allows owner/admin only inside an institution organization', async () => {
    state.orgType = 'college';
    expect(await status('/api/college-admin/finance', ['owner'])).toBe('allowed');
    expect(await status('/api/college-admin/finance', ['admin'])).toBe('allowed');
    state.orgType = 'company';
    expect(await status('/api/college-admin/finance', ['owner'])).toBe(403);
  });
  it('keeps learner and recruiter screens working', async () => {
    for (const module of ['clubs', 'competitions', 'digital-portfolio', 'events', 'academic'])
      expect(await status(`/api/college-admin/${module}`, ['learner'])).toBe('allowed');
    state.orgType = 'company';
    expect(await status('/api/college-admin/recruiter-pipeline', ['owner'])).toBe('allowed');
  });
  it('limits learner class reads to the caller own learner and program', async () => {
    expect(await status('/api/college-admin/classes', ['learner'], { action: 'get-learner-class-info', learnerId: 'own' })).toBe('allowed');
    expect(await status('/api/college-admin/classes', ['learner'], { action: 'get-learner-class-info', learnerId: 'other' })).toBe(403);
    expect(await status('/api/college-admin/classes', ['learner'], { action: 'get-classmates', programId: 'p1', currentLearnerId: 'own' })).toBe('allowed');
    expect(await status('/api/college-admin/classes', ['learner'], { action: 'get-classmates', programId: 'p2', currentLearnerId: 'own' })).toBe(403);
    expect(await status('/api/college-admin/classes', ['learner'], { action: 'delete-class', learnerId: 'own' })).toBe(403);
  });
});

describe('own institution check', () => {
  const tenant = async (roles: string[], body: Record<string, unknown>, path = '/api/college-admin/finance') =>
    (await requireOwnInstitution({} as never, post(path, body), user(roles)))?.status ?? 'allowed';
  const OTHER = '33333333-3333-4333-8333-333333333333';
  it('allows the token institution without a database read', async () => {
    expect(await tenant(['college_admin'], { college_id: ORG })).toBe('allowed');
    expect(state.reads).toEqual([]);
  });
  it('denies another institution, including inside a data payload', async () => {
    state.rows = { organizations: [], organization_members: [] };
    expect(await tenant(['college_admin'], { college_id: OTHER })).toBe(403);
    expect(await tenant(['school_admin'], { action: 'x', data: { school_id: OTHER } })).toBe(403);
  });
  it('gives platform roles no tenant exemption', async () => {
    expect(await tenant(['super_admin', 'college_admin'], { college_id: OTHER })).toBe(403);
  });
  it('allows an institution the admin owns or is an active member of', async () => {
    state.rows = { organizations: [{ id: OTHER }], organization_members: [] };
    expect(await tenant(['college_admin'], { collegeId: OTHER })).toBe('allowed');
    state.rows = { organizations: [], organization_members: [{ organization_id: OTHER }] };
    expect(await tenant(['college_admin'], { org_id: OTHER })).toBe('allowed');
  });
  it('allows a university admin its affiliated colleges only', async () => {
    state.rows = { organizations: [], organization_members: [], university_colleges: [{ id: 'uc1', college_id: OTHER }] };
    expect(await tenant(['university_admin'], { college_id: OTHER })).toBe('allowed');
    expect(await tenant(['university_admin'], { college_id: '44444444-4444-4444-8444-444444444444' })).toBe(403);
  });
  it('leaves recruiters and other APIs to their existing checks', async () => {
    expect(await tenant(['owner'], { college_id: OTHER })).toBe('allowed');
    expect(await tenant(['college_admin'], { college_id: OTHER }, '/api/learners/profile')).toBe('allowed');
  });
});

describe('record ownership', () => {
  const OTHER = '33333333-3333-4333-8333-333333333333';
  const write = async (roles: string[], path: string, body: Record<string, unknown>) =>
    (await requireOwnInstitution({} as never, post(path, body), user(roles)))?.status ?? 'allowed';
  const base = { organizations: [], organization_members: [], college_lecturers: [], school_educators: [] };
  it('allows changing a record of the own institution', async () => {
    state.rows = { ...base, transcripts: [{ program_id: 'p1', department_id: null }], programs: [{ department_id: 'd1' }], departments: [{ college_id: ORG, school_id: null }] };
    expect(await write(['college_admin'], '/api/college-admin/transcripts', { action: 'publish', id: 't1' })).toBe('allowed');
  });
  it('denies changing a record of another institution, through parent links', async () => {
    state.rows = { ...base, programs: [{ department_id: 'd1' }], departments: [{ college_id: OTHER, school_id: null }] };
    expect(await write(['college_admin'], '/api/college-admin/actions', { action: 'delete-program', program_id: 'p1' })).toBe(403);
    state.rows = { ...base, mark_entries: [{ assessment_id: 'a1' }], assessments: [{ college_id: OTHER, school_id: null }] };
    expect(await write(['college_admin'], '/api/college-admin/marks', { action: 'moderate-marks', entry_id: 'e1' })).toBe(403);
  });
  it('denies a record whose institution cannot be determined', async () => {
    state.rows = { ...base, programs: [{ department_id: null }] };
    expect(await write(['college_admin'], '/api/college-admin/actions', { action: 'delete-program', program_id: 'p1' })).toBe(403);
  });
  it('lets the handler report a missing record', async () => {
    state.rows = { ...base, programs: [] };
    expect(await write(['college_admin'], '/api/college-admin/actions', { action: 'delete-program', program_id: 'p1' })).toBe('allowed');
  });
  it('scopes educators to the college they teach at', async () => {
    state.rows = { ...base, college_lecturers: [{ collegeId: OTHER }], college_timetables: [{ college_id: OTHER }] };
    expect(await write(['college_educator'], '/api/college-admin/classes', { action: 'publish-timetable', timetableId: 'tt1' })).toBe('allowed');
    state.rows = { ...base, college_timetables: [{ college_id: OTHER }] };
    expect(await write(['college_educator'], '/api/college-admin/classes', { action: 'publish-timetable', timetableId: 'tt1' })).toBe(403);
  });
  it('skips reads and actions without a record rule', async () => {
    expect(await write(['college_admin'], '/api/college-admin/transcripts', { action: 'get-transcripts', id: 't1' })).toBe('allowed');
    expect(state.reads).toEqual([]);
  });
});
