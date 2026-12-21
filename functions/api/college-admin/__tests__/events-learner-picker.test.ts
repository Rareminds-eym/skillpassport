import { beforeEach, describe, expect, it, vi } from 'vitest';

type Filter = [string, string, unknown];
type Call = { table: string; columns?: string; filters: Filter[]; range?: [number, number]; count?: string };
type Result = { data: unknown; error: unknown; count?: number | null };

const COLLEGE = '11111111-1111-4111-8111-111111111111';
const EVENT = '22222222-2222-4222-8222-222222222222';
const DEPT = '33333333-3333-4333-8333-333333333333';
const PROG = '44444444-4444-4444-8444-444444444444';
const L1 = '55555555-5555-4555-8555-555555555551';
const L2 = '55555555-5555-4555-8555-555555555552';

const m = vi.hoisted(() => ({
  user: { id: 'admin-1', roles: ['college_admin'] as string[], org_id: undefined as string | undefined },
  scope: null as string | null,
  scopeError: false,
  calls: [] as Call[],
  handlers: {} as Record<string, (call: Call) => Result>,
  rpc: vi.fn(),
}));

vi.mock('../../../lib/auth', () => ({ withAuth: (h: unknown) => h, getContextUser: () => m.user }));
vi.mock('../../../lib/admin-gate', async original => ({
  ...(await original<object>()),
  resolveAdminOrganizationId: vi.fn(async () => {
    if (m.scopeError) throw new Error('ambiguous');
    return m.scope;
  }),
}));
vi.mock('../../../lib/supabase', () => ({
  getServiceClient: () => ({
    rpc: m.rpc,
    from: (table: string) => {
      const call: Call = { table, filters: [] };
      m.calls.push(call);
      const result = () => (m.handlers[table] ?? (() => ({ data: [], error: null })))(call);
      const chain: Record<string, unknown> = {};
      const add = (op: string) => (col: string, val?: unknown) => { call.filters.push([op, col, val]); return chain; };
      Object.assign(chain, {
        select: (columns: string, opts?: { count?: string }) => { call.columns = columns; call.count = opts?.count; return chain; },
        eq: add('eq'), not: (col: string, op: string, val: unknown) => { call.filters.push(['not', col, `${op}.${val}`]); return chain; },
        in: add('in'),
        delete: () => { call.filters.push(['delete', '', undefined]); return chain; },
        filter: (col: string, op: string, val: unknown) => { call.filters.push(['filter', col, `${op}.${val}`]); return chain; },
        or: (expr: string) => { call.filters.push(['or', expr, undefined]); return chain; },
        order: () => chain,
        range: (from: number, to: number) => { call.range = [from, to]; return chain; },
        maybeSingle: async () => result(),
        then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(result()).then(resolve, reject),
      });
      return chain;
    },
  }),
}));

import { onRequestPost } from '../events';
import { resolveAdminOrganizationId } from '../../../lib/admin-gate';
import { resolveAdminFeaturePolicy } from '../../../lib/admin-gate';

async function post(body: Record<string, unknown>) {
  const response = await onRequestPost({
    request: new Request('https://test/api/college-admin/events', { method: 'POST', body: JSON.stringify(body) }),
    env: {},
  } as never) as Response;
  return { status: response.status, body: await response.json() as { data?: unknown; error?: { code: string; message: string } } };
}

const ok = (data: unknown, count?: number): Result => ({ data, error: null, count });
const callsTo = (table: string) => m.calls.filter((c) => c.table === table);
const has = (call: Call, op: string, col: string, val?: unknown) =>
  call.filters.some(([o, c, v]) => o === op && c === col && (val === undefined || JSON.stringify(v) === JSON.stringify(val)));

beforeEach(() => {
  vi.clearAllMocks();
  m.user = { id: 'admin-1', roles: ['college_admin'], org_id: undefined };
  m.scope = COLLEGE;
  m.scopeError = false;
  m.calls = [];
  m.handlers = {
    college_events: (c) => ok(has(c, 'eq', 'college_id', COLLEGE) && has(c, 'eq', 'id', EVENT) ? { id: EVENT } : null),
    departments: (c) => (c.columns === 'id'
      ? ok(has(c, 'eq', 'id', DEPT) && has(c, 'eq', 'college_id', COLLEGE) ? { id: DEPT } : null)
      : ok([{ id: DEPT, name: 'Computer Science' }])),
    programs: (c) => (has(c, 'eq', 'id') ? ok(has(c, 'eq', 'id', PROG) ? { id: PROG, department_id: DEPT } : null)
      : c.columns === 'id' ? ok([{ id: PROG }]) : ok([{ id: PROG, name: 'B.Tech CSE', department_id: DEPT }])),
    learners: () => ok([
      { id: L1, name: 'Aditya', email: 'a@x.test', program: { name: 'B.Tech CSE', department: { name: 'Computer Science' } } },
      { id: L2, name: 'Bhavna', email: 'b@x.test', program: null },
    ], 2),
    college_event_registrations: () => ok([{ learner_id: L2 }]),
  };
});

describe('college admin scope (all 5 actions)', () => {
  const actions = ['get-event-learner-filters', 'get-event-learner-facets', 'list-event-candidates', 'list-event-candidate-ids', 'bulk-register-for-event'];

  it.each(actions)('%s returns 403 FORBIDDEN for a non college admin', async (action) => {
    m.user = { id: 'learner-1', roles: ['learner'], org_id: undefined };
    const res = await post({ action, event_id: EVENT, learner_ids: [L1] });
    expect(res.status).toBe(403);
    expect(res.body.error?.code).toBe('FORBIDDEN');
    expect(resolveAdminOrganizationId).not.toHaveBeenCalled();
  });

  it.each(actions)('%s returns 403 FORBIDDEN when the college cannot be resolved', async (action) => {
    m.scopeError = true;
    const res = await post({ action, event_id: EVENT, learner_ids: [L1] });
    expect(res.status).toBe(403);
    expect(res.body.error?.code).toBe('FORBIDDEN');
  });

  it('resolves the college from the login, never from the body', async () => {
    m.user.org_id = COLLEGE;
    await post({ action: 'get-event-learner-filters', college_id: 'someone-else' });
    expect(resolveAdminOrganizationId).toHaveBeenCalledWith(expect.anything(), 'admin-1', 'college', COLLEGE);
  });

  it.each(actions)('%s is mapped to the events feature', (action) => {
    expect(resolveAdminFeaturePolicy('/api/college-admin/events', action, {}, 'college')).toEqual([['events']]);
  });
});

describe('get-event-learner-filters', () => {
  it('returns active departments and programs of the admin college', async () => {
    const res = await post({ action: 'get-event-learner-filters' });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      departments: [{ id: DEPT, name: 'Computer Science' }],
      programs: [{ id: PROG, name: 'B.Tech CSE', department_id: DEPT }],
    });
    const dept = callsTo('departments')[0];
    expect(has(dept, 'eq', 'college_id', COLLEGE) && has(dept, 'eq', 'status', 'active')).toBe(true);
    expect(has(callsTo('programs')[0], 'in', 'department_id', [DEPT])).toBe(true);
  });

  it('returns empty lists when the college has no departments', async () => {
    m.handlers.departments = () => ok([]);
    const res = await post({ action: 'get-event-learner-filters' });
    expect(res.body.data).toEqual({ departments: [], programs: [] });
    expect(callsTo('programs')).toHaveLength(0);
  });

  it('returns a server error (not 200) when the database fails', async () => {
    m.handlers.departments = () => ({ data: null, error: { code: 'XX000', message: 'boom' } });
    const res = await post({ action: 'get-event-learner-filters' });
    expect(res.status).toBeGreaterThanOrEqual(500);
  });
});

describe('list-event-candidates', () => {
  it('lists approved, non-deleted learners of the college without any filter and marks registered ones', async () => {
    const res = await post({ action: 'list-event-candidates', event_id: EVENT });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      learners: [
        { id: L1, name: 'Aditya', email: 'a@x.test', program_name: 'B.Tech CSE', department_name: 'Computer Science', semester: null, section: null, is_registered: false },
        { id: L2, name: 'Bhavna', email: 'b@x.test', program_name: null, department_name: null, semester: null, section: null, is_registered: true },
      ],
      total: 2, page: 1, page_size: 20,
    });
    const q = callsTo('learners')[0];
    expect(has(q, 'eq', 'college_id', COLLEGE)).toBe(true);
    expect(has(q, 'not', 'is_deleted', 'is.true')).toBe(true);
    expect(has(q, 'eq', 'approval_status', 'approved')).toBe(true);
    expect(q.filters.some(([op]) => op === 'in')).toBe(false); // learners without a program are included
    expect(q.range).toEqual([0, 19]);
    expect(q.count).toBe('exact');
  });

  it('filters by the programs of the chosen department and pages', async () => {
    await post({ action: 'list-event-candidates', event_id: EVENT, department_id: DEPT, page: 3, page_size: 10 });
    const q = callsTo('learners')[0];
    expect(has(q, 'in', 'program_id', [PROG])).toBe(true);
    expect(q.range).toEqual([20, 29]);
  });

  it('filters by program and applies the sanitised search', async () => {
    await post({ action: 'list-event-candidates', event_id: EVENT, program_id: PROG, search: ' riya),or(id ' });
    const q = callsTo('learners')[0];
    expect(has(q, 'in', 'program_id', [PROG])).toBe(true);
    expect(has(q, 'or', 'name.ilike.%riyaorid%,email.ilike.%riyaorid%')).toBe(true);
  });

  it('applies the specialization, semester and section filters and returns semester/section', async () => {
    m.handlers.learners = () => ok([{ id: L1, name: 'Aditya', email: 'a@x.test', semester: 3, section: 'A', program: null }], 1);
    const res = await post({ action: 'list-event-candidates', event_id: EVENT, specialization: ' hr ', semester: '3', section: 'A' });
    expect(res.status).toBe(200);
    const q = callsTo('learners')[0];
    expect(has(q, 'eq', 'semester', 3)).toBe(true);
    expect(has(q, 'eq', 'section', 'A')).toBe(true);
    expect(has(q, 'filter', 'specialization', 'imatch.(^|,)[[:space:]]*hr[[:space:]]*(,|$)')).toBe(true);
    expect(res.body.data).toMatchObject({ learners: [{ id: L1, semester: 3, section: 'A' }] });
  });

  it('adds no learner filters when they are empty', async () => {
    await post({ action: 'list-event-candidates', event_id: EVENT, specialization: '', semester: null, section: '' });
    const q = callsTo('learners')[0];
    expect(q.filters.some(([op, col]) => op === 'filter' || col === 'semester' || col === 'section')).toBe(false);
  });

  it('returns no learners when the department has no active programs', async () => {
    m.handlers.programs = () => ok([]);
    const res = await post({ action: 'list-event-candidates', event_id: EVENT, department_id: DEPT });
    expect(res.body.data).toEqual({ learners: [], total: 0, page: 1, page_size: 20 });
    expect(callsTo('learners')).toHaveLength(0);
  });

  it('returns 404 EVENT_NOT_FOUND for an event of another college', async () => {
    m.handlers.college_events = () => ok(null);
    const res = await post({ action: 'list-event-candidates', event_id: EVENT });
    expect(res.status).toBe(404);
    expect(res.body.error?.code).toBe('EVENT_NOT_FOUND');
  });

  it('returns 404 FILTER_NOT_FOUND for a department of another college', async () => {
    m.handlers.departments = () => ok(null);
    const res = await post({ action: 'list-event-candidates', event_id: EVENT, department_id: DEPT });
    expect(res.status).toBe(404);
    expect(res.body.error?.code).toBe('FILTER_NOT_FOUND');
  });

  it('returns 404 FILTER_NOT_FOUND when the program is not in the chosen department', async () => {
    m.handlers.programs = () => ok({ id: PROG, department_id: '66666666-6666-4666-8666-666666666666' });
    const res = await post({ action: 'list-event-candidates', event_id: EVENT, department_id: DEPT, program_id: PROG });
    expect(res.status).toBe(404);
    expect(res.body.error?.code).toBe('FILTER_NOT_FOUND');
  });

  it.each([
    { event_id: 'not-a-uuid' },
    { event_id: EVENT, page: 0 },
    { event_id: EVENT, page_size: 500 },
    { event_id: EVENT, department_id: 'x' },
    { event_id: EVENT, search: 42 },
    { event_id: EVENT, semester: 0 },
    { event_id: EVENT, semester: 13 },
    { event_id: EVENT, semester: 'abc' },
    { event_id: EVENT, semester: 2.5 },
    { event_id: EVENT, section: 'a;b' },
    { event_id: EVENT, specialization: 'hr,(x)' },
  ])('returns 400 VALIDATION_ERROR for %o', async (body) => {
    const res = await post({ action: 'list-event-candidates', ...body });
    expect(res.status).toBe(400);
    expect(res.body.error?.code).toBe('VALIDATION_ERROR');
  });

  it('returns a server error (not 200) when the learner query fails', async () => {
    m.handlers.learners = () => ({ data: null, error: { code: 'XX000', message: 'boom' } });
    const res = await post({ action: 'list-event-candidates', event_id: EVENT });
    expect(res.status).toBeGreaterThanOrEqual(500);
  });
});

describe('list-event-candidate-ids', () => {
  it('returns matching ids without the already registered ones', async () => {
    m.handlers.learners = () => ok([{ id: L1 }, { id: L2 }]);
    const res = await post({ action: 'list-event-candidate-ids', event_id: EVENT, department_id: DEPT });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ learner_ids: [L1], total: 1 });
  });

  it('reads ids in chunks of 1000 and returns 400 SELECTION_TOO_LARGE above 2000', async () => {
    m.handlers.college_event_registrations = () => ok([]);
    m.handlers.learners = (c) => ok(Array.from({ length: 1000 }, (_, i) => ({ id: `id-${c.range?.[0]}-${i}` })));
    const res = await post({ action: 'list-event-candidate-ids', event_id: EVENT });
    expect(res.status).toBe(400);
    expect(res.body.error?.code).toBe('SELECTION_TOO_LARGE');
    expect(callsTo('learners').map((c) => c.range)).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
  });

  it('applies the same learner filters as the list', async () => {
    m.handlers.learners = () => ok([{ id: L1 }]);
    await post({ action: 'list-event-candidate-ids', event_id: EVENT, specialization: 'C++', semester: 5, section: 'B' });
    const q = callsTo('learners')[0];
    expect(has(q, 'eq', 'semester', 5) && has(q, 'eq', 'section', 'B')).toBe(true);
    expect(has(q, 'filter', 'specialization', 'imatch.(^|,)[[:space:]]*C[+][+][[:space:]]*(,|$)')).toBe(true);
  });

  it('returns 400 VALIDATION_ERROR for an invalid learner filter', async () => {
    const res = await post({ action: 'list-event-candidate-ids', event_id: EVENT, section: 'A)' });
    expect(res.status).toBe(400);
    expect(res.body.error?.code).toBe('VALIDATION_ERROR');
  });

  it('returns 404 EVENT_NOT_FOUND and 404 FILTER_NOT_FOUND like the list action', async () => {
    m.handlers.programs = () => ok(null);
    const filter = await post({ action: 'list-event-candidate-ids', event_id: EVENT, program_id: PROG });
    expect(filter.body.error?.code).toBe('FILTER_NOT_FOUND');
    m.handlers.college_events = () => ok(null);
    const event = await post({ action: 'list-event-candidate-ids', event_id: EVENT });
    expect(event.status).toBe(404);
    expect(event.body.error?.code).toBe('EVENT_NOT_FOUND');
  });
});

describe('get-event-learner-facets', () => {
  beforeEach(() => {
    m.handlers.learners = () => ok([
      { specialization: 'hr, Marketing', semester: 3, section: 'A' },
      { specialization: 'marketing', semester: 3, section: 'B' },
      { specialization: null, semester: 5, section: 'C' },
      { specialization: ' , ', semester: null, section: '  ' },
    ]);
  });

  it('returns distinct options of the college learners (comma split, case-insensitive)', async () => {
    const res = await post({ action: 'get-event-learner-facets' });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ specializations: ['hr', 'Marketing'], semesters: [3, 5], sections: ['A', 'B', 'C'] });
    const q = callsTo('learners')[0];
    expect(has(q, 'eq', 'college_id', COLLEGE) && has(q, 'eq', 'approval_status', 'approved')).toBe(true);
    expect(has(q, 'not', 'is_deleted', 'is.true')).toBe(true);
    expect(q.columns).toBe('specialization, semester, section');
  });

  it('narrows sections by semester and learners by department', async () => {
    const res = await post({ action: 'get-event-learner-facets', department_id: DEPT, semester: 3 });
    expect(res.body.data).toMatchObject({ sections: ['A', 'B'], semesters: [3, 5] });
    expect(has(callsTo('learners')[0], 'in', 'program_id', [PROG])).toBe(true);
  });

  it('reads learners in chunks of 1000', async () => {
    m.handlers.learners = (c) => ok(c.range?.[0] === 0
      ? Array.from({ length: 1000 }, () => ({ specialization: 'hr', semester: 1, section: 'A' }))
      : [{ specialization: 'ai', semester: 2, section: 'B' }]);
    const res = await post({ action: 'get-event-learner-facets' });
    expect(callsTo('learners').map((c) => c.range)).toEqual([[0, 999], [1000, 1999]]);
    expect(res.body.data).toEqual({ specializations: ['ai', 'hr'], semesters: [1, 2], sections: ['A', 'B'] });
  });

  it('returns empty options when the department has no active programs', async () => {
    m.handlers.programs = () => ok([]);
    const res = await post({ action: 'get-event-learner-facets', department_id: DEPT });
    expect(res.body.data).toEqual({ specializations: [], semesters: [], sections: [] });
    expect(callsTo('learners')).toHaveLength(0);
  });

  it('returns 404 FILTER_NOT_FOUND for a department of another college', async () => {
    m.handlers.departments = () => ok(null);
    const res = await post({ action: 'get-event-learner-facets', department_id: DEPT });
    expect(res.status).toBe(404);
    expect(res.body.error?.code).toBe('FILTER_NOT_FOUND');
  });

  it.each([{ semester: 0 }, { semester: 'x' }, { department_id: 'x' }, { program_id: 'x' }])(
    'returns 400 VALIDATION_ERROR for %o', async (body) => {
      const res = await post({ action: 'get-event-learner-facets', ...body });
      expect(res.status).toBe(400);
      expect(res.body.error?.code).toBe('VALIDATION_ERROR');
    },
  );

  it('returns a server error (not 200) when the database fails', async () => {
    m.handlers.learners = () => ({ data: null, error: { code: 'XX000', message: 'boom' } });
    const res = await post({ action: 'get-event-learner-facets' });
    expect(res.status).toBeGreaterThanOrEqual(500);
  });
});

describe('bulk-register-for-event', () => {
  it('calls the database function with the college from the login and de-duplicated ids', async () => {
    m.rpc.mockResolvedValue({ data: { added: 2, already_registered: 0, remaining_capacity: 8 }, error: null });
    const res = await post({ action: 'bulk-register-for-event', event_id: EVENT, learner_ids: [L1, L2, L1], college_id: 'evil' });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ added: 2, already_registered: 0, remaining_capacity: 8 });
    expect(m.rpc).toHaveBeenCalledWith('register_learners_for_event', { p_event_id: EVENT, p_college_id: COLLEGE, p_learner_ids: [L1, L2] });
  });

  it.each([
    { event_id: EVENT, learner_ids: [] },
    { event_id: EVENT, learner_ids: ['nope'] },
    { event_id: 'nope', learner_ids: [L1] },
    { event_id: EVENT },
  ])('returns 400 VALIDATION_ERROR for %o', async (body) => {
    const res = await post({ action: 'bulk-register-for-event', ...body });
    expect(res.status).toBe(400);
    expect(res.body.error?.code).toBe('VALIDATION_ERROR');
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('returns 400 VALIDATION_ERROR for more than 2000 learners', async () => {
    const ids = Array.from({ length: 2001 }, (_, i) => `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`);
    const res = await post({ action: 'bulk-register-for-event', event_id: EVENT, learner_ids: ids });
    expect(res.status).toBe(400);
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['EVENT_NOT_FOUND', 404, 'EVENT_NOT_FOUND'],
    ['EVENT_NOT_OPEN', 409, 'EVENT_NOT_OPEN'],
    ['LEARNER_OUT_OF_SCOPE', 403, 'LEARNER_OUT_OF_SCOPE'],
    ['INVALID_SELECTION', 400, 'VALIDATION_ERROR'],
  ])('maps %s to %i %s', async (raised, status, code) => {
    m.rpc.mockResolvedValue({ data: null, error: { message: raised, code: 'P0001' } });
    const res = await post({ action: 'bulk-register-for-event', event_id: EVENT, learner_ids: [L1] });
    expect(res.status).toBe(status);
    expect(res.body.error?.code).toBe(code);
  });

  it('maps CAPACITY_EXCEEDED to 409 with the seats left in the message', async () => {
    m.rpc.mockResolvedValue({ data: null, error: { message: 'CAPACITY_EXCEEDED', details: '{"remaining" : 5, "requested" : 8}' } });
    const res = await post({ action: 'bulk-register-for-event', event_id: EVENT, learner_ids: [L1] });
    expect(res.status).toBe(409);
    expect(res.body.error).toEqual({ code: 'CAPACITY_EXCEEDED', message: 'Only 5 seats left for this event. You selected 8 learners.' });
  });

  it('returns a server error (not 200) for an unexpected database failure', async () => {
    m.rpc.mockResolvedValue({ data: null, error: { message: 'connection lost', code: '08006' } });
    const res = await post({ action: 'bulk-register-for-event', event_id: EVENT, learner_ids: [L1] });
    expect(res.status).toBeGreaterThanOrEqual(500);
  });
});

describe('existing actions', () => {
  it('still reach the original switch', async () => {
    m.handlers.college_event_registrations = () => ok([{ id: 'r1' }]);
    const res = await post({ action: 'get-event-registrations', event_id: EVENT });
    expect(res.status).toBe(200);
    expect(resolveAdminOrganizationId).not.toHaveBeenCalled();
  });
});

describe('get-event-registrations pagination', () => {
  it('returns the first page of 20 with the total by default', async () => {
    m.handlers.college_event_registrations = () => ok([{ id: 'r1' }], 45);
    const res = await post({ action: 'get-event-registrations', event_id: EVENT });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ registrations: [{ id: 'r1' }], total: 45, page: 1, page_size: 20 });
    const q = callsTo('college_event_registrations')[0];
    expect(has(q, 'eq', 'event_id', EVENT)).toBe(true);
    expect(q.range).toEqual([0, 19]);
    expect(q.count).toBe('exact');
  });

  it('reads the requested page (and large pages for export)', async () => {
    await post({ action: 'get-event-registrations', event_id: EVENT, page: 3, page_size: 20 });
    expect(callsTo('college_event_registrations')[0].range).toEqual([40, 59]);
    await post({ action: 'get-event-registrations', event_id: EVENT, page: 2, page_size: 1000 });
    expect(callsTo('college_event_registrations')[1].range).toEqual([1000, 1999]);
  });

  it.each([{ page: 0 }, { page: 'x' }, { page_size: 0 }, { page_size: 1001 }])(
    'returns 400 VALIDATION_ERROR for %o', async (body) => {
      const res = await post({ action: 'get-event-registrations', event_id: EVENT, ...body });
      expect(res.status).toBe(400);
      expect(res.body.error?.code).toBe('VALIDATION_ERROR');
    },
  );

  it('returns a server error (not 200) when the database fails', async () => {
    m.handlers.college_event_registrations = () => ({ data: null, error: { code: 'XX000', message: 'boom' } });
    const res = await post({ action: 'get-event-registrations', event_id: EVENT });
    expect(res.status).toBeGreaterThanOrEqual(500);
  });
});

describe('cancel-registration (RQD-551)', () => {
  it('deletes the registration by the id the Registrations tab sends', async () => {
    const res = await post({ action: 'cancel-registration', id: 'r1' });
    expect(res.status).toBe(200);
    const q = callsTo('college_event_registrations')[0];
    expect(has(q, 'delete', '')).toBe(true);
    expect(has(q, 'eq', 'id', 'r1')).toBe(true);
  });

  it('rejects a request without id and deletes nothing', async () => {
    const res = await post({ action: 'cancel-registration', registration_id: 'r1' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'VALIDATION_ERROR', message: 'Missing id' });
    expect(callsTo('college_event_registrations')).toEqual([]);
  });
});
