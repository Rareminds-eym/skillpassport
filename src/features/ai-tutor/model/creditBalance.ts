import { z } from 'zod';

const decimal = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,12})?$/;
const accountSchema = z.object({account_id:z.string().min(1),scope:z.string(),
  granted_credits:z.string().regex(decimal),spent_credits:z.string().regex(decimal),
  available_credits:z.string().regex(decimal),reserved_credits:z.string().regex(decimal),
  revision:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)});
export const walletResponseSchema=z.object({success:z.literal(true),data:z.object({accounts:z.array(accountSchema),facilitator_billing:z.literal('shared')})});
export type CreditWallet=z.infer<typeof walletResponseSchema>['data'];
export type CreditAccount=z.infer<typeof accountSchema>;
const scale=10n**12n;
const units=(value:string)=>{const [whole,fraction='']=value.split('.');return BigInt(whole!)*scale+BigInt(fraction.padEnd(12,'0'));};
const decimalString=(value:bigint)=>`${value/scale}.${String(value%scale).padStart(12,'0')}`.replace(/0+$/,'').replace(/\.$/,'');

/** Confirmed balance includes held funds; available-to-spend remains separate. */
export function confirmedCredits(account:CreditAccount):string {
  const remaining=units(account.granted_credits)-units(account.spent_credits);
  return decimalString(remaining>0n?remaining:0n);
}

/** Compact, conservative presentation; exact decimal values remain in details. */
export function formatCredits(value:string):string {
  const exact=units(value);
  if(exact>0n&&exact<scale/100n)return '<0.01';
  return decimalString(exact/(scale/100n)*(scale/100n));
}

/** Round the total once and derive used from displayed remaining, preserving the sum. */
export function creditDisplay(account:CreditAccount):{remaining:string;used:string} {
  const cent=scale/100n;
  const total=(units(account.granted_credits)+cent/2n)/cent;
  const remaining=units(confirmedCredits(account))/cent;
  const used=total>remaining?total-remaining:0n;
  return {remaining:decimalString(remaining*cent),used:decimalString(used*cent)};
}

/** Accept top-ups/refunds, but never regress the same account's server revision. */
export function latestWallet(previous:CreditWallet|undefined,incoming:CreditWallet):CreditWallet {
  if(!previous)return incoming;
  return {...incoming,accounts:incoming.accounts.map(account=>{
    const old=previous.accounts.find(item=>item.account_id===account.account_id);
    return old&&old.revision>account.revision?old:account;
  })};
}
