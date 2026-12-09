/**
 * Purchased add-on entitlement read (app-DB shadow of SSO addon_purchases).
 *
 * Plan-feature gating lives in the Gen2 resolver
 * (`functions/shared/lib/subscription-access.ts`), which composes this read for
 * boolean features. FAIL-CLOSED: any query error resolves to false.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

/** Subscription statuses that count as currently-entitling. */
const ENTITLING_STATUSES = ['active', 'grace_period', 'cancelled'] as const;


/**
 * Resolve whether the user holds an active purchased ADD-ON entitlement for a
 * single `feature_key`, by reading the `user_entitlements` shadow (app DB).
 *
 * Canonical add-on state lives SSO-side (`addon_purchases`/`bundle_purchases`)
 * and is mirrored into `user_entitlements`. An entitlement counts only when its
 * `status` is one of {@link ENTITLING_STATUSES} and its expiration has not passed.
 *
 * FAIL-CLOSED: any query error (including a missing table, code `42P01`) or
 * unexpected throw resolves to `false`.
 *
 * @param supabase   App-DB service-role client (RLS-bypassing read).
 * @param userId     The authenticated user's id (JWT `sub`).
 * @param featureKey The add-on feature key to check.
 * @returns `true` only when a matching, currently-entitling add-on row exists.
 */
export async function hasActiveAddonEntitlement(
    supabase: SupabaseClient,
    userId: string,
    featureKey: string,
): Promise<boolean> {
    try {
        const nowIso = new Date().toISOString();
        const { data, error } = await supabase
            .from('user_entitlements')
            .select('id, end_date, status')
            .eq('user_id', userId)
            .eq('feature_key', featureKey)
            .in('status', ENTITLING_STATUSES as unknown as string[])
            .or(`end_date.gte.${nowIso},end_date.is.null`)
            .order('end_date', { ascending: false })
            .limit(1)
            .maybeSingle();

        if (error) {
            console.error(
                '[entitlements] user_entitlements read failed (fail-closed):',
                error.message,
            );
            return false;
        }

        return !!data;
    } catch (err) {
        console.error(
            '[entitlements] unexpected error reading user_entitlements (fail-closed):',
            err instanceof Error ? err.message : String(err),
        );
        return false;
    }
}
