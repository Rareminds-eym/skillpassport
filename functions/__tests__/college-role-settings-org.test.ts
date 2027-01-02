// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ user: {} as Record<string, any>, calls: [] as string[] }));
vi.mock('../lib/auth', () => ({ withAuth: (handler: any) => handler, requireAdmin: (handler: any) => handler,
  getContextUser: () => state.user, withAuthAllowUnverified: (handler: any) => handler }));
vi.mock('../lib/schoolRole', () => ({ resolveSchoolRole: async () => 'college_educator' }));
vi.mock('../lib/supabase', () => ({ getServiceClient: () => ({ from: (table: string) => {
  const q: any = new Proxy({}, { get: (_t, op: string) => {
    if (op === 'then') return (resolve: any) => resolve({ data: [], error: null });
    return (...args: unknown[]) => { state.calls.push(`${table}.${op}(${JSON.stringify(args)})`); return q; };
  } });
  return q;
} }) }));
import { onRequestGet, onRequestPost } from '../api/settings/[[path]]';
import { onRequestPost as userActions } from '../api/user/handlers/actions';
const ORG = '22222222-2222-4222-8222-222222222222';
const ctx = (path: string, body?: unknown) => ({ request: new Request(`https://app.example.invalid${path}`,
  body ? { method: 'POST', body: JSON.stringify(body) } : undefined), env: {}, data: {} } as any);
beforeEach(() => { state.calls = []; state.user = { id: 'u1', sub: 'u1', org_id: ORG, roles: ['college_admin'] }; });

describe('college role settings per organization', () => {
  it('reads only the caller organization settings', async () => {
    expect((await onRequestGet(ctx('/api/settings/roles'))).status).toBe(200);
    expect(state.calls.filter(c => c.includes('.eq(["organization_id"')).length).toBe(2);
  });
  it('replaces and inserts only the caller organization rows', async () => {
    await onRequestPost(ctx('/api/settings/roles', { action: 'save', roleType: 'college_educator', modulePermissions: [], scopeRules: [] }));
    const deletes = state.calls.filter(c => c.includes('.delete('));
    expect(deletes.length).toBe(2);
    expect(state.calls).toContain(`college_role_module_permissions.eq(["organization_id","${ORG}"])`);
    expect(state.calls).toContain(`college_role_scope_rules.eq(["organization_id","${ORG}"])`);
  });
  it('refuses a caller without an organization', async () => {
    state.user.org_id = undefined;
    expect((await onRequestGet(ctx('/api/settings/roles'))).status).toBe(403);
    expect((await onRequestPost(ctx('/api/settings/roles', { action: 'save', roleType: 'college_educator' }))).status).toBe(403);
    expect(state.calls).toEqual([]);
  });
  it('resolves module permissions from the caller organization only', async () => {
    await userActions(ctx('/api/user/actions', { action: 'get-permissions', userId: 'u1' }));
    expect(state.calls).toContain(`college_role_module_permissions.eq(["organization_id","${ORG}"])`);
  });
});
