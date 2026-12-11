import { expect, it, vi } from 'vitest';
import { readAiCreditBalance } from '../ai-credit-balance';
const product = '912d5049-e195-46e9-a319-49e3502bf7e7';
it('reads an unallocated wallet without granting or using the Career initializer', async () => {
  const getCareerCredits = vi.fn(); const getAiCreditBalance = vi.fn(async () => ({ ok: true, product_id: product, accounts: [] }));
  expect(await readAiCreditBalance({ SSO_SERVICE: { getAiCreditBalance, getCareerCredits } } as never, 'subject', 'wallet'))
    .toEqual({ accounts: [], facilitator_billing: 'shared' });
  expect(getAiCreditBalance).toHaveBeenCalledWith('subject', product);
  expect(getCareerCredits).not.toHaveBeenCalled();
});
it('rejects a different product or invalid scope rather than displaying its balance', async () => {
  for (const value of [{ ok: true, product_id: 'wrong', accounts: [] },
    { ok: true, product_id: product, accounts: [{ scope: 'career_ai', available_credits: '30', reserved_credits: '0' }] }]) {
    await expect(readAiCreditBalance({ SSO_SERVICE: { getAiCreditBalance: async () => value } } as never, 'subject', 'wallet')).rejects.toThrow();
  }
});
it('keeps dedicated and shared decimal strings distinct', async () => {
  const accounts = [{ scope: 'ai_shared', available_credits: '0.000000000001', reserved_credits: '1' },
    { scope: 'feature:future.tool', available_credits: '5', reserved_credits: '0' }];
  expect(await readAiCreditBalance({ SSO_SERVICE: { getAiCreditBalance: async () => ({ ok: true, product_id: product, accounts }) } } as never, 'subject', 'wallet'))
    .toMatchObject({ accounts });
});
