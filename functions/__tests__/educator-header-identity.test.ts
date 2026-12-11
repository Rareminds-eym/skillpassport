import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedPagesContext } from '../lib/types';

const mocks = vi.hoisted(() => ({ client: vi.fn() }));
vi.mock('../lib/supabase', () => ({ getServiceClient: mocks.client }));
import { handleFetchEducatorByEmail } from '../api/educator/handlers/educatorInfo';

const context = (sub = 'actor', roles = ['school_educator'], org = 'school-a'): AuthenticatedPagesContext => ({
  request: new Request('https://synthetic.invalid/api/educator/actions'), env: {}, params: {},
  waitUntil: () => {}, next: async () => new Response(),
  data: { user: { sub, email: 'actor@example.invalid', roles, org_id: org,
    products: [], membership_status: 'active', is_email_verified: true } },
});
let failure: { code: string; message: string } | null;
let filters: [string, unknown][];
beforeEach(() => {
  failure = null; filters = [];
  mocks.client.mockReset().mockReturnValue({ from: (table: string) => {
    expect(['school_educators', 'college_lecturers']).toContain(table);
    const query = {
      select: vi.fn().mockImplementation(() => query),
      eq: (key: string, value: unknown) => { filters.push([key, value]); return query; },
      maybeSingle: async () => ({ error: failure, data: failure ? null : (table === 'college_lecturers' ? [
        { user_id: 'actor', first_name: 'College', collegeId: 'college-a', metadata: { photo_url: '/synthetic-college-photo.png' } },
      ] : [
        { user_id: 'outsider', first_name: 'Foreign', email: 'actor@example.invalid' },
        { user_id: 'actor', first_name: 'Current', email: 'changed@example.invalid' },
      ]).find(row => filters.every(([key, value]) => row[key as keyof typeof row] === value)) ?? null }),
    };
    return query;
  } });
});

describe('educator header self profile server ownership', () => {
  it('loads a college-only profile and its model-owned photo metadata', async () => {
    const response = await handleFetchEducatorByEmail({}, context('actor', ['college_educator'], 'college-a'), Date.now());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { first_name: 'College', photo_url: '/synthetic-college-photo.png' } });
  });
  it('rejects a college profile outside the active organization', async () => {
    const response = await handleFetchEducatorByEmail({}, context('actor', ['college_educator'], 'foreign-college'), Date.now());
    expect(response.status).toBe(403);
  });
  it.each([{}, { email: 'actor@example.invalid' }])('returns only the verified subject even when database emails differ: %j', async params => {
    const response = await handleFetchEducatorByEmail(params, context(), Date.now());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { first_name: 'Current' } });
    expect(filters).toEqual([['user_id', 'actor']]);
  });
  it('rejects a supplied foreign identity before obtaining the service client', async () => {
    const response = await handleFetchEducatorByEmail({ email: 'foreign@example.invalid' }, context(), Date.now());
    expect(response.status).toBe(403);
    expect(mocks.client).not.toHaveBeenCalled();
  });
  it('rejects an empty verified subject before querying', async () => {
    const response = await handleFetchEducatorByEmail({}, context(''), Date.now());
    expect(response.status).toBe(401);
    expect(mocks.client).not.toHaveBeenCalled();
  });
  it('preserves absent-profile null response without selecting another account', async () => {
    const response = await handleFetchEducatorByEmail({}, context('missing'), Date.now());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: null });
  });
  it('surfaces database failure instead of returning a different account', async () => {
    failure = { code: 'XX000', message: 'Synthetic database failure' };
    const response = await handleFetchEducatorByEmail({}, context(), Date.now());
    expect(response.status).toBe(500);
  });
});
