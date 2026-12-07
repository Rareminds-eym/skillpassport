// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ learnerId: '33333333-3333-4333-8333-333333333333', fail: false, preferences: { useAssessmentRecommendations: false, useVerifiedLearning: false } as Record<string, unknown>, tables: [] as string[], rpc: vi.fn(), warn: vi.fn() }));
vi.mock('../../lib/logger', () => ({ createLogger: () => ({ warn: f.warn }) }));
vi.mock('../../lib/auth', () => ({ withAuth: (handler: any) => handler, getContextUser: () => ({ id: 'actor' }) }));
vi.mock('../../lib/supabase', () => ({ getServiceClient: () => ({ rpc: f.rpc, from: (table: string) => {
  f.tables.push(table); const filters: Record<string, unknown> = {};
  const q: any = { select: () => q, eq: (key: string, value: unknown) => { filters[key] = value; return q; }, maybeSingle: async () => ({ data: table === 'learners' && filters.id === f.learnerId && filters.user_id === 'actor' ? { id: f.learnerId } : table === 'learner_career_preferences' ? { preferences: f.preferences } : null, error: f.fail ? { code: 'outage' } : null }) }; return q;
} }) }));
import { onRequest } from '../../api/learners/recommendation-revision';
const request = (learnerId = f.learnerId, env = {}) => onRequest({ request: new Request(`https://fixture.invalid/api/learners/recommendation-revision?learnerId=${learnerId}`), env } as any);
beforeEach(() => {
  f.fail = false; f.tables = []; f.warn.mockReset();
  f.preferences = { useAssessmentRecommendations: false, useVerifiedLearning: false };
  f.rpc.mockReset().mockImplementation(async (name: string) => ({ data: name === 'job_learning_evaluation_policy' ? 'human' : name === 'sync_recommendation_learning_dependency_v1' ? null : { inputRevision: '42', catalogRevision: '7' }, error: null }));
});
afterEach(() => vi.unstubAllGlobals());
it('returns private owned revision metadata without skills or vector work', async () => {
  const response = await request(); expect(response.status).toBe(200); expect(response.headers.get('Cache-Control')).toContain('no-store');
  expect((await response.json() as any).data).toMatchObject({ learnerId: f.learnerId, inputRevision: '42', catalogRevision: '7' });
  expect(f.tables).toEqual(['learners', 'learner_career_preferences']);
  expect(f.rpc).toHaveBeenCalledWith('get_recommendation_freshness_v1', { p_learner_id: f.learnerId, p_user_id: 'actor' });
});
it('rejects a foreign learner before reading preferences or revision state', async () => { expect((await request('44444444-4444-4444-8444-444444444444')).status).toBe(403); expect(f.tables).toEqual(['learners']); expect(f.rpc).not.toHaveBeenCalled(); });
it('preserves dependency outages', async () => { f.fail = true; expect((await request()).status).toBe(503); });
it('rejects malformed revision state', async () => { f.rpc.mockResolvedValue({ data: { inputRevision: '42', catalogRevision: null }, error: null }); expect((await request()).status).toBe(503); });
it('reports missing default-enabled learning configuration without fabricating freshness', async () => {
  f.preferences = {};
  const response = await request();
  expect(response.status).toBe(503);
  expect((await response.json() as any).error.code).toBe('LEARNING_UNAVAILABLE');
  expect(f.rpc).not.toHaveBeenCalledWith('get_recommendation_freshness_v1', expect.anything());
  expect(f.warn).toHaveBeenCalledWith('recommendation_revision_unavailable', { stage: 'learning', code: 'LEARNING_UNAVAILABLE', requestId: response.headers.get('X-Request-ID') });
});
it('keeps verified-learning synchronization before reading freshness', async () => {
  f.preferences = {};
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ schemaVersion: 1, evaluationPolicy: 'human', revision: 'a'.repeat(32), truncated: false, levels: [] })));
  const response = await request(f.learnerId, { LTE_APP_URL: 'https://learning.fixture.invalid', LTE_INTERNAL_SECRET: 'synthetic-isolated-test-secret'.repeat(2) });
  expect(response.status).toBe(200);
  expect(f.rpc.mock.calls.map(call => call[0])).toEqual(['job_learning_evaluation_policy', 'sync_recommendation_learning_dependency_v1', 'get_recommendation_freshness_v1']);
});
it('logs only the failing stage for invalid stored preferences', async () => {
  f.preferences = { targetRoles: 'sensitive-invalid-fixture' };
  const response = await request();
  expect(response.status).toBe(503);
  expect(f.warn).toHaveBeenCalledWith('recommendation_revision_unavailable', expect.objectContaining({ stage: 'preferences_validation' }));
  expect(JSON.stringify(f.warn.mock.calls)).not.toContain('sensitive-invalid-fixture');
});
