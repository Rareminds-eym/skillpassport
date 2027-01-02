// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';
import { FakeSupabase } from '../../../lib/__tests__/helpers/fake-supabase';

let fake: FakeSupabase;
vi.mock('../../../shared/lib/subscription-access', () => ({ requireSubscriptionAccess: vi.fn().mockResolvedValue({ current: { state: { id: 'sub' } } }), getServiceSubscriptionOrg: async (_env: unknown, id: string) => { const row = fake.tables.subscription_cache?.find((r: any) => r.id === id); return row ? { organizationId: row.organization_id, seatCount: row.seat_count ?? null } : null; }, refreshSubscriptionCapacitySnapshot: async () => true }));
vi.mock('../../../lib/supabase', () => ({ getServiceClient: () => fake }));
vi.mock('../../../lib/auth', () => ({
  getContextUser: (c: { data: { user: Record<string, unknown> } }) => ({ ...c.data.user, id: c.data.user.sub }),
  withAuth: (h: unknown) => h,
}));
import { handleOrganizationGet, handleOrganizationPost } from '../handler';

interface CtxUser { sub: string; email?: string; roles?: string[]; org_id?: string }
function context(body: object, user: CtxUser = { sub: 'outsider' }) {
  return {
    request: new Request('http://localhost/api/organization', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }),
    env: {}, data: { user },
  } as never;
}
function get(url: string, user: CtxUser = { sub: 'outsider' }) {
  return { request: new Request(`http://localhost${url}`), env: {}, data: { user } } as never;
}
const ADMIN: CtxUser = { sub: 'admin' };
function seedOrg(adminId = 'owner-1') {
  fake.seed('organizations', [{ id: 'org-1', name: 'Org', admin_id: adminId }]);
}
function adminMember() {
  fake.seed('organization_members', [{ user_id: 'admin', organization_id: 'org-1', role: 'owner', status: 'active' }]);
}

beforeEach(() => {
  fake = new FakeSupabase();
  const from = fake.from.bind(fake);
  fake.from = (table: string) => {
    const b = from(table);
    Object.assign(b, { order: () => b, limit: () => b, range: () => b });
    return b;
  };
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

it('updateOrganization denies outsiders and non-admin members, strips admin_id for admins', async () => {
  seedOrg();
  expect((await handleOrganizationPost(context({ action: 'updateOrganization', id: 'org-1', name: 'Hacked' }))).status).toBe(403);
  fake.seed('organization_members', [{ user_id: 'member-1', organization_id: 'org-1', role: 'member', status: 'active' }]);
  expect((await handleOrganizationPost(context({ action: 'updateOrganization', id: 'org-1', name: 'Hacked' }, { sub: 'member-1' }))).status).toBe(403);
  expect(fake.rows('organizations')[0].name).toBe('Org');
  adminMember();
  const r = await handleOrganizationPost(context({ action: 'updateOrganization', id: 'org-1', name: 'Renamed', admin_id: 'spoofed' }, ADMIN));
  expect(r.status).toBe(200);
  expect(fake.rows('organizations')[0]).toMatchObject({ name: 'Renamed', admin_id: 'owner-1' });
});

it('deleteOrganization denies outsiders and allows organization admins', async () => {
  seedOrg();
  expect((await handleOrganizationPost(context({ action: 'deleteOrganization', id: 'org-1' }))).status).toBe(403);
  expect(fake.rows('organizations')).toHaveLength(1);
  adminMember();
  expect((await handleOrganizationPost(context({ action: 'deleteOrganization', id: 'org-1' }, ADMIN))).status).toBe(200);
  expect(fake.rows('organizations')).toHaveLength(0);
});

it('resend/cancel invitation require organization admin and preserve the token for outsiders', async () => {
  seedOrg();
  fake.seed('organization_invitations', [{
    id: 'inv-1', organization_id: 'org-1', status: 'pending', invitee_role: 'learner', invitation_token: 'tok-1',
  }]);
  expect((await handleOrganizationPost(context({ action: 'resendInvitation', invitationId: 'inv-1' }))).status).toBe(403);
  expect((await handleOrganizationPost(context({ action: 'cancelInvitation', invitationId: 'inv-1' }))).status).toBe(403);
  expect(fake.rows('organization_invitations')[0]).toMatchObject({ status: 'pending', invitation_token: 'tok-1' });
  adminMember();
  const resent = await handleOrganizationPost(context({ action: 'resendInvitation', invitationId: 'inv-1' }, ADMIN));
  expect(resent.status).toBe(200);
  expect(fake.rows('organization_invitations')[0].invitation_token).not.toBe('tok-1');
});

it.each(['expireOldInvitations', 'updateMemberRole'])('%s is no longer an organization action', async (action) => {
  const boss: CtxUser = { sub: 'boss', roles: ['super_admin'], org_id: 'org-1' };
  const response = await handleOrganizationPost(context({ action, organizationId: 'org-1', targetUserId: 'u2', addRoles: ['super_admin'] }, boss));
  expect(response.status).toBe(400);
});
it('platform roles get no organization-admin bypass', async () => {
  seedOrg();
  const boss: CtxUser = { sub: 'boss', roles: ['super_admin', 'rm_admin'] };
  expect((await handleOrganizationPost(context({ action: 'updateOrganization', id: 'org-1', name: 'Hacked' }, boss))).status).toBe(403);
  expect((await handleOrganizationGet(get('/api/organization?action=getOrganizationByAdminId&adminId=owner-1', boss))).status).toBe(403);
  expect((await handleOrganizationGet(get('/api/organization?action=getUserEntitlements&userId=user-1', boss))).status).toBe(403);
});

it('createPool counts seats already allocated to sibling pools', async () => {
  adminMember();
  fake.seed('subscription_cache', [{ id: 'sub', organization_id: 'org-1', is_organization_subscription: true, seat_count: 30 }]);
  fake.seed('license_pools', [{ id: 'p0', organization_subscription_id: 'sub', organization_id: 'org-1', allocated_seats: 25, is_active: true }]);
  const denied = await handleOrganizationPost(context({
    action: 'createPool', organizationSubscriptionId: 'sub', organizationId: 'org-1', organizationType: 'college',
    memberType: 'learner', poolName: 'P2', allocatedSeats: 10,
  }, ADMIN));
  expect(denied.status).toBe(400);
  expect(fake.rows('license_pools')).toHaveLength(1);
  const allowed = await handleOrganizationPost(context({
    action: 'createPool', organizationSubscriptionId: 'sub', organizationId: 'org-1', organizationType: 'college',
    memberType: 'learner', poolName: 'P2', allocatedSeats: 5,
  }, ADMIN));
  expect(allowed.status).toBe(200);
  expect(fake.rows('license_pools')).toHaveLength(2);
});

it('updatePoolAllocation cannot exceed subscription capacity across pools', async () => {
  adminMember();
  fake.seed('subscription_cache', [{ id: 'sub', organization_id: 'org-1', seat_count: 30 }]);
  fake.seed('license_pools', [
    { id: 'pool', organization_id: 'org-1', organization_subscription_id: 'sub', allocated_seats: 10, assigned_seats: 5, is_active: true },
    { id: 'other', organization_id: 'org-1', organization_subscription_id: 'sub', allocated_seats: 25, is_active: true },
  ]);
  const denied = await handleOrganizationPost(context({ action: 'updatePoolAllocation', poolId: 'pool', newAllocation: 10 }, ADMIN));
  expect(denied.status).toBe(400);
  expect(fake.rows('license_pools')[0].allocated_seats).toBe(10);
  const allowed = await handleOrganizationPost(context({ action: 'updatePoolAllocation', poolId: 'pool', newAllocation: 5 }, ADMIN));
  expect(allowed.status).toBe(200);
  expect(fake.rows('license_pools')[0].allocated_seats).toBe(5);
});

it('grantEntitlement validates feature catalog and target membership, derives granted_by', async () => {
  adminMember();
  fake.seed('subscription_cache', [{ id: 'sub', organization_id: 'org-1' }]);
  fake.seed('features', [{ id: 'f1', feature_key: 'career_ai' }]);
  const foreign = await handleOrganizationPost(context({
    action: 'grantEntitlement', userId: 'outsider', featureKey: 'career_ai', organizationSubscriptionId: 'sub', grantedBy: 'spoofed',
  }, ADMIN));
  expect(foreign.status).toBe(403);
  const unknown = await handleOrganizationPost(context({
    action: 'grantEntitlement', userId: 'admin', featureKey: 'not_a_feature', organizationSubscriptionId: 'sub',
  }, ADMIN));
  expect(unknown.status).toBe(400);
  expect(fake.writesTo('user_entitlements')).toHaveLength(0);
  const granted = await handleOrganizationPost(context({
    action: 'grantEntitlement', userId: 'admin', featureKey: 'career_ai', organizationSubscriptionId: 'sub', grantedBy: 'spoofed',
  }, ADMIN));
  expect(granted.status).toBe(200);
  expect(fake.rows('user_entitlements')[0]).toMatchObject({ user_id: 'admin', granted_by: 'admin' });
});

it('getUserEntitlements is self only', async () => {
  fake.seed('user_entitlements', [{ user_id: 'user-1', feature_key: 'career_ai', is_active: true }]);
  expect((await handleOrganizationGet(get('/api/organization?action=getUserEntitlements&userId=user-1', { sub: 'outsider' }))).status).toBe(403);
  expect((await handleOrganizationGet(get('/api/organization?action=getUserEntitlements&userId=user-1', { sub: 'user-1' }))).status).toBe(200);
});

it('getOrganizationByAdminId refuses other admins\' lookups', async () => {
  seedOrg('owner-1');
  expect((await handleOrganizationGet(get('/api/organization?action=getOrganizationByAdminId&adminId=owner-1', { sub: 'outsider' }))).status).toBe(403);
});

it('createLocalOrganization requires the caller organization claim or admin rights', async () => {
  const rpc = vi.spyOn(fake, 'rpc').mockResolvedValue({ data: { ok: true }, error: null } as never);
  const caller: CtxUser = { sub: 'user-1', org_id: 'org-1' };
  expect((await handleOrganizationPost(context({ action: 'createLocalOrganization', p_organization_id: 'org-2', p_organization_name: 'X' }, caller))).status).toBe(403);
  expect(rpc).not.toHaveBeenCalled();
  expect((await handleOrganizationPost(context({ action: 'createLocalOrganization', p_organization_id: 'org-1', p_organization_name: 'X' }, caller))).status).toBe(200);
  expect(rpc).toHaveBeenCalledTimes(1);
});

it('getOrganizations scopes every caller, including platform roles, to their administered/claimed orgs', async () => {
  const me = '11111111-1111-1111-1111-111111111111';
  const mine = '22222222-2222-2222-2222-222222222222';
  fake.seed('organizations', [
    { id: mine, name: 'Mine', admin_id: me },
    { id: '33333333-3333-3333-3333-333333333333', name: 'Theirs', admin_id: '99999999-9999-9999-9999-999999999999' },
  ]);
  const response = await handleOrganizationGet(get('/api/organization?action=getOrganizations', { sub: me, org_id: mine, roles: ['super_admin'] }));
  expect(response.status).toBe(200);
  const data = (await response.json() as { data: Array<{ id: string }> }).data;
  expect(data.map((row) => row.id)).toEqual([mine]);
});
