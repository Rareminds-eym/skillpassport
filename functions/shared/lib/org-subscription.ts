import type { SupabaseClient } from '@supabase/supabase-js';

export class ApplicationProfilePending extends Error {
  constructor() { super('Application profile is still being synchronized'); }
}

export async function checked<T>(query: PromiseLike<{ data: T | null; error: unknown }>): Promise<T | null> {
  const { data, error } = await query;
  if (error) throw new Error('Unable to verify subscription data');
  return data;
}

interface Profile { metadata?: Record<string, unknown> }

/** App-owned onboarding state; finishing signup does not select a subscription. */
export async function completePlanSelection(
  supabase: SupabaseClient,
  userId: string,
  planId?: string,
  activationCheck?: () => Promise<boolean>,
): Promise<void> {
  if (planId && activationCheck) {
    const activated = await activationCheck();
    if (!activated) throw new Error('Subscription activation is still being synchronized');
  }
  const profile = await checked<Profile>(supabase.from('users').select('metadata').eq('id', userId).maybeSingle());
  if (!profile) throw new Error('Application profile is not ready');
  if (profile.metadata?.subscription_selection_required !== true) return;
  await checked(supabase.from('users').update({ metadata: { ...profile.metadata, subscription_selection_required: false } }).eq('id', userId).select('id').single());
}
