import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ from: vi.fn(), select: vi.fn(), eq: vi.fn(), order: vi.fn(), guarded: 0 }));
vi.mock('../lib/auth', () => ({ withAuth: <T>(handler: T) => { mocks.guarded += 1; return handler; } }));
vi.mock('../lib/supabase', () => ({ getServiceClient: () => ({ from: mocks.from }) }));
import { onRequestGet as sections } from '../api/assessment-sections';
import { onRequestGet as streams } from '../api/assessment-streams';

type Context = Parameters<typeof sections>[0];
const context = (path: string) => ({ request: new Request(`https://fixture.invalid/api/${path}`), data: { user: { sub: 'u' } }, env: {} }) as unknown as Context;
let result: { data: unknown; error: unknown };

beforeEach(() => {
  vi.clearAllMocks();
  result = { data: [{ id: 'row' }], error: null };
  // PostgREST builder stand-in: every step is chainable and awaitable.
  const builder = { select: mocks.select, eq: mocks.eq, order: mocks.order, then: (resolve: (value: typeof result) => unknown) => resolve(result) };
  for (const step of [mocks.select, mocks.eq, mocks.order]) step.mockReturnValue(builder);
  mocks.from.mockReturnValue(builder);
});

describe('assessment structure endpoints', () => {
  it('both endpoints are wrapped by withAuth', () => {
    expect(mocks.guarded).toBe(2);
  });

  it('returns active sections in display order, filtered by grade level', async () => {
    const response = await sections(context('assessment-sections?gradeLevel=highschool'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ sections: [{ id: 'row' }] });
    expect(mocks.from).toHaveBeenCalledWith('personal_assessment_sections');
    expect(mocks.eq).toHaveBeenCalledWith('is_active', true);
    expect(mocks.eq).toHaveBeenCalledWith('grade_level', 'highschool');
    expect(mocks.order).toHaveBeenCalledWith('order_number');
  });

  it('returns all active sections without a grade filter', async () => {
    expect((await sections(context('assessment-sections'))).status).toBe(200);
    expect(mocks.eq).not.toHaveBeenCalledWith('grade_level', expect.anything());
  });

  it.each(['gradeLevel=High School', 'gradeLevel=a&gradeLevel=b', 'other=1'])('rejects section query %s', async query => {
    expect((await sections(context(`assessment-sections?${query}`))).status).toBe(400);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('returns active streams and rejects any query', async () => {
    const response = await streams(context('assessment-streams'));
    expect(await response.json()).toEqual({ streams: [{ id: 'row' }] });
    expect(mocks.from).toHaveBeenCalledWith('personal_assessment_streams');
    expect(mocks.eq).toHaveBeenCalledWith('is_active', true);
    expect((await streams(context('assessment-streams?x=1'))).status).toBe(400);
  });

  it('reports database failure as unavailable instead of an empty list', async () => {
    result = { data: null, error: { code: 'XX000' } };
    expect((await sections(context('assessment-sections'))).status).toBe(503);
    expect((await streams(context('assessment-streams'))).status).toBe(503);
  });
});
