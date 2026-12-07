import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedPagesContext } from '../lib/types';
const mocks = vi.hoisted(() => ({ client: vi.fn() }));
vi.mock('../lib/supabase', () => ({ getServiceClient: mocks.client }));
vi.mock('../lib/auth', async original => ({ ...await original<typeof import('../lib/auth')>(), withAuth: (handler: unknown) => handler }));
import { onRequestPost as clubs } from '../api/college-admin/clubs';
import { onRequestPost as competitions } from '../api/college-admin/competitions';
import { onRequestPost as school } from '../api/school-admin/actions';

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let writes: { table: string; mode: string; values: Row | Row[] | undefined }[];
let failing: string | undefined;
type QueryMode = 'read' | 'insert' | 'update' | 'delete';
let queryCalls: { table: string; mode: string }[];
let failures: { table: string; mode: QueryMode; occurrence?: number; code?: string }[];
let backgroundCount: number;
let onBackground: (() => void) | undefined;
const realtimeSend = vi.fn<(message: unknown) => Promise<void>>().mockResolvedValue(undefined);
const rpc = vi.fn();
function query(table: string) {
  const predicates: ((row: Row) => boolean)[] = [];
  let single = false;
  let mode = 'read';
  let values: Row | Row[] | undefined;
  let columns = '*';
  let range: [number, number] | undefined;
  const builder = {
    select: (projection = '*') => { columns = projection; return builder; },
    order: () => builder,
    eq: (key: string, value: unknown) => { predicates.push(row => row[key] === value); return builder; },
    in: (key: string, items: unknown[]) => { predicates.push(row => items.includes(row[key])); return builder; },
    range: (from: number, to: number) => { range = [from, to]; return builder; },
    or: (expression: string) => {
      const match = /^admin_id\.eq\.(.+)$/.exec(expression);
      if (!match) throw new Error('Unsupported synthetic predicate');
      predicates.push(row => row.admin_id === match[1]); return builder;
    },
    maybeSingle: () => { single = true; return builder; },
    single: () => { single = true; return builder; },
    update: (input: Row) => { values = input; mode = 'update'; return builder; },
    insert: (input: Row | Row[]) => { values = input; mode = 'insert'; return builder; },
    delete: () => { mode = 'delete'; return builder; },
    then(resolve: (result: unknown) => unknown, reject: (reason: unknown) => unknown) {
      queryCalls.push({ table, mode });
      const occurrence = queryCalls.filter(call => call.table === table && call.mode === mode).length;
      const injected = failures.find(failure => failure.table === table && failure.mode === mode
        && (failure.occurrence === undefined || failure.occurrence === occurrence));
      if (injected) return Promise.resolve({ data: null, error: { code: injected.code ?? 'XX000', message: 'Synthetic query failure' } }).then(resolve, reject);
      if (failing === table) return Promise.resolve({ data: null, error: { code: 'XX000', message: 'Synthetic failure' } }).then(resolve, reject);
      let rows = (tables[table] ?? []).filter(row => predicates.every(predicate => predicate(row)));
      if (mode !== 'read') {
        writes.push({ table, mode, values });
        if (mode === 'update') rows.forEach(row => Object.assign(row, values));
        if (mode === 'insert') {
          if (!values) throw new Error('Missing fixture insert');
          rows = (Array.isArray(values) ? values : [values]).map(row => ({ ...row }));
          tables[table] = [...(tables[table] ?? []), ...rows];
        }
        if (mode === 'delete') {
          tables[table] = (tables[table] ?? []).filter(row => !rows.includes(row));
          if (table === 'competitions') {
            // Mirror the competition foreign keys' ON DELETE CASCADE contract.
            const deletedIds = new Set(rows.map(row => row.comp_id));
            for (const child of ['competition_clubs', 'competition_registrations', 'competition_results']) {
              tables[child] = tables[child].filter(row => !deletedIds.has(row.comp_id));
            }
          }
        }
      }
      const count = rows.length;
      if (range) rows = rows.slice(range[0], range[1] + 1);
      if (columns !== '*' && !columns.includes('!')) rows = rows.map(row => Object.fromEntries(columns.split(',').map(key => [key.trim(), row[key.trim()]])));
      return Promise.resolve({ data: single ? rows[0] ?? null : rows, error: null, count }).then(resolve, reject);
    },
  };
  return builder;
}

async function request(kind: 'club' | 'competition' | 'school', action: unknown, params: Row = {},
  roles = ['school_admin'], org: string | undefined = 'school-a') {
  const background: Promise<unknown>[] = [];
  const context: AuthenticatedPagesContext = {
    request: new Request(`https://synthetic.invalid/api/${kind}`, { method: 'POST', body: JSON.stringify({ action, ...params }) }),
    env: { REALTIME_EVENTS_QUEUE: { send: realtimeSend, sendBatch: async () => {} } }, params: {}, next: async () => new Response(),
    waitUntil: promise => { background.push(promise); backgroundCount++; onBackground?.(); },
    data: { user: { sub: 'actor', email: 'actor@example.test', roles, org_id: org,
      products: [], membership_status: 'active', is_email_verified: true } },
  };
  const response = await (kind === 'club' ? clubs : kind === 'competition' ? competitions : school)(context);
  await Promise.all(background);
  return response;
}

beforeEach(() => {
  writes = []; failing = undefined;
  backgroundCount = 0; onBackground = undefined;
  realtimeSend.mockClear(); rpc.mockReset().mockResolvedValue({ data: 'attendance-a', error: null });
  queryCalls = []; failures = [];
  tables = {
    organizations: [{ id: 'school-a', organization_type: 'school', admin_id: 'actor' }, { id: 'school-b', organization_type: 'school' }],
    organization_members: [{ user_id: 'actor', organization_id: 'school-a', status: 'active', role: 'admin' }],
    school_educators: [{ id: 'educator-a', user_id: 'actor', school_id: 'school-a', account_status: 'active', email: 'actor@example.test' },
      { id: 'educator-b', user_id: 'foreign', school_id: 'school-b', account_status: 'active' }],
    clubs: [{ club_id: 'club-a', school_id: 'school-a', name: 'Own club', is_active: true, capacity: 10, meeting_day: 'Monday', location: 'Room A' },
      { club_id: 'club-b', school_id: 'school-b', name: 'Foreign club', is_active: true }],
    competitions: [{ comp_id: 'comp-a', school_id: 'school-a', name: 'Own competition', competition_date: '2099-01-01', status: 'ongoing' },
      { comp_id: 'comp-b', school_id: 'school-b', name: 'Foreign competition' }],
    competition_registrations: [{ registration_id: 'reg-a', comp_id: 'comp-a', learner_email: 'own@example.test', notes: 'Before', team_members: { members: ['Fixture member'] } },
      { registration_id: 'reg-b', comp_id: 'comp-b', learner_email: 'foreign@example.test' }],
    learners: [{ id: 'learner-a', school_id: 'school-a', email: 'own@example.test', name: 'Own learner', is_deleted: false, private_data: 'Fixture private field' },
      { id: 'learner-b', school_id: 'school-b', email: 'foreign@example.test', is_deleted: false }],
    club_memberships: [{ membership_id: 'member-a', club_id: 'club-a', learner_email: 'own@example.test', status: 'active' }],
    club_attendance: [{ attendance_id: 'attendance-a', club_id: 'club-a', session_date: '2099-01-01' }],
    club_attendance_records: [], competition_results: [], competition_clubs: [],
  };
  mocks.client.mockReset().mockReturnValue({ from: query, rpc });
});

describe('curricular background notifications', () => {
  const cases = [
    { kind: 'club', action: 'enroll-learner', type: 'club_enrollment', params: { club_id: 'club-a', learner_email: 'own@example.test' } },
    { kind: 'club', action: 'remove-learner', type: 'club_removal', params: { club_id: 'club-a', learner_email: 'own@example.test' } },
    { kind: 'competition', action: 'register', type: 'competition_registration', params: { comp_id: 'comp-a', learner_email: 'own@example.test' } },
    { kind: 'competition', action: 'delete-registration', type: 'competition_removal', params: { registration_id: 'reg-a' } },
  ] as const;
  function prepare(action: string) {
    tables.learners[0].user_id = 'learner-user-a';
    if (action === 'enroll-learner') tables.club_memberships[0].status = 'withdrawn';
  }
  it.each(cases)('$type persists the correct recipient and queues the saved notification', async ({ kind, action, type, params }) => {
    prepare(action);
    expect((await request(kind, action, params)).status).toBe(200);
    expect(backgroundCount).toBe(1);
    expect(tables.notifications).toHaveLength(1);
    expect(tables.notifications[0]).toMatchObject({ type, recipient_id: 'learner-user-a', read: false });
    expect(realtimeSend).toHaveBeenCalledExactlyOnceWith({ target: 'broadcast', event: {
      table: 'notifications', type: 'INSERT', payload: tables.notifications[0],
    } });
  });
  it.each(cases)('$type does not resolve a learner who leaves the active school before background lookup', async ({ kind, action, params }) => {
    prepare(action);
    onBackground = () => { tables.learners[0].school_id = 'school-b'; };
    expect((await request(kind, action, params)).status).toBe(200);
    expect(backgroundCount).toBe(1);
    expect(tables.notifications).toBeUndefined();
    expect(realtimeSend).not.toHaveBeenCalled();
  });
  it('also publishes enrollment for a newly inserted membership', async () => {
    prepare('enroll-learner');
    tables.club_memberships = [];
    expect((await request('club', 'enroll-learner', { club_id: 'club-a', learner_email: 'own@example.test' })).status).toBe(200);
    expect(tables.club_memberships).toMatchObject([{ club_id: 'club-a', learner_email: 'own@example.test', status: 'active' }]);
    expect(tables.notifications).toMatchObject([{ type: 'club_enrollment', recipient_id: 'learner-user-a' }]);
    expect(realtimeSend).toHaveBeenCalledTimes(1);
  });
  it.each(cases)('$type creates no notification for a learner without a linked user', async ({ kind, action, params }) => {
    prepare(action);
    tables.learners[0].user_id = null;
    expect((await request(kind, action, params)).status).toBe(200);
    expect(backgroundCount).toBe(1);
    expect(tables.notifications).toBeUndefined();
    expect(realtimeSend).not.toHaveBeenCalled();
  });
  it.each(cases)('$type logs a failed insert and emits no realtime event while retaining the primary mutation', async ({ kind, action, type, params }) => {
    prepare(action);
    failures = [{ table: 'notifications', mode: 'insert' }];
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await request(kind, action, params)).status).toBe(200);
      expect(backgroundCount).toBe(1);
      expect(tables.notifications).toBeUndefined();
      expect(realtimeSend).not.toHaveBeenCalled();
      expect(errors).toHaveBeenCalledWith(expect.stringContaining('Failed to insert ERP notification'));
      expect(errors).toHaveBeenCalledWith(expect.stringContaining(type));
      if (action === 'enroll-learner') expect(tables.club_memberships[0].status).toBe('active');
      if (action === 'remove-learner') expect(tables.club_memberships[0].status).toBe('withdrawn');
      if (action === 'register') expect(tables.competition_registrations).toHaveLength(3);
      if (action === 'delete-registration') expect(tables.competition_registrations.some(row => row.registration_id === 'reg-a')).toBe(false);
    } finally { errors.mockRestore(); }
  });
  it.each(cases)('$type is not published after a failed primary mutation', async ({ kind, action, params }) => {
    prepare(action);
    const before = structuredClone(tables);
    failures = [{ table: kind === 'club' ? 'club_memberships' : 'competition_registrations',
      mode: kind === 'club' ? 'update' : action === 'register' ? 'insert' : 'delete' }];
    expect((await request(kind, action, params)).status).toBeGreaterThanOrEqual(500);
    expect(backgroundCount).toBe(0);
    expect(tables).toEqual(before);
    expect(tables.notifications).toBeUndefined();
    expect(realtimeSend).not.toHaveBeenCalled();
  });
});

describe('curricular ownership boundary', () => {
  it('reads existing attendance only for an owned club and surfaces session lookup errors', async () => {
    tables.club_attendance[0].session_topic = 'Existing session';
    tables.club_attendance_records = [{ attendance_id: 'attendance-a', learner_email: 'own@example.test', status: 'late' }];
    const params = { club_id: 'club-a', session_date: '2099-01-01' };
    const response = await request('club', 'get-club-attendance', params);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { session_topic: 'Existing session', records: [{ learner_email: 'own@example.test', status: 'late' }] } });
    expect((await request('club', 'get-club-attendance', { ...params, club_id: 'club-b' })).status).toBe(403);
    expect((await request('club', 'get-club-attendance', { club_id: 'club-a' })).status).toBe(400);
    failures = [{ table: 'club_attendance', mode: 'read' }];
    expect((await request('club', 'get-club-attendance', params)).status).toBeGreaterThanOrEqual(500);
    expect(writes).toEqual([]);
  });
  it('allows own-school mentor edits and explicit clears while rejecting foreign mentors', async () => {
    expect((await request('club', 'update-club', { club_id: 'club-a', mentor_type: 'educator', mentor_educator_id: 'educator-b' })).status).toBe(403);
    expect((await request('club', 'update-club', { club_id: 'club-a', mentor_type: 'school', mentor_school_id: 'school-b' })).status).toBe(403);
    expect(writes).toEqual([]);
    expect((await request('club', 'update-club', { club_id: 'club-a', mentor_type: 'educator', mentor_educator_id: 'educator-a', mentor_school_id: null })).status).toBe(200);
    expect(tables.clubs[0]).toMatchObject({ mentor_type: 'educator', mentor_educator_id: 'educator-a' });
    expect((await request('club', 'update-club', { club_id: 'club-a', mentor_type: null, mentor_educator_id: null, mentor_school_id: null })).status).toBe(200);
    expect(tables.clubs[0]).toMatchObject({ mentor_type: null, mentor_educator_id: null, mentor_school_id: null });
  });
  it('keeps competition children intact when the parent delete fails', async () => {
    tables.competition_clubs = [{ comp_id: 'comp-a', club_id: 'club-a' }];
    tables.competition_results = [{ comp_id: 'comp-a', registration_id: 'reg-a' }];
    const before = structuredClone(tables);
    failures = [{ table: 'competitions', mode: 'delete' }];
    expect((await request('competition', 'delete', { comp_id: 'comp-a' })).status).toBeGreaterThanOrEqual(500);
    expect(writes).toEqual([]);
    expect(tables).toEqual(before);
  });
  it('does not update a competition when reading its required club links fails', async () => {
    failures = [{ table: 'competition_clubs', mode: 'read' }];
    expect((await request('competition', 'update', { comp_id: 'comp-a', name: 'Changed', participatingClubs: [] })).status).toBeGreaterThanOrEqual(500);
    expect(writes).toEqual([]);
  });
  it('reports a club-link deletion error rather than reporting a successful update', async () => {
    tables.competition_clubs = [{ comp_id: 'comp-a', club_id: 'club-a' }];
    failures = [{ table: 'competition_clubs', mode: 'delete' }];
    expect((await request('competition', 'update', { comp_id: 'comp-a', participatingClubs: [] })).status).toBeGreaterThanOrEqual(500);
    expect(tables.competition_clubs).toHaveLength(1);
  });
  it('does not mutate after a competition date lookup fails', async () => {
    failures = [{ table: 'competitions', mode: 'read', occurrence: 2 }];
    expect((await request('competition', 'update', { comp_id: 'comp-a', date: '2099-02-01' })).status).toBeGreaterThanOrEqual(500);
    expect(writes).toEqual([]);
  });
  it('surfaces a failed atomic attendance save without performing separate table writes', async () => {
    const before = structuredClone(tables);
    rpc.mockResolvedValueOnce({ data: null, error: { code: 'XX000', message: 'Synthetic transaction failure' } });
    expect((await request('club', 'mark-attendance', { club_id: 'club-a', session_date: '2099-01-01', session_topic: 'Fixture',
      attendance_records: [{ learner_email: 'own@example.test', status: 'present' }] })).status).toBeGreaterThanOrEqual(500);
    expect(writes).toEqual([]);
    expect(tables).toEqual(before);
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it('does not retry or substitute table writes when the attendance function is unavailable', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'Function unavailable' } });
    expect((await request('club', 'mark-attendance', { club_id: 'club-a', session_date: '2099-01-01', session_topic: 'Fixture',
      attendance_records: [{ learner_email: 'own@example.test', status: 'present' }] })).status).toBeGreaterThanOrEqual(500);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(writes).toEqual([]);
  });
  it('sends attendance to one transaction with the authenticated school and marker', async () => {
    expect((await request('club', 'mark-attendance', { club_id: 'club-a', session_date: '2099-01-01', session_topic: 'Fixture',
      attendance_records: [{ learner_email: 'own@example.test', status: 'present' }] })).status).toBe(200);
    expect(rpc).toHaveBeenCalledExactlyOnceWith('save_club_attendance', {
      p_school_id: 'school-a', p_club_id: 'club-a', p_session_date: '2099-01-01', p_session_topic: 'Fixture',
      p_actor_type: 'admin', p_actor_id: 'school-a', p_records: [{ learner_email: 'own@example.test', status: 'present' }],
    });
    expect(writes).toEqual([]);
  });
  it('preserves the database denial when attendance references change after authorization', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'Reference changed' } });
    expect((await request('club', 'mark-attendance', { club_id: 'club-a', session_date: '2099-01-01', session_topic: 'Fixture',
      attendance_records: [] })).status).toBe(403);
    expect(writes).toEqual([]);
  });
  it('preserves valid own-school competition relationship updates and deletion', async () => {
    expect((await request('competition', 'update', { comp_id: 'comp-a', name: 'Changed', participatingClubs: ['club-a'] })).status).toBe(200);
    expect(tables.competition_clubs).toMatchObject([{ comp_id: 'comp-a', club_id: 'club-a' }]);
    expect((await request('competition', 'delete', { comp_id: 'comp-a' })).status).toBe(200);
    expect(tables.competitions).toMatchObject([{ comp_id: 'comp-b' }]);
    expect(writes.filter(write => write.mode === 'delete')).toEqual([{ table: 'competitions', mode: 'delete', values: undefined }]);
    expect(tables.competition_clubs).toEqual([]);
    expect(tables.competition_registrations).toMatchObject([{ registration_id: 'reg-b', comp_id: 'comp-b' }]);
  });
  it.each(['club', 'competition'] as const)('%s requires active membership and the role-specific profile', async kind => {
    const action = kind === 'club' ? 'update-club' : 'update';
    const params = kind === 'club' ? { club_id: 'club-a', name: 'Updated' } : { comp_id: 'comp-a', name: 'Updated' };
    tables.organization_members[0].status = 'inactive';
    expect((await request(kind, action, params)).status).toBe(403);
    tables.organization_members[0].status = 'active';
    tables.organization_members[0].role = 'educator';
    expect((await request(kind, action, params)).status).toBe(403);
    tables.school_educators[0].account_status = 'inactive';
    expect((await request(kind, action, params, ['school_educator'])).status).toBe(403);
    tables.school_educators[0].account_status = 'active';
    failing = 'organization_members';
    const unavailable = await request(kind, action, params, ['school_educator']);
    expect(unavailable.status).toBeGreaterThanOrEqual(500);
    expect(await unavailable.json()).toMatchObject({ success: false, error: { code: 'INTERNAL_ERROR' } });
    expect(writes).toEqual([]);
    failing = undefined;
    expect((await request(kind, action, params, ['school_educator'])).status).toBe(200);
  });
  for (const action of ['get-club-members', 'get-club-details', 'update-club', 'delete-club', 'enroll-learner', 'remove-learner', 'mark-attendance']) {
    it(`denies foreign club ${action} before writes`, async () => {
      const response = await request('club', action, { club_id: 'club-b',
        ...(['enroll-learner', 'remove-learner'].includes(action) ? { learner_email: 'own@example.test' } : {}),
        ...(action === 'mark-attendance' ? { session_date: '2099-01-01', session_topic: 'Fixture', attendance_records: [] } : {}),
      });
      expect(response.status).toBe(403); expect(writes).toEqual([]);
    });
  }
  for (const action of ['get-registrations', 'get-results', 'register', 'add-result', 'update', 'delete']) {
    it(`denies foreign competition ${action} before writes`, async () => {
      const response = await request('competition', action, { comp_id: 'comp-b',
        ...(['register', 'add-result'].includes(action) ? { learner_email: 'own@example.test' } : {}),
      });
      expect(response.status).toBe(403); expect(writes).toEqual([]);
    });
  }
  for (const action of ['update-registration', 'delete-registration']) it(`denies foreign ${action}`, async () => {
    expect((await request('competition', action, { registration_id: 'reg-b' })).status).toBe(403);
    expect(writes).toEqual([]);
  });
  it('requires the verified role, active organization and membership', async () => {
    expect((await request('club', 'update-club', { club_id: 'club-a', name: 'Forged' }, ['learner'])).status).toBe(403);
    expect((await request('club', 'get-clubs', {}, ['school_admin'], '')).status).toBe(403);
    tables.organization_members[0].status = 'inactive';
    expect((await request('club', 'get-clubs')).status).toBe(403);
    expect(writes).toEqual([]);
  });
  it('rejects email-only affiliation and mismatched active organizations', async () => {
    tables.organization_members = [];
    tables.school_educators = [];
    delete tables.organizations[0].admin_id;
    tables.user_profiles = [{ user_id: 'actor', email: 'actor@example.test' }];
    tables.organizations[0].email = 'actor@example.test';
    expect((await request('club', 'get-clubs')).status).toBe(403);
    expect((await request('club', 'get-clubs', {}, ['school_admin'], 'school-b')).status).toBe(403);
  });
  it('denies learner and linked-club references outside the school', async () => {
    expect((await request('competition', 'register', { comp_id: 'comp-a', learner_email: 'foreign@example.test' })).status).toBe(403);
    expect((await request('competition', 'create', { name: 'Fixture', level: 'district', date: '2099-01-01', participatingClubs: ['club-b'] })).status).toBe(403);
    expect((await request('club', 'create-club', { name: 'Fixture', description: 'Fixture', category: 'science', capacity: 10, school_id: 'school-b' })).status).toBe(403);
    expect(writes).toEqual([]);
  });
  it('rejects owner and protected-field injection', async () => {
    for (const [kind, action, params] of [
      ['club', 'update-club', { club_id: 'club-a', school_id: 'school-b' }],
      ['competition', 'update-registration', { registration_id: 'reg-a', comp_id: 'comp-b' }],
      ['competition', 'register', { comp_id: 'comp-a', learner_email: 'own@example.test', status: 'confirmed' }],
      ['competition', 'add-result', { comp_id: 'comp-a', learner_email: 'own@example.test', certificate_issued: true }],
    ] as const) expect((await request(kind, action, params)).status).toBe(400);
    expect(writes).toEqual([]);
  });
  it('validates attendance membership and positive integer capacity', async () => {
    tables.club_memberships = [];
    expect((await request('club', 'mark-attendance', { club_id: 'club-a', session_date: '2099-01-01', session_topic: 'Fixture',
      attendance_records: [{ learner_email: 'own@example.test', status: 'present' }] })).status).toBe(403);
    expect((await request('club', 'update-club', { club_id: 'club-a', capacity: 1.5 })).status).toBe(400);
    expect(writes).toEqual([]);
  });
  it('rejects invalid domain values before mutations', async () => {
    expect((await request('club', 'update-club', { club_id: 'club-a', category: 'unknown-fixture' })).status).toBe(400);
    expect((await request('competition', 'update', { comp_id: 'comp-a', status: 'registered' })).status).toBe(400);
    expect((await request('competition', 'update', { comp_id: 'comp-a', status: 'past' })).status).toBe(400);
    expect((await request('club', 'mark-attendance', { club_id: 'club-a', session_date: '2099-01-01', session_topic: 'Fixture',
      attendance_records: [{ learner_email: 'own@example.test', status: 'unknown-fixture' }] })).status).toBe(400);
    expect(writes).toEqual([]);
  });
  it('rejects non-string and inherited action names', async () => {
    for (const kind of ['club', 'competition'] as const) for (const action of [42, {}, '__proto__']) {
      expect((await request(kind, action)).status).toBe(400);
    }
    expect(writes).toEqual([]);
  });
  it('fails closed on membership database errors', async () => {
    failing = 'organization_members';
    expect((await request('club', 'delete-club', { club_id: 'club-a' })).status).toBeGreaterThanOrEqual(500);
    expect(writes).toEqual([]);
  });
  it('persists explicit clears and preserves omitted fields for valid own records', async () => {
    expect((await request('club', 'update-club', { club_id: 'club-a', meeting_day: null, meeting_time: '', location: null })).status).toBe(200);
    expect(tables.clubs[0]).toMatchObject({ school_id: 'school-a', name: 'Own club', meeting_day: null, meeting_time: null, location: null });
    expect((await request('competition', 'update-registration', { registration_id: 'reg-a', team_members: null })).status).toBe(200);
    expect(tables.competition_registrations[0]).toMatchObject({ comp_id: 'comp-a', notes: 'Before', team_members: null });
  });
  it('preserves administrator and educator creation metadata from verified school context', async () => {
    const params = { name: 'Fixture', category: 'science', description: 'Fixture club', capacity: 10 };
    expect((await request('club', 'create-club', params)).status).toBe(200);
    expect(tables.clubs.at(-1)).toMatchObject({ school_id: 'school-a', created_by_type: 'admin', created_by_admin_id: 'school-a' });
    tables.organization_members[0].role = 'educator';
    expect((await request('club', 'create-club', params, ['school_educator'])).status).toBe(200);
    expect(tables.clubs.at(-1)).toMatchObject({ school_id: 'school-a', created_by_type: 'educator', created_by_educator_id: 'educator-a' });
  });
  it('resolves learner reads from authenticated scope and rejects a supplied foreign school', async () => {
    const response = await request('school', 'getCurricularLearners');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: [{ email: 'own@example.test' }] });
    expect((await request('school', 'getCurricularLearners', { schoolId: 'school-b' })).status).toBe(403);
  });
});
