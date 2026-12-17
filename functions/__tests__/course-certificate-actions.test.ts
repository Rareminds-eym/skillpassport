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
let results: Record<string, Result | Result[]>;
let calls: Call[];

/**
 * Records every call. A query answers with results['table:firstMethod'] (e.g. 'course_enrollments:update'),
 * else results[table]; a list answers one entry per query, in order. Templates answer by the id asked for.
 */
function query(table: string) {
  let id: unknown;
  let first: string | undefined;
  const builder: unknown = new Proxy({}, {
    get: (_target, method: string) => {
      if (method === 'then') {
        const key = first && `${table}:${first}` in results ? `${table}:${first}` : table;
        const answer = results[key];
        const result = table === 'certificate_templates' && !answer
          ? { data: { id, code: 'x' }, error: null }
          : (Array.isArray(answer) ? answer.shift() : answer) ?? { data: null, error: null };
        return (resolve: (value: Result) => unknown) => Promise.resolve(result).then(resolve);
      }
      return (...args: unknown[]) => {
        first ??= method;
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
    // The database query already keeps only the learner's group; these rows stand in for that answer.
    certificate_template_assignments: { data: [
      { template_id: gold, course_id: null, learner_group: 'teacher' },
    ], error: null },
    course_enrollments: { data: { status: 'completed', progress: 100, certificate_url: null }, error: null },
    // This request wins the claim on the course (one row updated).
    'course_enrollments:update': { data: [{ certificate_url: 'claimed' }], error: null },
  };
});

describe('get-certificate-template', () => {
  const get = (extra = {}) => post({ action: 'get-certificate-template', courseId: course, ...extra });

  it('picks the design from the logged-in learner, ignoring who the browser says it is', async () => {
    const { status, body } = await get({ learnerId: otherLearner, learnerType: 'school_student' });
    expect(status).toBe(200);
    expect(body.data.id).toBe(gold);
    expect(called('learners', 'eq')).toEqual([['user_id', actor]]);
    expect(called('certificate_template_assignments', 'eq')).toEqual([
      ['certificate_templates.status', 'published'], ['learner_group', 'teacher'],
    ]);
  });

  it("uses this course's rule over the default for the learner's type", async () => {
    results.learners = { data: { id: learner, learner_type: 'college_student' }, error: null };
    results.certificate_template_assignments = { data: [
      { template_id: blue, course_id: null, learner_group: 'college_learner' },
      { template_id: purple, course_id: course, learner_group: 'college_learner' },
    ], error: null };
    expect((await get()).body.data.id).toBe(purple);
  });

  it('gives no design to a learner without a type, without reading any rules', async () => {
    results.learners = { data: { id: learner, learner_type: null }, error: null };
    const { status, body } = await get();
    expect([status, body.error.code]).toEqual([404, 'TEMPLATE_NOT_FOUND']);
    expect(called('certificate_template_assignments', 'select')).toEqual([]);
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

  it.each(['learners', 'certificate_template_assignments', 'certificate_templates'])(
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

  it('asks only for rules of the logged-in learner\'s group, even if a courseId is sent', async () => {
    expect((await get({ courseId: course, learnerType: 'school_student' })).body.data).toHaveProperty('everyCourse');
    expect(called('certificate_template_assignments', 'eq')).toEqual([
      ['certificate_templates.status', 'published'], ['learner_group', 'teacher'],
    ]);
  });

  it('reports nothing, without reading any rules, when the learner has no type', async () => {
    results.learners = { data: { id: learner, learner_type: null }, error: null };
    expect((await get()).body.data).toEqual({ everyCourse: false, courseIds: [] });
    expect(called('certificate_template_assignments', 'select')).toEqual([]);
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
    status: 'active', approval_status: 'approved', enabled: true, template_id: gold,
  };
  const save = (overrides = {}, data = {}) => post({
    action: 'save-certificate', learnerId: learner, courseId: course, certificateData: { ...certificateData, ...data }, ...overrides,
  });
  const inserted = () => called('certificates', 'insert')[0]?.[0];

  it('saves what the browser sends for a finished course, with the design this learner gets', async () => {
    const { status, body } = await save();
    expect(status).toBe(200);
    expect(body.data).toEqual({ success: true, certificate_url: link });
    expect(inserted()).toEqual(certificateData);
    expect(called('course_enrollments', 'update')).toEqual([[{ certificate_url: link }]]);
    expect(called('course_enrollments', 'eq')).toEqual([
      ['learner_id', learner], ['course_id', course], ['learner_id', learner], ['course_id', course],
    ]);
  });

  it.each([
    ['not enrolled', null],
    ['still in progress', { status: 'in_progress', progress: 60, certificate_url: null }],
  ])('returns 403 when the course is %s, and saves nothing', async (_name, enrollment) => {
    results.course_enrollments = { data: enrollment, error: null };
    const { status, body } = await save();
    expect([status, body.error.code]).toEqual([403, 'COURSE_NOT_COMPLETED']);
    expect(inserted()).toBeUndefined();
  });

  it('accepts a course finished by progress even before its status is updated', async () => {
    results.course_enrollments = { data: { status: 'in_progress', progress: 100, certificate_url: null }, error: null };
    expect((await save()).status).toBe(200);
  });

  it('returns the certificate already saved for this course instead of making a second one', async () => {
    const saved = 'https://qa.example/api/storage/course-certificate?key=uploads%2Fold.png';
    results.course_enrollments = { data: { status: 'completed', progress: 100, certificate_url: saved }, error: null };
    const { status, body } = await save();
    expect(status).toBe(200);
    expect(body.data).toEqual({ success: true, certificate_url: saved });
    expect(inserted()).toBeUndefined();
    expect(called('course_enrollments', 'update')).toEqual([]);
  });

  it.each([
    ['a design this learner does not get', purple],
    ['a design when none is set any more', gold],
  ])('returns 409 for %s, and saves nothing', async (name, templateId) => {
    if (name.includes('none')) results.certificate_template_assignments = { data: [], error: null };
    const { status, body } = await save({}, { template_id: templateId });
    expect([status, body.error.code]).toEqual([409, 'TEMPLATE_CHANGED']);
    expect(inserted()).toBeUndefined();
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
    ['no design id', {}, { template_id: undefined }],
    ['no title', {}, { title: '' }],
    ['a title that is too long', {}, { title: 'x'.repeat(1001) }],
    ['a credential id that is too long', {}, { credential_id: 'x'.repeat(201) }],
    ['a bad courseId', { courseId: 'abc' }, {}],
    ['no learnerId', { learnerId: undefined }, {}],
  ])('returns 400 for %s and saves nothing', async (_name, overrides, data) => {
    const { status, body } = await save(overrides, data);
    expect([status, body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
    expect(inserted()).toBeUndefined();
  });

  it('claims the course only while it has no certificate, before saving one', async () => {
    await save();
    expect(called('course_enrollments', 'is')).toEqual([['certificate_url', null]]);
    const order = calls.filter(c => c.method === 'update' || c.method === 'insert').map(c => c.table);
    expect(order).toEqual(['course_enrollments', 'certificates']);
  });

  it('saves nothing and returns the first certificate when another request claimed the course first', async () => {
    const first = 'https://qa.example/api/storage/course-certificate?key=uploads%2Ffirst.png';
    results.course_enrollments = [
      { data: { status: 'completed', progress: 100, certificate_url: null }, error: null },
      { data: { certificate_url: first }, error: null },
    ];
    results['course_enrollments:update'] = { data: [], error: null };
    const { status, body } = await save();
    expect(status).toBe(200);
    expect(body.data).toEqual({ success: true, certificate_url: first });
    expect(inserted()).toBeUndefined();
  });

  describe('when the course already has one of this learner\'s certificate links', () => {
    const earlier = `https://qa.example/api/storage/course-certificate?key=${encodeURIComponent(`uploads/${actor}/0-old.png`)}`;
    beforeEach(() => {
      results.course_enrollments = { data: { status: 'completed', progress: 100, certificate_url: earlier }, error: null };
    });

    it('returns it without saving again when its certificate row exists', async () => {
      results['certificates:select'] = { data: { id: 'c1' }, error: null };
      const { status, body } = await save();
      expect([status, body.data]).toEqual([200, { success: true, certificate_url: earlier }]);
      expect(inserted()).toBeUndefined();
    });

    it('finishes a save that was cut off after the claim, so the learner is not stuck', async () => {
      const { status, body } = await save();
      expect([status, body.data]).toEqual([200, { success: true, certificate_url: earlier }]);
      expect(inserted()).toEqual({ ...certificateData, link: earlier, document_url: earlier });
      expect(called('course_enrollments', 'update')).toEqual([]);
    });

    it('does not finish it with a design this learner does not get', async () => {
      const { status, body } = await save({}, { template_id: purple });
      expect([status, body.error.code]).toEqual([409, 'TEMPLATE_CHANGED']);
      expect(inserted()).toBeUndefined();
    });
  });

  it('makes sure the winning certificate is saved when another request claimed the course first', async () => {
    const first = `https://qa.example/api/storage/course-certificate?key=${encodeURIComponent(`uploads/${actor}/2-first.png`)}`;
    results.course_enrollments = [
      { data: { status: 'completed', progress: 100, certificate_url: null }, error: null },
      { data: { certificate_url: first }, error: null },
    ];
    results['course_enrollments:update'] = { data: [], error: null };
    results['certificates:insert'] = { data: null, error: { code: '23505', message: 'duplicate key' } };
    const { status, body } = await save();
    expect([status, body.data]).toEqual([200, { success: true, certificate_url: first }]);
    expect(inserted()).toMatchObject({ link: first });
  });

  it('treats saving the same certificate twice as success', async () => {
    results['certificates:insert'] = { data: null, error: { code: '23505', message: 'duplicate key' } };
    const { status, body } = await save();
    expect([status, body.data]).toEqual([200, { success: true, certificate_url: link }]);
    expect(called('course_enrollments', 'update')).toEqual([[{ certificate_url: link }]]);
  });

  it('returns 500 and saves nothing when the claim fails', async () => {
    results['course_enrollments:update'] = { data: null, error: { code: 'XX000', message: 'private detail' } };
    const { status, body } = await save();
    expect([status, body.error.code]).toEqual([500, 'INTERNAL_ERROR']);
    expect(inserted()).toBeUndefined();
  });

  it('returns 500 and frees the course again when the insert fails, so a retry works', async () => {
    results.certificates = { data: null, error: { code: 'XX000', message: 'private detail' } };
    const { status, body } = await save();
    expect([status, body.error.code]).toEqual([500, 'INTERNAL_ERROR']);
    expect(called('course_enrollments', 'update')).toEqual([[{ certificate_url: link }], [{ certificate_url: null }]]);
    expect(called('course_enrollments', 'eq').slice(-3)).toEqual([
      ['learner_id', learner], ['course_id', course], ['certificate_url', link],
    ]);
  });
});

describe('course progress actions (save-certificate trusts what they write)', () => {
  const lesson = '50000000-0000-4000-8000-000000000001';
  const cases = [
    ['complete-course', 'course_enrollments', 'update', {}],
    ['update-course-progress', 'course_enrollments', 'update', { completedLessons: 3, totalLessons: 3, progressPercentage: 100 }],
    ['mark-lesson-complete', 'learner_course_progress', 'upsert', { lessonId: lesson }],
  ] as const;

  it.each(cases)('%s refuses another learner and writes nothing', async (action, table, method, extra) => {
    const { status, body } = await post({ action, userId: otherLearner, courseId: course, ...extra });
    expect([status, body.error.code]).toEqual([403, 'FORBIDDEN']);
    expect(called(table, method)).toEqual([]);
  });

  it.each(cases)('%s still works for the logged-in learner, on their learner record', async (action, table, method, extra) => {
    for (const userId of [actor, learner]) {
      calls = [];
      expect((await post({ action, userId, courseId: course, ...extra })).status).toBe(200);
      expect(called(table, method)).toHaveLength(1);
      const learnerFilter = method === 'upsert'
        ? (called(table, method)[0][0] as { learner_id: string }).learner_id
        : called(table, 'eq').find(([column]) => column === 'learner_id')?.[1];
      expect(learnerFilter).toBe(learner);
    }
  });
});
