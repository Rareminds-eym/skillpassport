import { beforeEach, expect, it, vi } from 'vitest';
import { handleTutorCredits } from '../credits';
import { SKILLPASSPORT_PRODUCT_ID } from '../../../../lib/subscription-config';

vi.mock('../../../../lib/auth', () => ({ getContextUser: (context: any) => ({ id: context.data.user.sub }) }));
const getAiCreditBalance = vi.fn();
const snapshot = () => ({ ok: true, product_id: SKILLPASSPORT_PRODUCT_ID,
  accounts: [{ account_id: 'shared-account', scope: 'ai_shared', granted_credits: '30', spent_credits: '0', available_credits: '30.000000000000', reserved_credits: '0.000000000000', revision: 1 }] });
function context(method = 'GET') {
  return { request: new Request('https://app.test/api/ai-tutor/credits?userId=other-user&productId=other-product', { method }),
    env: { SSO_SERVICE: { getAiCreditBalance } as never }, data: { user: { sub: 'authenticated-user' } } } as Parameters<typeof handleTutorCredits>[0];
}
beforeEach(() => { vi.clearAllMocks(); getAiCreditBalance.mockResolvedValue(snapshot()); });
it('reads only the authenticated subject and fixed product, with no browser-controlled grant', async () => {
  const response = await handleTutorCredits(context());
  expect(getAiCreditBalance).toHaveBeenCalledExactlyOnceWith('authenticated-user', SKILLPASSPORT_PRODUCT_ID);
  expect(response.headers.get('Cache-Control')).toContain('no-store');
  expect(await response.json()).toMatchObject({ success: true, data: { accounts: snapshot().accounts, facilitator_billing: 'shared' } });
});
it.each(['outage', 'legacy', 'wrong-product', 'invalid-amount'])('reports %s as unavailable rather than zero credits', async mode => {
  if (mode === 'outage') getAiCreditBalance.mockRejectedValue(new Error('private database details'));
  if (mode === 'legacy') getAiCreditBalance.mockResolvedValue({ ok: false, error: 'LEGACY_MIGRATION_REQUIRED' });
  if (mode === 'wrong-product') getAiCreditBalance.mockResolvedValue({ ...snapshot(), product_id: 'other-product' });
  if (mode === 'invalid-amount') getAiCreditBalance.mockResolvedValue({ ...snapshot(), accounts: [{ scope: 'ai_shared', available_credits: '-1', reserved_credits: '0' }] });
  const response = await handleTutorCredits(context());
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain('private database');
});
it('rejects mutation methods without calling SSO', async () => {
  expect((await handleTutorCredits(context('POST'))).status).toBe(405);
  expect(getAiCreditBalance).not.toHaveBeenCalled();
});

it('returns an unallocated snapshot without initializing or moving credits', async () => {
  getAiCreditBalance.mockResolvedValue({ ...snapshot(), accounts: [] });
  const response = await handleTutorCredits(context());
  expect(await response.json()).toMatchObject({ success: true, data: { accounts: [] } });
});
