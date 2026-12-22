// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ user: {} as Record<string, any>, calls: [] as string[], row: null as unknown }));
vi.mock('@rareminds-eym/auth-core', () => ({ createAuth: () => ({
  authenticate: (handler: any) => (request: Request) => handler(request, { user: state.user }) }) }));
vi.mock('../lib/healConfig', () => ({ isHealEnabled: async () => false }));
vi.mock('../lib/supabase', () => {
  const builder = (table: string): any => { const proxy: any = new Proxy({}, { get: (_t, op: string) => {
    if (op === 'then') return (resolve: any) => resolve({ data: [], error: null });
    if (op === 'maybeSingle' || op === 'single') return async () => ({ data: state.row, error: null });
    return (...args: unknown[]) => { state.calls.push(`${table}.${op}(${JSON.stringify(args)})`); return proxy; }; } }); return proxy; };
  return { getServiceClient: () => ({ from: builder, rpc: () => builder('rpc') }), createSupabaseAdminClient: () => ({ from: builder }) };
});
const ORG = '22222222-2222-4222-8222-222222222222';
const user = (roles: string[], extra: Record<string, unknown> = {}) => ({ sub: '11111111-1111-4111-8111-111111111111',
  email: 'actor@example.invalid', roles, org_id: ORG, products: [], membership_status: 'active', is_email_verified: true, user_metadata: {}, ...extra });
const post = (path: string, body: unknown) => ({ request: new Request(`https://app.example.invalid${path}`, { method: 'POST',
  headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), env: { SSO_SERVICE: {} }, params: {}, data: {}, waitUntil: () => {} });
beforeEach(() => { state.calls = []; state.row = null; });

describe('RBAC remediation', () => {
  it('denies a token whose membership is not active', async () => {
    state.user = user(['college_admin'], { membership_status: 'suspended' });
    const { onRequestPost } = await import('../api/learners/actions');
    const response = await onRequestPost(post('/api/learners/actions', { action: 'approve', learnerId: 'l1' }));
    expect(response.status).toBe(403);
    expect(state.calls).toEqual([]);
  });
  it('no longer offers generic table writes on the college-admin catch-all', async () => {
    state.user = user(['learner']);
    const { onRequestPost } = await import('../api/college-admin/[[path]]');
    const response = await onRequestPost(post('/api/college-admin/x', { action: 'update-table', table: 'users', data: {}, filters: { eq: { id: 'v' } } }));
    expect(response.status).toBe(400);
    expect(state.calls.some(call => call.includes('update'))).toBe(false);
  });
  it('limits admin learner actions to the admin institution', async () => {
    state.user = user(['owner']);
    const { onRequestPost } = await import('../api/learners/actions');
    const response = await onRequestPost(post('/api/learners/actions', { action: 'approve', learnerId: 'foreign' }));
    expect(response.status).toBe(404);
    expect(state.calls.some(call => call.startsWith('learners.update'))).toBe(false);
  });
  it('stops a learner moving themselves into another institution', async () => {
    state.user = user(['learner']);
    state.row = { college_id: null, school_id: null, universityId: null, university_college_id: null, approval_status: 'pending' };
    const { onRequest } = await import('../api/learners/index');
    const response = await onRequest(post('/api/learners', { id: 'own', college_id: '33333333-3333-4333-8333-333333333333' }));
    expect(response.status).toBe(403);
    expect(state.calls.some(call => call.startsWith('learners.update'))).toBe(false);
  });
  it('restricts a learner write to their own row', async () => {
    state.user = user(['learner']);
    state.row = { college_id: null, school_id: null, universityId: null, university_college_id: null, approval_status: 'pending' };
    const { onRequest } = await import('../api/learners/index');
    await onRequest(post('/api/learners', { id: 'own', bio: 'x' }));
    expect(state.calls).toContain('learners.or(["user_id.eq.11111111-1111-4111-8111-111111111111"])');
  });
  it('keeps the debug explorer for platform staff only', async () => {
    state.user = user(['college_admin']);
    const { onRequestPost } = await import('../api/explorer/actions');
    expect((await onRequestPost(post('/api/explorer/actions', { action: 'table-samples' }))).status).toBe(403);
  });
});
