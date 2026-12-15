import {expect,it} from 'vitest';
import {confirmedCredits,creditDisplay,formatCredits,latestWallet,walletResponseSchema,type CreditAccount} from '@/features/ai-tutor/model/creditBalance';
const account:CreditAccount={account_id:'account',scope:'ai_shared',granted_credits:'100',spent_credits:'2',reserved_credits:'7',available_credits:'91',revision:4};
it('bases remaining credits on confirmed spend, never subtracting holds twice',()=>{
  expect(confirmedCredits(account)).toBe('98');
  expect(confirmedCredits({...account,reserved_credits:'0',available_credits:'98'})).toBe('98');
  expect(confirmedCredits({...account,spent_credits:'3',available_credits:'97',reserved_credits:'0'})).toBe('97');
});
it('keeps exact decimal arithmetic even for large balances and tiny charges',()=>{
  expect(confirmedCredits({...account,granted_credits:'999999999999.999999999999',spent_credits:'999999999999.999999999998'})).toBe('0.000000000001');
  expect(formatCredits('0.000000000001')).toBe('<0.01');expect(formatCredits('97.999999999999')).toBe('97.99');expect(formatCredits('100.000000000000')).toBe('100');
});
it('pins revisions per account while accepting new grants and new account identities',()=>{
  const old={accounts:[account],facilitator_billing:'shared' as const};
  expect(latestWallet(old,{...old,accounts:[{...account,spent_credits:'1',revision:3}]}).accounts[0]).toEqual(account);
  expect(latestWallet(old,{...old,accounts:[{...account,granted_credits:'200',revision:5}]}).accounts[0]?.granted_credits).toBe('200');
  expect(latestWallet(old,{...old,accounts:[{...account,account_id:'replacement',revision:1}]}).accounts[0]?.account_id).toBe('replacement');
});
it('requires confirmed balance fields and rejects malformed money/revisions',()=>{
  for(const invalid of [{...account,granted_credits:'-1'},{...account,spent_credits:NaN},{...account,revision:-1},{scope:'ai_shared',available_credits:'91',reserved_credits:'7'}]){
    expect(()=>walletResponseSchema.parse({success:true,data:{accounts:[invalid],facilitator_billing:'shared'}})).toThrow();
  }
});

it('keeps displayed remaining plus used equal to the rounded allocation',()=>{
  expect(creditDisplay({...account,spent_credits:'3.946868599600'})).toEqual({remaining:'96.05',used:'3.95'});
  expect(creditDisplay({...account,spent_credits:'0.000000000001'})).toEqual({remaining:'99.99',used:'0.01'});
  expect(creditDisplay({...account,spent_credits:'100'})).toEqual({remaining:'0',used:'100'});
  expect(creditDisplay({...account,granted_credits:'100.125',spent_credits:'3.946868599600'})).toEqual({remaining:'96.17',used:'3.96'});
});
