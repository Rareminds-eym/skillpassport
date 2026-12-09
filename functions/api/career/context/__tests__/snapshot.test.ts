import { describe, expect, it, vi, beforeEach } from 'vitest';
import { loadCareerSnapshot } from '../snapshot';
import { buildlearnerContext } from '../learner';
import { buildAssessmentContext } from '../assessment';
vi.mock('../learner', () => ({ buildlearnerContext: vi.fn(async () => ({ id: 'learner' })) }));
vi.mock('../assessment', () => ({ buildAssessmentContext: vi.fn(async () => ({ hasAssessment: true })) }));
vi.mock('../progress', () => ({ buildCareerProgressContext: vi.fn(async () => ({})) }));
vi.mock('../courses', () => ({ buildCourseContext: vi.fn(async () => ({})) }));
describe('Career context snapshot integration', () => {
  beforeEach(() => { vi.clearAllMocks(); });
  function setup() {
    const entries = new Map<string, string>();
    const rpc = vi.fn();
    const put = vi.fn(async (key: string, value: string) => { entries.set(key, value); });
    const args = { admin: { rpc } as never, db: {} as never, learnerId: 'user', env: { ENVIRONMENT: 'test', SUPABASE_URL: 'db',
      AI_CONTEXT_CACHE: { get: async (key: string) => entries.get(key) ?? null, put } } };
    return { args, put, rpc };
  }
  it('reuses reusable context without database revision calls', async () => {
    const { args, rpc } = setup();
    expect((await loadCareerSnapshot(args)).learnerProfile).toMatchObject({ id: 'learner' });
    await loadCareerSnapshot(args); expect(buildlearnerContext).toHaveBeenCalledTimes(1);
    expect(rpc).not.toHaveBeenCalled();
  });
  it('never stores a partial builder result', async () => {
    const { args, put } = setup();
    vi.mocked(buildAssessmentContext).mockImplementationOnce(async (_db, _id, state) => { state!.valid = false; return { hasAssessment: false } as never; });
    await loadCareerSnapshot(args); expect(put).not.toHaveBeenCalled();
  });
});
