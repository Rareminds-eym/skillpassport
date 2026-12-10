import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedPagesContext } from '../lib/types';

const m = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../lib/auth', () => ({
  withAuth: (handler: unknown) => handler,
  getContextUser: ({ data }: { data: { user: { sub: string } } }) => ({ ...data.user, id: data.user.sub }),
}));
vi.mock('../lib/supabase', () => ({ getServiceClient: () => ({ from: m.from }) }));
import { onRequestPost } from '../api/course/handlers/actions';

const actor = '10000000-0000-4000-8000-000000000001';
const learner = '20000000-0000-4000-8000-000000000001';
const otherLearner = '20000000-0000-4000-8000-000000000002';
const course = '30000000-0000-4000-8000-000000000001';
const blue = '40000000-0000-4000-8000-000000000001';
const gold = '40000000-0000-4000-8000-000000000002';
const purple = '40000000-0000-4000-8000-000000000003';

type Result = { data: unknown; error: unknown };
type Call = { table: string; method: string; args: unknown[] };
let results: Record<string, Result>;
let calls: Call[];

/** Records every call. A table answers with results[table]; templates answer by the id asked for. */
function query(table: string) {
  let id: unknown;
  const builder: unknown = new Proxy({}, {
    get: (_target, method: string) => {
      if (method === 'then') {
        const result = table === 'certificate_templates' && !results[table]
          ? { data: { id, code: 'x' }, error: null } : results[table] ?? { data: null, error: null };
        return (resolve: (value: Result) => unknown) => Promise.resolve(result).then(resolve);
      }
      return (...args: unknown[]) => {
        calls.push({ table, method, args });
        if (method === 'eq' && args[0] === 'id') id = args[1];
        return builder;
      };
    },
  });
  return builder;
}
const called = (table: string, method: string) => calls.filter(c => c.table === table && c.method === method).map(c => c.args);

async function post(body: Record<string, unknown>) {
  const response = await (onRequestPost as unknown as (c: unknown) => Promise<Response>)({
    request: new Request('https://qa.example/api/course/actions', { method: 'POST', body: JSON.stringify(body) }),
    env: {}, data: { user: { sub: actor, email: 'a_b@example.invalid', roles: ['learner'] } },
  } as unknown as AuthenticatedPagesContext);
  return { status: response.status, body: await response.json() as { data: { id: string }; error: { code: string } } };
}

beforeEach(() => {
  calls = [];
  m.from.mockReset().mockImplementation(query);
  results = {
    learners: { data: { id: learner, learner_type: 'teacher' }, error: null },
    event_registrations: { data: [], error: null },
    certificate_template_assignments: { data: [
      { template_id: blue, course_id: null, learner_group: null },
      { template_id: gold, course_id: null, learner_group: 'teacher' },
      { template_id: purple, course_id: course, learner_group: '100k_educator' },
    ], error: null },
  };
});

describe('get-certificate-template', () => {
  const get = (extra = {}) => post({ action: 'get-certificate-template', courseId: course, ...extra });

  it('picks the design from the logged-in learner, ignoring who the browser says it is', async () => {
    const { status, body } = await get({ learnerId: otherLearner, learnerType: 'school_student' });
    expect(status).toBe(200);
    expect(body.data.id).toBe(gold);
    expect(called('learners', 'eq')).toEqual([['user_id', actor]]);
    expect(called('certificate_template_assignments', 'eq')).toEqual([['certificate_templates.status', 'published']]);
  });

  it('uses the 100k rule only for a paid registration of this login', async () => {
    results.event_registrations = { data: [{ event_id: 'EVT-RM-EDU100-2026-002' }], error: null };
    expect((await get()).body.data.id).toBe(purple);
    expect(called('event_registrations', 'eq')).toEqual([
      ['payment_status', 'completed'], ['user_id', actor], ['payment_status', 'completed'],
    ]);
    expect(called('event_registrations', 'ilike')).toEqual([['email', 'a\\_b@example.invalid']]);
  });

  it.each([undefined, 'abc', `${course},course_id.not.is.null`])('returns 400 for courseId %j', async courseId => {
    const { status, body } = await get({ courseId });
    expect([status, body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
    expect(m.from).not.toHaveBeenCalled();
  });

  it('returns 403 when the login has no learner record', async () => {
    results.learners = { data: null, error: null };
    const { status, body } = await get();
    expect([status, body.error.code]).toEqual([403, 'FORBIDDEN']);
  });

  it('returns 404 when no rule matches', async () => {
    results.certificate_template_assignments = { data: [], error: null };
    const { status, body } = await get();
    expect([status, body.error.code]).toEqual([404, 'TEMPLATE_NOT_FOUND']);
  });

  it.each(['learners', 'event_registrations', 'certificate_template_assignments', 'certificate_templates'])(
    'returns 500 when %s cannot be read', async table => {
      results[table] = { data: null, error: { code: 'XX000', message: 'private detail' } };
      const { status, body } = await get();
      expect([status, body.error.code]).toEqual([500, 'INTERNAL_ERROR']);
      expect(JSON.stringify(body)).not.toContain('private detail');
    });
});

describe('get-certificate-availability', () => {
  const get = (extra = {}) => post({ action: 'get-certificate-availability', ...extra });

  it('reports every course when a default design exists', async () => {
    results.certificate_template_assignments = { data: [{ course_id: null }, { course_id: course }], error: null };
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body.data).toEqual({ everyCourse: true, courseIds: [course] });
  });

  it('lists only mapped courses, once each, when there is no default design', async () => {
    results.certificate_template_assignments = { data: [{ course_id: course }, { course_id: course }], error: null };
    expect((await get()).body.data).toEqual({ everyCourse: false, courseIds: [course] });
  });

  it('reports nothing when no rule matches', async () => {
    results.certificate_template_assignments = { data: [], error: null };
    expect((await get()).body.data).toEqual({ everyCourse: false, courseIds: [] });
  });

  it('asks only for rules of the logged-in learner\'s groups, even if a courseId is sent', async () => {
    results.event_registrations = { data: [{ event_id: 'EVT-RM-LRN100-2026-001' }], error: null };
    expect((await get({ courseId: course, learnerType: 'school_student' })).body.data).toHaveProperty('everyCourse');
    expect(called('certificate_template_assignments', 'or')).toEqual([
      ['learner_group.is.null,learner_group.in.(100k_learner,teacher)'],
    ]);
  });

  it('asks only for everyone-rules when the learner has no group', async () => {
    results.learners = { data: { id: learner, learner_type: null }, error: null };
    await get();
    expect(called('certificate_template_assignments', 'or')).toEqual([['learner_group.is.null']]);
  });

  it('returns 403 when the login has no learner record', async () => {
    results.learners = { data: null, error: null };
    expect((await get()).status).toBe(403);
  });
});

describe('save-certificate', () => {
  const link = `https://qa.example/api/storage/course-certificate?key=${encodeURIComponent(`uploads/${actor}/1-a.png`)}`;
  const certificateData = {
    learner_id: learner, title: 'Course - Course Completion', issuer: 'Teacher', level: 'Course Completion',
    credential_id: 'CERT-1', link, document_url: link, issued_on: '2026-12-10', description: 'x',
    status: 'active', approval_status: 'approved', enabled: true,
  };
  const save = (overrides = {}, data = {}) => post({
    action: 'save-certificate', learnerId: learner, courseId: course, certificateData: { ...certificateData, ...data }, ...overrides,
  });
  const inserted = () => called('certificates', 'insert')[0]?.[0];

  it('saves what today\'s browser sends, with no design id', async () => {
    expect((await save()).status).toBe(200);
    expect(inserted()).toEqual(certificateData);
    expect(called('course_enrollments', 'update')).toEqual([[{ certificate_url: link }]]);
    expect(called('course_enrollments', 'eq')).toEqual([['learner_id', learner], ['course_id', course]]);
  });

  it('saves the design id', async () => {
    expect((await save({}, { template_id: gold })).status).toBe(200);
    expect(inserted()).toMatchObject({ template_id: gold });
  });

  it('accepts the login id as learnerId but stores the learner record id', async () => {
    expect((await save({ learnerId: actor })).status).toBe(200);
    expect(inserted()).toMatchObject({ learner_id: learner });
  });

  it('drops fields the browser may not set', async () => {
    await save({}, { learner_id: otherLearner, approval_status: 'verified', approved_by: actor, verified_data: {}, document_url: 'https://evil.example' });
    expect(inserted()).toEqual(certificateData);
  });

  it('returns 403 for another learner and saves nothing', async () => {
    const { status, body } = await save({ learnerId: otherLearner });
    expect([status, body.error.code]).toEqual([403, 'FORBIDDEN']);
    expect(inserted()).toBeUndefined();
  });

  it.each([
    ['a link to another site', {}, { link: 'https://evil.example/a.png' }],
    ['a bad design id', {}, { template_id: 'abc' }],
    ['no title', {}, { title: '' }],
    ['a bad courseId', { courseId: 'abc' }, {}],
    ['no learnerId', { learnerId: undefined }, {}],
  ])('returns 400 for %s and saves nothing', async (_name, overrides, data) => {
    const { status, body } = await save(overrides, data);
    expect([status, body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
    expect(inserted()).toBeUndefined();
  });

  it('returns 500 and leaves the enrolment alone when the insert fails', async () => {
    results.certificates = { data: null, error: { code: 'XX000', message: 'private detail' } };
    const { status, body } = await save();
    expect([status, body.error.code]).toEqual([500, 'INTERNAL_ERROR']);
    expect(called('course_enrollments', 'update')).toEqual([]);
  });
});
