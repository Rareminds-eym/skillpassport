// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const PLATFORM = '70000000-0000-4000-8000-000000000001';
const state = vi.hoisted(() => ({ user: {} as Record<string, unknown>, heal: vi.fn(), logged: vi.fn() }));
vi.mock('@rareminds-eym/auth-core', () => ({ createAuth: () => ({
  authenticate: (handler: (request: Request, context: unknown) => unknown) => (request: Request) => handler(request, { user: state.user }) }) }));
vi.mock('../lib/healConfig', () => ({ isHealEnabled: async () => true }));
vi.mock('../lib/heal-user', () => ({ ensureAppUserAndLearner: state.heal }));
vi.mock('../shared/lib/subscription-access', () => ({ getServiceUserSubscription: async () => ({ id: 'sub' }) }));
vi.mock('../lib/logger', () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: state.logged }) }));
vi.mock('../lib/supabase', () => {
  const query = (rows: unknown[]) => {
    const q: Record<string, unknown> = {
      select: () => q, eq: () => q, limit: () => q,
      maybeSingle: async () => ({ data: { id: 'app-user' }, error: null }),
      then: (resolve: (v: unknown) => void) => resolve({ data: rows, error: null }),
    };
    return q;
  };
  // An existing app user, no membership row for the token org, and no other membership rows.
  return { getServiceClient: () => ({ from: () => query([]) }) };
});

import { withAuth } from '../lib/auth';

async function request(env: Record<string, unknown>) {
  const pending: Promise<unknown>[] = [];
  const handler = withAuth(async () => new Response('ok'));
  const response = await handler({
    request: new Request('https://app.test/api/learners/profile'), env: { SSO_SERVICE: {}, ...env }, params: {}, data: {},
    waitUntil: (p: Promise<unknown>) => pending.push(p),
  });
  await Promise.all(pending);
  return response;
}

describe('heal treats the configured platform organization as "no institution"', () => {
  beforeEach(() => {
    state.heal.mockReset(); state.logged.mockReset();
    state.user = { sub: '11111111-1111-4111-8111-111111111111', email: 'a@example.invalid', roles: ['learner'],
      org_id: PLATFORM, membership_status: 'active', is_email_verified: true, user_metadata: {} };
  });

  it('skips the token-org membership heal for a platform-org token', async () => {
    expect((await request({ PLATFORM_ORG_ID: PLATFORM })).status).toBe(200);
    expect(state.heal).not.toHaveBeenCalled();
    expect(state.logged).not.toHaveBeenCalled();
  });

  it('heals a missing membership in a real organization', async () => {
    state.user = { ...state.user, org_id: '22222222-2222-4222-8222-222222222222' };
    expect((await request({ PLATFORM_ORG_ID: PLATFORM })).status).toBe(200);
    expect(state.heal).toHaveBeenCalledOnce();
  });

  it('logs a configuration error and does not heal when PLATFORM_ORG_ID is missing; the request itself proceeds', async () => {
    expect((await request({})).status).toBe(200);
    expect(state.heal).not.toHaveBeenCalled();
    expect(state.logged).toHaveBeenCalledWith('heal_config_missing', expect.any(Error), expect.objectContaining({ userId: state.user.sub }));
  });
});
