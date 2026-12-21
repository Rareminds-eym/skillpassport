// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeSupabase } from '../lib/__tests__/helpers/fake-supabase';

const f = vi.hoisted(() => ({
  user: { id: 'learner-user', roles: ['learner'] as string[] },
  entitled: vi.fn(),
}));
let fake: FakeSupabase;
vi.mock('../lib/supabase', () => ({ getServiceClient: () => fake }));
vi.mock('../lib/auth', () => ({
  getContextUser: () => f.user,
  withAuth: (handler: unknown) => handler,
}));
vi.mock('../shared/lib/subscription-access', () => ({ requireSubscriptionAccess: async () => (await f.entitled()) ? {} : new Response(JSON.stringify({}), { status: 403 }) }));

import { onRequestPost as digitalPortfolioPost } from '../api/college-admin/digital-portfolio';
import { onRequestPost as universityPost } from '../api/university-admin/actions';

function post(handler: (_context: never) => Promise<Response>, body: Record<string, unknown>) {
  return handler({
    request: new Request('https://example.test/api/test', { method: 'POST', body: JSON.stringify(body) }),
    env: {}, data: { user: f.user },
  } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  fake = new FakeSupabase();
  const from = fake.from.bind(fake);
  fake.from = (table: string) => {
    const b = from(table);
    Object.assign(b, { order: () => b, limit: () => b });
    return b;
  };
  vi.spyOn(console, 'error').mockImplementation(() => {});
  f.user = { id: 'learner-user', roles: ['learner'] };
  f.entitled.mockResolvedValue(false);
  fake.seed('learners', [
    { id: 'learner-1', user_id: 'learner-user' },
    { id: 'learner-2', user_id: 'other-user' },
  ]);
  fake.seed('video_portfolio', [
    { id: 'vid-1', learner_id: 'learner-1', title: 'Old', status: 'DRAFT', approval_status: 'pending', video_url: 'k1' },
    { id: 'vid-2', learner_id: 'learner-2', title: 'Theirs', status: 'DRAFT', approval_status: 'pending', video_url: 'k2' },
  ]);
});

describe('digital portfolio video ownership and moderation', () => {
  it('create-video requires the video_portfolio entitlement for the owner', async () => {
    const denied = await post(digitalPortfolioPost, {
      action: 'create-video', learnerId: 'learner-1', title: 'T', videoUrl: 'key',
    } as never);
    expect(denied.status).toBe(403);
    expect(fake.writesTo('video_portfolio')).toHaveLength(0);
    f.entitled.mockResolvedValue(true);
    const allowed = await post(digitalPortfolioPost, {
      action: 'create-video', learnerId: 'learner-1', title: 'T', videoUrl: 'key',
    } as never);
    expect(allowed.status).toBe(200);
    expect(fake.rows('video_portfolio').at(-1)).toMatchObject({ learner_id: 'learner-1', title: 'T' });
  });

  it('create-video rejects another learner\'s portfolio even when entitled', async () => {
    f.entitled.mockResolvedValue(true);
    const response = await post(digitalPortfolioPost, {
      action: 'create-video', learnerId: 'learner-2', title: 'T', videoUrl: 'key',
    } as never);
    expect(response.status).toBe(403);
    expect(fake.writesTo('video_portfolio')).toHaveLength(0);
  });

  it('update-video strips self-approval fields for owners', async () => {
    const response = await post(digitalPortfolioPost, {
      action: 'update-video', videoId: 'vid-1', title: 'New', approvalStatus: 'approved', status: 'VERIFIED',
    } as never);
    expect(response.status).toBe(200);
    expect(fake.rows('video_portfolio')[0]).toMatchObject({ title: 'New', approval_status: 'pending', status: 'DRAFT' });
  });

  it('update-video and delete-video reject foreign videos', async () => {
    expect((await post(digitalPortfolioPost, { action: 'update-video', videoId: 'vid-2', title: 'X' } as never)).status).toBe(403);
    expect((await post(digitalPortfolioPost, { action: 'delete-video', videoId: 'vid-2' } as never)).status).toBe(403);
    expect(fake.rows('video_portfolio')).toHaveLength(2);
    expect(fake.rows('video_portfolio')[1].title).toBe('Theirs');
  });

  it('approve/reject/pending-list are reviewer-only', async () => {
    expect((await post(digitalPortfolioPost, { action: 'approve-video', videoId: 'vid-1' } as never)).status).toBe(403);
    expect((await post(digitalPortfolioPost, { action: 'reject-video', videoId: 'vid-1', rejectionReason: 'no' } as never)).status).toBe(403);
    expect(fake.rows('video_portfolio')[0].approval_status).toBe('pending');
    f.user = { id: 'admin-1', roles: ['college_admin'] };
    expect((await post(digitalPortfolioPost, { action: 'approve-video', videoId: 'vid-1' } as never)).status).toBe(200);
    expect(fake.rows('video_portfolio')[0]).toMatchObject({ approval_status: 'approved', reviewed_by: 'admin-1' });
  });

  it('get-pending-videos is reviewer-only and never reaches the RPC for learners', async () => {
    const rpc = vi.spyOn(fake, 'rpc').mockResolvedValue({ data: [], error: null } as never);
    expect((await post(digitalPortfolioPost, { action: 'get-pending-videos' } as never)).status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
    f.user = { id: 'admin-1', roles: ['college_admin'] };
    expect((await post(digitalPortfolioPost, { action: 'get-pending-videos' } as never)).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('get_pending_video_portfolio', { limit_count: 50 });
  });
});

describe('university-admin action roles', () => {
  it('get-user-by-id is self-or-admin only', async () => {
    fake.seed('users', [{ id: 'user-1', firstName: 'Me' }, { id: 'user-2', firstName: 'Other' }]);
    f.user = { id: 'user-1', roles: ['learner'] };
    expect((await post(universityPost, { action: 'get-user-by-id', userId: 'user-2' } as never)).status).toBe(403);
    expect(fake.accessesTo('users')).toHaveLength(0);
    expect((await post(universityPost, { action: 'get-user-by-id', userId: 'user-1' } as never)).status).toBe(200);
  });

  it('PII list actions require an administrator role', async () => {
    fake.seed('personal_assessment_results', [{ id: 'r1' }]);
    expect((await post(universityPost, { action: 'list-assessment-results' } as never)).status).toBe(403);
    f.user = { id: 'admin-1', roles: ['university_admin'] };
    expect((await post(universityPost, { action: 'list-assessment-results' } as never)).status).toBe(200);
  });

  it('upsert-course requires university_admin specifically', async () => {
    f.user = { id: 'admin-1', roles: ['school_admin'] };
    expect((await post(universityPost, { action: 'upsert-course', values: { title: 'T' } } as never)).status).toBe(403);
    expect(fake.writesTo('courses')).toHaveLength(0);
    f.user = { id: 'admin-1', roles: ['university_admin'] };
    expect((await post(universityPost, { action: 'upsert-course', values: { course_id: 'c1', title: 'T' } } as never)).status).toBe(200);
    expect(fake.rows('courses')).toHaveLength(1);
  });
});
