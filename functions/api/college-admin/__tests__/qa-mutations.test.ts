// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedPagesContext } from '../../../lib/types';
const state = vi.hoisted(() => ({ tables: {} as Record<string, Record<string, unknown>[]>,
  error: false, reads: 0, inserts: [] as Record<string, unknown>[] }));
vi.mock('../../../lib/auth', () => ({ withAuth: (handler: unknown) => handler,
  getContextUser: () => ({ id: 'actor', email: 'actor@example.invalid' }) }));
vi.mock('../../../lib/supabase', () => ({ getServiceClient: () => ({ from: (table: string) => {
  const filters: Array<(row: Record<string, unknown>) => boolean> = [];
  let update: Record<string, unknown> | undefined;
  let insert: Record<string, unknown> | undefined;
  const run = () => {
    state.reads++;
    if (state.error) return { data: null, error: { code: 'XX000', message: 'Synthetic write failure' } };
    if (insert) { state.inserts.push(insert); return { data: { id: 'persisted-ledger', ...insert }, error: null }; }
    const row = state.tables[table]?.find(item => filters.every(filter => filter(item)));
    if (row && update) Object.assign(row, update);
    return { data: row ?? null, error: null };
  };
  const builder = {
    update: (value: Record<string, unknown>) => { update = value; return builder; },
    insert: (value: Record<string, unknown>) => { insert = value; return builder; },
    eq: (key: string, value: unknown) => { filters.push(row => row[key] === value); return builder; },
    select: () => builder, maybeSingle: async () => run(), single: async () => run(),
  };
  return builder;
} }) }));
import { onRequestPost as faculty } from '../faculty';
import { onRequestPost as finance } from '../school-finance';

function context(body: Record<string, unknown>): AuthenticatedPagesContext {
  return { request: new Request('https://synthetic.invalid/api/college-admin', {
    method: 'POST', body: JSON.stringify(body) }), env: {}, params: {},
    data: { user: { sub: 'actor', email: 'actor@example.invalid', org_id: 'school', roles: ['college_admin'],
      products: [], membership_status: 'active', is_email_verified: true } },
    waitUntil: () => {}, next: async () => new Response() };
}
beforeEach(() => {
  state.tables = { college_lecturers: [{ id: 'profile', user_id: 'identity', first_name: 'Before' }],
    learners: [{ id: 'learner-record', user_id: 'learner', school_id: 'school' }] };
  state.error = false; state.reads = 0; state.inserts = [];
});
describe('faculty update persistence', () => {
  it.each(['profile', 'identity'])('returns the saved row for %s', async id => {
    const response = await faculty(context({ action: 'update-user', id, first_name: 'After' }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, data: { id: 'profile', first_name: 'After' } });
    expect(state.tables.college_lecturers[0].first_name).toBe('After');
  });
  it('returns not found when neither identifier updates a row', async () => {
    const response = await faculty(context({ action: 'update-user', id: 'missing', first_name: 'After' }));
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ success: false });
    expect(state.tables.college_lecturers[0].first_name).toBe('Before');
  });
  it('surfaces a database error without attempting alternate writes', async () => {
    state.error = true;
    const response = await faculty(context({ action: 'update-user', id: 'profile', first_name: 'After' }));
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(state.reads).toBe(1);
    expect(state.tables.college_lecturers[0].first_name).toBe('Before');
  });
});
describe('explicit ledger due dates', () => {
  const body = { action: 'create-learner-ledger', school_id: 'school', learner_id: 'learner', due_amount: 25 };
  it.each([undefined, null, '', '0000-01-01', '2027-02-29', '2028-02-30', '2028-13-01', '2028-2-01', '2028-02-01T00:00:00Z', 0])('rejects invalid due date %s before database access', async due_date => {
    const response = await finance(context({ ...body, due_date }));
    expect(response.status).toBe(400);
    expect(state.reads).toBe(0);
    expect(state.inserts).toEqual([]);
  });
  it('persists the supplied calendar date and actual learner record', async () => {
    const response = await finance(context({ ...body, due_date: '2028-02-29' }));
    expect(response.status).toBe(200);
    expect(state.inserts).toHaveLength(1);
    expect(state.inserts[0]).toMatchObject({ due_date: '2028-02-29', learner_id: 'learner', learner_record_id: 'learner-record' });
    expect(state.inserts[0]).not.toHaveProperty('balance');
  });
  it('rejects a learner in another school before inserting', async () => {
    const response = await finance(context({ ...body, school_id: 'other', due_date: '2028-02-29' }));
    expect(response.status).toBe(403);
    expect(state.inserts).toEqual([]);
  });
});
