import type { PagesEnv } from './types';
import { SKILLPASSPORT_PRODUCT_ID } from './subscription-config';

const amount = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,12})?$/;
interface DisplayAccount { account_id: string; scope: string; granted_credits: string; spent_credits: string; available_credits: string; reserved_credits: string; revision: number }

/** One canonical display boundary; compatibility formats do not create a second balance. */
export async function readAiCreditBalance(env: PagesEnv, userId: string, view: 'wallet' | 'career') {
  const sso = env.SSO_SERVICE;
  if (view === 'career') {
    // Preserve existing one-time starter/eligible legacy transfer behavior.
    if (typeof sso?.getCareerCredits !== 'function') throw new Error('Credit service unavailable');
    const balance = await sso.getCareerCredits(userId);
    if (!balance?.ok || balance.product_id !== SKILLPASSPORT_PRODUCT_ID || balance.scope !== 'ai_shared'
      || ![balance.granted_credits, balance.spent_credits, balance.remaining_credits, balance.reserved_credits]
        .every(value => typeof value === 'string' && amount.test(value))) throw new Error('Invalid credit balance');
    return { granted_credits: balance.granted_credits, spent_credits: balance.spent_credits,
      remaining_credits: balance.remaining_credits, reserved_credits: balance.reserved_credits,
      revision: balance.revision, active_operation_id: null, has_pending_cost: balance.has_pending_cost ?? false,
      synced_at: new Date().toISOString(), fresh: true };
  }
  if (typeof sso?.getAiCreditBalance !== 'function') throw new Error('Credit service unavailable');
  const wallet = await sso.getAiCreditBalance(userId, SKILLPASSPORT_PRODUCT_ID);
  if (!wallet?.ok || wallet.product_id !== SKILLPASSPORT_PRODUCT_ID || !Array.isArray(wallet.accounts)
    || wallet.accounts.some(account => typeof account.account_id !== 'string' || !account.account_id
      || !Number.isSafeInteger(account.revision) || account.revision < 0
      || typeof account.granted_credits !== 'string' || !amount.test(account.granted_credits)
      || typeof account.spent_credits !== 'string' || !amount.test(account.spent_credits)
      || typeof account.scope !== 'string'
      || !(account.scope === 'ai_shared' || /^feature:[a-z0-9][a-z0-9._-]{0,95}$/.test(account.scope))
      || typeof account.available_credits !== 'string' || !amount.test(account.available_credits)
      || typeof account.reserved_credits !== 'string' || !amount.test(account.reserved_credits))) throw new Error('Invalid credit balance');
  return { accounts: wallet.accounts.map((account): DisplayAccount => ({ account_id: account.account_id, scope: account.scope,
    granted_credits: account.granted_credits, spent_credits: account.spent_credits,
    available_credits: account.available_credits, reserved_credits: account.reserved_credits, revision: account.revision })), facilitator_billing: 'shared' };
}
