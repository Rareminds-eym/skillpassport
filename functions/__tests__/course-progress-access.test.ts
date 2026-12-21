import { beforeEach, expect, it, vi } from 'vitest';
import type { AuthenticatedPagesContext } from '../lib/types';

const m = vi.hoisted(() => ({ from: vi.fn(), wrapped: vi.fn() }));
vi.mock('../lib/auth', async () => ({
  ...await vi.importActual<typeof import('../lib/auth')>('../lib/auth'),
  withAuth: (handler: Parameters<typeof import('../lib/auth').withAuth>[0]) => { m.wrapped(); return handler; },
  getServiceClient: () => ({ from: m.from }),
}));
import { onRequest } from '../api/courses/[[path]]';

const actor = '10000000-0000-4000-8000-000000000001';
const learner = '20000000-0000-4000-8000-000000000001';
const foreignActor = '10000000-0000-4000-8000-000000000002';
const foreignLearner = '20000000-0000-4000-8000-000000000002';
const course = '30000000-0000-4000-8000-000000000001';
const lesson = '40000000-0000-4000-8000-000000000001';
const quiz = '50000000-0000-4000-8000-000000000001';
type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let writes: { table: string; payload: Row }[];
let unavailable = false;
let thrown = false;

// Apply the real filters to separate owner/foreign records. Removing the
// ownership predicate or canonicalization therefore changes test results.
function query(table: string) {
  const equalities: [string, unknown][] = [];
  const exclusions: [string, unknown][] = [];
  let payload: Row | undefined;
  let single = false;
  const builder = {
    select: () => builder,
    eq: (key: string, value: unknown) => { equalities.push([key, value]); return builder; },
    not: (key: string, operator: string, value: unknown) => {
      expect(operator).toBe('is'); exclusions.push([key, value]); return builder;
    },
    order: () => builder, limit: () => builder,
    maybeSingle: () => { single = true; return builder; },
    single: () => { single = true; return builder; },
    update: (value: Row) => { payload = value; return builder; },
    upsert: (value: Row) => { payload = value; return builder; },
    insert: (value: Row) => { payload = value; return builder; },
    then(...[resolve, reject]: Parameters<Promise<unknown>['then']>) {
      if (table !== 'learners') {
        const references = equalities.filter(([key]) => key === 'learner_id').map(([, value]) => value);
        if (payload && 'learner_id' in payload) references.push(payload.learner_id);
        expect(references.length).toBeGreaterThan(0);
        references.forEach(reference => expect(reference).toBe(learner));
      }
      if (table === 'learners' && thrown) return Promise.reject(new Error('synthetic private database detail')).then(resolve, reject);
      if (table === 'learners' && unavailable) return Promise.resolve({ data: null, error: { message: 'synthetic private database detail' } }).then(resolve, reject);
      const selected = (tables[table] || []).filter(row => equalities.every(([key, value]) => row[key] === value)
        && exclusions.every(([key, value]) => row[key] !== value));
      if (payload) writes.push({ table, payload });
      return Promise.resolve({ data: single ? selected[0] ?? payload ?? null : selected, error: null }).then(resolve, reject);
    },
  };
  return builder;
}

function context(path: string, method: string, reference: unknown = actor, body: Row = {}): AuthenticatedPagesContext {
  const url = new URL(`https://fixture.invalid/api/courses/${path}`);
  if (method !== 'POST' && reference !== undefined) url.searchParams.set('learnerId', String(reference));
  for (const [key, value] of Object.entries({ courseId: course, lessonId: lesson, quizId: quiz })) url.searchParams.set(key, value);
  return {
    request: new Request(url, { method, ...(method === 'POST' ? { body: JSON.stringify({ learnerId: reference,
      courseId: course, lessonId: lesson, quizId: quiz, positionSeconds: 5, durationSeconds: 10,
      moduleIndex: 0, lessonIndex: 0, status: 'in_progress', additionalSeconds: 2,
      totalQuestions: 2, attemptNumber: 1, questionId: 'question', answer: 'answer', correctAnswers: 2, ...body }) } : {}) }),
    env: {}, params: {}, waitUntil: () => {}, next: async () => new Response(),
    data: { user: { sub: actor, email: 'actor@example.invalid', org_id: 'synthetic-organization', roles: ['learner'], products: [],
      membership_status: 'active', is_email_verified: true } },
  };
}

beforeEach(() => {
  m.from.mockClear(); writes = []; unavailable = false; thrown = false;
  tables = {
    // A missing user_id predicate must select the foreign row and fail tests.
    learners: [{ id: foreignLearner, user_id: foreignActor, is_deleted: false }, { id: learner, user_id: actor, is_deleted: false }],
    learner_course_progress: [learner, foreignLearner].map(id => ({ learner_id: id, course_id: course, lesson_id: lesson,
      time_spent_seconds: 5, status: 'in_progress', video_position_seconds: 5 })),
    course_enrollments: [learner, foreignLearner].map(id => ({ learner_id: id, course_id: course, progress: 50,
      last_module_index: 0, last_lesson_index: 0, last_lesson_id: lesson, last_video_position: 5, total_time_spent_seconds: 5 })),
    learner_quiz_progress: [learner, foreignLearner].map(id => ({ learner_id: id, quiz_id: quiz, attempt_number: 1,
      answers: {}, current_question_index: 0, status: 'in_progress' })),
  };
  m.from.mockImplementation(query);
});

const routes = [
  ['progress/video-position', 'GET'], ['progress/video-position', 'POST'],
  ['progress/video-completed', 'POST'], ['progress/restore-point', 'GET'],
  ['progress/restore-point', 'POST'], ['progress/restore-point', 'DELETE'],
  ['progress/lesson', 'GET'], ['progress/lesson-status', 'POST'], ['progress/time-spent', 'POST'],
  ['progress/quiz/start', 'POST'], ['progress/quiz/answer', 'POST'], ['progress/quiz', 'GET'],
  ['progress/quiz/submit', 'POST'], ['progress/summary', 'GET'], ['progress/all', 'GET'],
  ['progress/course-time', 'POST'], ['course-complete', 'POST'],
] as const;

it.each(routes)('rejects foreign learner and foreign actor references before progress I/O: %s %s', async (path, method) => {
  for (const reference of [foreignLearner, foreignActor]) {
    const response = await onRequest(context(path, method, reference));
    expect(response.status).toBe(403);
    expect(m.from.mock.calls.every(([table]) => table === 'learners')).toBe(true);
    expect(writes).toEqual([]);
  }
});

it.each(routes)('uses the canonical learner for the actor subject and owned learner reference: %s %s', async (path, method) => {
  for (const reference of [actor, learner]) {
    const response = await onRequest(context(path, method, reference));
    expect(response.status).toBe(200);
    const body = await response.json() as { data: unknown };
    const serialized = JSON.stringify(body.data);
    expect(serialized).not.toContain(foreignLearner);
    expect(serialized).not.toContain(actor);
    for (const write of writes) {
      if ('learner_id' in write.payload) expect(write.payload.learner_id).toBe(learner);
    }
    expect(m.from.mock.calls.some(([table]) => table !== 'learners')).toBe(true);
  }
});

it.each(['GET', 'POST', 'DELETE'])('rejects missing, invalid and duplicate query references for %s', async method => {
  for (const reference of [null, '', 'invalid', 123]) {
    expect((await onRequest(context('progress/restore-point', method, reference))).status).toBe(400);
    expect(m.from).not.toHaveBeenCalled();
  }
  const missing = context('progress/restore-point', method, actor, { learnerId: undefined });
  const url = new URL(missing.request.url); url.searchParams.delete('learnerId');
  if (method !== 'POST') missing.request = new Request(url, { method });
  expect((await onRequest(missing)).status).toBe(400);
  if (method !== 'POST') {
    url.searchParams.append('learnerId', actor); url.searchParams.append('learnerId', foreignLearner);
    missing.request = new Request(url, { method });
    expect((await onRequest(missing)).status).toBe(400);
  }
  expect(m.from).not.toHaveBeenCalled();
});

it('rejects malformed bodies and body/query identity disagreement without a query identity override', async () => {
  const malformed = context('progress/restore-point', 'POST');
  malformed.request = new Request(malformed.request.url, { method: 'POST', body: '{' });
  expect((await onRequest(malformed)).status).toBe(400);
  expect(m.from).not.toHaveBeenCalled();
  const mismatch = context('progress/video-completed', 'POST', foreignLearner);
  const url = new URL(mismatch.request.url); url.searchParams.set('learnerId', actor);
  mismatch.request = new Request(url, { method: 'POST', body: await mismatch.request.text() });
  expect((await onRequest(mismatch)).status).toBe(403);
  expect(writes).toEqual([]);
});

it('denies missing, deleted, unavailable and malformed owner records without exposing database details', async () => {
  for (const state of ['missing', 'deleted', 'unavailable', 'thrown', 'malformed']) {
    tables.learners = state === 'deleted' ? [{ id: learner, user_id: actor, is_deleted: true }]
      : state === 'malformed' ? [{ id: 'invalid', user_id: actor, is_deleted: false }] : [];
    unavailable = state === 'unavailable'; thrown = state === 'thrown';
    const response = await onRequest(context('progress/video-completed', 'POST'));
    expect(response.status).toBe(['unavailable', 'thrown', 'malformed'].includes(state) ? 503 : 403);
    expect(JSON.stringify(await response.json())).not.toContain('synthetic private');
    expect(writes).toEqual([]);
    expect(m.from.mock.calls.every(([table]) => table === 'learners')).toBe(true);
  }
  expect(m.wrapped).toHaveBeenCalled();
});
