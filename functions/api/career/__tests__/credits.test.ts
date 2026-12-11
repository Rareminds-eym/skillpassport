import { describe, expect, it, vi } from 'vitest';
import { handleGetCareerCredits } from '../handlers/credits';
vi.mock('../../../lib/supabase', () => ({ createSupabaseAdminClient: () => { throw new Error('Local cache is retired'); } }));
const balance = { ok: true, product_id: '912d5049-e195-46e9-a319-49e3502bf7e7', scope: 'ai_shared',
  granted_credits: '30', spent_credits: '1.2', reserved_credits: '1', remaining_credits: '27.8', revision: 3, has_pending_cost: true };
const request = () => new Request('https://app.local/api/career/credits');
describe('canonical Career balance compatibility', () => {
  it('returns authoritative decimals and reservations without a local database', async () => {
    const getCareerCredits = vi.fn(async () => balance);
    const response = await handleGetCareerCredits(request(), { SSO_SERVICE: { getCareerCredits } } as never, 'subject');
    expect(response.status).toBe(200); expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect((await response.json()).data).toMatchObject({ remaining_credits: '27.8', reserved_credits: '1', fresh: true, has_pending_cost: true });
    expect(getCareerCredits).toHaveBeenCalledWith('subject');
  });
  it.each([{ scope: 'career_ai' }, { product_id: 'wrong' }, { remaining_credits: '-1' }, { spent_credits: undefined }])('fails closed on invalid canonical data %s', async patch => {
    const response = await handleGetCareerCredits(request(), { SSO_SERVICE: { getCareerCredits: async () => ({ ...balance, ...patch }) } } as never, 'subject');
    expect(response.status).toBe(503);
  });
  it('reports outages as unavailable rather than exhausted', async () => {
    expect((await handleGetCareerCredits(request(), {} as never, 'subject')).status).toBe(503);
  });
  it('does not call SSO for unsupported methods', async () => {
    const getCareerCredits = vi.fn();
    expect((await handleGetCareerCredits(new Request(request(), { method: 'POST' }), { SSO_SERVICE: { getCareerCredits } } as never, 'subject')).status).toBe(405);
    expect(getCareerCredits).not.toHaveBeenCalled();
  });
});
