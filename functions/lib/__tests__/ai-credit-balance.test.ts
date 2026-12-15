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
  const accounts = [{ account_id: 'shared', scope: 'ai_shared', granted_credits: '2', spent_credits: '0.999999999999', available_credits: '0.000000000001', reserved_credits: '1', revision: 8 },
    { account_id: 'dedicated', scope: 'feature:future.tool', granted_credits: '5', spent_credits: '0', available_credits: '5', reserved_credits: '0', revision: 2 }];
  expect(await readAiCreditBalance({ SSO_SERVICE: { getAiCreditBalance: async () => ({ ok: true, product_id: product, accounts }) } } as never, 'subject', 'wallet'))
    .toMatchObject({ accounts });
});
it('requires authoritative confirmed amounts and account revisions',async()=>{
  const account={account_id:'shared',scope:'ai_shared',granted_credits:'100',spent_credits:'2',available_credits:'91',reserved_credits:'7',revision:4};
  for(const invalid of [{...account,revision:-1},{...account,revision:undefined},{...account,account_id:''},{...account,spent_credits:'unknown'}]){
    await expect(readAiCreditBalance({SSO_SERVICE:{getAiCreditBalance:async()=>({ok:true,product_id:product,accounts:[invalid]})}} as never,'subject','wallet')).rejects.toThrow('Invalid credit balance');
  }
});
