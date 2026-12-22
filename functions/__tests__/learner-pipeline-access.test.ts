// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ user: {} as Record<string, any>, own: null as unknown, tables: [] as string[] }));
vi.mock('../lib/auth', () => ({ withAuth: (handler: any) => handler, getContextUser: () => state.user }));
vi.mock('../lib/supabase', () => ({ getServiceClient: () => ({ from: (table: string) => {
  state.tables.push(table);
  const q: any = { select: () => q, eq: () => q, in: () => q, order: () => q, limit: () => q,
    maybeSingle: async () => ({ data: state.own, error: null }), then: (r: any) => r({ data: [], error: null }) };
  return q;
} }) }));
import { onRequestPost } from '../api/learners/pipeline';
const call = (body: Record<string, unknown>) => onRequestPost({ request: new Request('https://app.example.invalid/api/learners/pipeline',
  { method: 'POST', body: JSON.stringify(body) }), env: {}, data: {} } as any);
beforeEach(() => { state.user = { id: 'u1', email: 'me@example.invalid', roles: ['learner'] }; state.own = null; state.tables = []; });
describe('learner pipeline access', () => {
  it('lets a learner read by their own user id or email', async () => {
    expect((await call({ action: 'get-interviews', learnerId: 'u1' })).status).toBe(200);
    expect((await call({ action: 'get-pipeline-status', learnerEmail: 'ME@example.invalid' })).status).toBe(200);
  });
  it('lets a learner read by their own learner row id', async () => {
    state.own = { id: 'l1' };
    expect((await call({ action: 'get-interviews', learnerId: 'l1' })).status).toBe(200);
  });
  it('denies another learner id or email before reading pipeline data', async () => {
    expect((await call({ action: 'get-interviews', learnerId: 'other' })).status).toBe(403);
    expect((await call({ action: 'get-pipeline-status', learnerEmail: 'other@example.invalid' })).status).toBe(403);
    expect(state.tables).not.toContain('pipeline_candidates');
  });
  it('keeps staff access', async () => {
    state.user.roles = ['college_admin'];
    expect((await call({ action: 'get-interviews', learnerId: 'other' })).status).toBe(200);
  });
});
describe('learner management access', () => {
  it('limits non-staff callers to their own learner record', async () => {
    const { onRequestPost: management } = await import('../api/learners/management');
    const run = (body: Record<string, unknown>) => management({ request: new Request('https://app.example.invalid/api/learners/management',
      { method: 'POST', body: JSON.stringify(body) }), env: {}, data: {} } as any);
    expect((await run({ action: 'get-learner-progress', learnerId: 'u1' })).status).not.toBe(403);
    expect((await run({ action: 'get-learner-progress', learnerId: 'other' })).status).toBe(403);
    expect((await run({ action: 'mark-attendance-mobile', learnerId: 'other', status: 'present' })).status).toBe(403);
    expect((await run({ action: 'create-report', reportData: {} })).status).toBe(403);
    state.user.roles = ['school_educator'];
    expect((await run({ action: 'get-learner-progress', learnerId: 'other' })).status).not.toBe(403);
  });
});
