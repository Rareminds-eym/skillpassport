// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  user: {} as Record<string, unknown>,
  filters: [] as Array<[string, unknown]>,
  member: null as { organization_id: string } | null,
}));

vi.mock('../lib/auth', () => ({
  withAuth: <T>(handler: T) => handler,
  getContextUser: () => ({ ...state.user, id: state.user.sub }),
  getSsoGatewayInstance: () => ({ handleBrowserRequest: vi.fn() }),
}));
vi.mock('../api/storage/config/fileSizeLimits', () => ({ validateFileSizeConfig: vi.fn() }));
vi.mock('../lib/supabase', () => ({
  getServiceClient: () => ({
    from: () => {
      const query: Record<string, unknown> = {
        select: () => query, limit: () => query, order: () => query,
        eq: (column: string, value: unknown) => { state.filters.push([column, value]); return query; },
        maybeSingle: async () => ({ data: state.member, error: null }),
      };
      return query;
    },
  }),
}));

import { onRequest as recruiterMiddleware } from '../api/recruiter/_middleware';
import { onRequest as globalMiddleware } from '../_middleware';

const TOKEN_ORG = '22222222-2222-4222-8222-222222222222';

describe('recruiter middleware uses the token organization', () => {
  beforeEach(() => { state.filters = []; state.member = null; vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {}); });
  const run = () => {
    const context = { request: new Request('https://app.test/api/recruiter/jobs'), env: {}, data: {}, next: vi.fn(async () => new Response('next')) } as { data: Record<string, unknown>; next: ReturnType<typeof vi.fn> } & Record<string, unknown>;
    return { context, response: recruiterMiddleware(context as never) };
  };

  it('scopes to the token org with an active membership', async () => {
    state.user = { sub: 'u1', org_id: TOKEN_ORG };
    state.member = { organization_id: TOKEN_ORG };
    const { context, response } = run();
    expect((await response).status).toBe(200);
    expect(state.filters).toContainEqual(['organization_id', TOKEN_ORG]);
    expect(state.filters).toContainEqual(['status', 'active']);
    expect(context.data.organizationId).toBe(TOKEN_ORG);
  });

  it('denies a caller without an active membership in the token org', async () => {
    state.user = { sub: 'u1', org_id: TOKEN_ORG };
    const { context, response } = run();
    expect((await response).status).toBe(403);
    expect(context.next).not.toHaveBeenCalled();
  });

  it('denies a token without an organization', async () => {
    state.user = { sub: 'u1' };
    const { response } = run();
    expect((await response).status).toBe(403);
    expect(state.filters).toEqual([]);
  });
});

describe('guest-route redirect picks the primary role', () => {
  it('sends an institution admin who also holds owner to the admin dashboard', async () => {
    const validateSession = vi.fn(async () => ({ valid: true, roles: ['owner', 'school_admin'] }));
    const response = await globalMiddleware({
      request: new Request('https://app.test/login', { headers: { Cookie: '__Host-rm-refresh=token' } }),
      env: { SSO_SERVICE: { validateSession } },
      next: vi.fn(),
    } as never);
    expect(response.status).toBe(302);
    expect(new URL(response.headers.get('Location')!).pathname).toBe('/school-admin/dashboard');
  });
});
