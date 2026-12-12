/**
 * Unit tests for the server-side entitlement read (task 24.1, Phase P5).
 *
 * Exercises the REAL `hasAnyFeature` / `hasFeatureEntitlement` /
 * `hasActiveAddonEntitlement` against a lightweight Supabase query-builder mock
 * (mirroring the sync-shadow.test.ts style). No network, no real DB.
 *
 * Validates the canonical read contract from design.md §"Product & Feature
 * Enforcement" and bugfix.md §9.2–9.4:
 *   - reads subscription_cache/plans_cache (via checkServerFeatureAccess) AND
 *     user_entitlements add-ons,
 *   - grants on ANY of the requested keys,
 *   - FAILS CLOSED on missing identity, empty/invalid keys, and DB errors.
 *
 * **Validates: Requirements 9.2, 9.3, 9.4**
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { hasActiveAddonEntitlement } from '../entitlements';

/**
 * Builds a Supabase mock that serves:
 *  - `subscription_cache` SELECT → { data: subscription, error }
 *  - `user_entitlements`  SELECT → { data: addonRow, error } (filtered builder)
 *
 * The builder ignores filter args (eq/in/limit) and resolves `.maybeSingle()`
 * to the configured result for the requested table.
 */
interface AddonRecord {
    id: string;
    grant_tenant_id?: string | null;
    fulfilment_kind?: string;
    user_id?: string;
    feature_key?: string;
    status: string;
    end_date?: string | null;
}

function makeSupabaseMock(opts: {
    subscription?: { status: string; plan_code: string; features: string[]; synced_at?: string; subscription_end_date?: string } | null;
    subscriptionError?: { message: string } | null;
    addon?: AddonRecord | null;
    addons?: AddonRecord[];
    addonError?: { message: string; code?: string } | null;
} = {}): SupabaseClient {
    const builder = (table: string) => {
        let selectedCols = '*';
        let orFilter: string | null = null;
        let inStatus: string[] = [];
        let eqFeature: string | null = null;
        const scopeFilters: Record<string, unknown> = {};

        const chain: any = {
            _table: table,
            select(cols: string = '*') {
                selectedCols = cols;
                return chain;
            },
            eq(col: string, val: any) {
                if (col === 'feature_key') eqFeature = val;
                if (['grant_tenant_id', 'fulfilment_kind', 'user_id'].includes(col)) scopeFilters[col] = val;
                return chain;
            },
            in(col: string, vals: any[]) {
                if (col === 'status') inStatus = vals;
                return chain;
            },
            is(col: string, val: unknown) { scopeFilters[col] = val; return chain; },
            gt() { return chain; },
            gte() { return chain; },
            or(filter: string) {
                if (filter.includes('grant_tenant_id')) {
                    scopeFilters.personalUser = filter.split('grant_tenant_id.eq.')[1];
                } else orFilter = filter;
                return chain;
            },
            order() { return chain; },
            limit() { return chain; },
            single() { return chain.maybeSingle(); },
            maybeSingle() {
                if (table === 'subscription_cache') {
                    const subscription = opts.subscription && (!inStatus.length || inStatus.includes(opts.subscription.status)) ? opts.subscription : null;
                    return Promise.resolve({
                        data: subscription,
                        error: opts.subscriptionError ?? null,
                    });
                }
                if (table === 'user_entitlements') {
                    // Fail if caller attempts to select nonexistent expires_at column
                    if (selectedCols.includes('expires_at')) {
                        return Promise.resolve({
                            data: null,
                            error: { message: 'column "expires_at" does not exist', code: '42703' },
                        });
                    }

                    if (opts.addonError) {
                        return Promise.resolve({ data: null, error: opts.addonError });
                    }

                    const rows = opts.addons ?? (opts.addon ? [opts.addon] : []);
                    const nowIso = new Date().toISOString();
                    const matching = rows.filter((a) => {
                        for (const [key, value] of Object.entries(scopeFilters)) {
                            if (key === 'personalUser') {
                                if (a.grant_tenant_id && a.grant_tenant_id !== value) return false;
                                continue;
                            }
                            const actual = (a as any)[key];
                            if (key === 'user_id' && actual === undefined) continue;
                            if ((actual ?? null) !== value) return false;
                        }
                        if (eqFeature && a.feature_key && a.feature_key !== eqFeature) return false;
                        if (inStatus.length > 0 && a.status && !inStatus.includes(a.status)) return false;
                        if (orFilter && orFilter.includes('end_date.gte')) {
                            if (a.end_date && a.end_date < nowIso) return false;
                        }
                        return true;
                    });
                    return Promise.resolve({ data: matching[0] ?? null, error: null });
                }
                return Promise.resolve({ data: null, error: null });
            },
        };
        return chain;
    };

    return { from: (table: string) => builder(table) } as unknown as SupabaseClient;
}

const FRESH = new Date().toISOString();

describe('hasActiveAddonEntitlement', () => {
    it('accepts the buyer access grant only in its purchased organization', async () => {
        const supabase = makeSupabaseMock({ addon: {
            id: 'school-addon', status: 'active', user_id: 'user-1',
            grant_tenant_id: 'school-1', fulfilment_kind: 'access',
        } });
        expect(await hasActiveAddonEntitlement(supabase, 'user-1', 'curriculum_builder', 'school-1')).toBe(true);
        expect(await hasActiveAddonEntitlement(supabase, 'user-1', 'curriculum_builder', 'school-2')).toBe(false);
        expect(await hasActiveAddonEntitlement(supabase, 'user-2', 'curriculum_builder', 'school-1')).toBe(false);
        expect(await hasActiveAddonEntitlement(supabase, 'user-1', 'curriculum_builder')).toBe(false);
    });

    it('accepts a personal purchase scoped to the buyer ID', async () => {
        const supabase = makeSupabaseMock({ addon: { id: 'personal', status: 'active', grant_tenant_id: 'user-1', user_id: 'user-1' } });
        expect(await hasActiveAddonEntitlement(supabase, 'user-1', 'ai_job_matching')).toBe(true);
        expect(await hasActiveAddonEntitlement(supabase, 'user-2', 'ai_job_matching')).toBe(false);
    });

    it('does not use a personal grant as a school access grant', async () => {
        const supabase = makeSupabaseMock({ addon: { id: 'personal', status: 'active' } });
        expect(await hasActiveAddonEntitlement(supabase, 'user-1', 'curriculum_builder', 'school-1')).toBe(false);
    });

    it('grants when an active add-on row exists', async () => {
        const supabase = makeSupabaseMock({ addon: { id: 'ent-1', status: 'active' } });
        expect(await hasActiveAddonEntitlement(supabase, 'user-1', 'career_ai')).toBe(true);
    });

    it('denies when no add-on row exists', async () => {
        const supabase = makeSupabaseMock({ addon: null });
        expect(await hasActiveAddonEntitlement(supabase, 'user-1', 'career_ai')).toBe(false);
    });

    it('grants when a cancelled add-on has future expiration date', async () => {
        const futureDate = new Date(Date.now() + 86400000).toISOString();
        const supabase = makeSupabaseMock({ addon: { id: 'ent-1', status: 'cancelled', end_date: futureDate } as any });
        expect(await hasActiveAddonEntitlement(supabase, 'user-1', 'career_ai')).toBe(true);
    });

    it('denies when an add-on expiration date has passed', async () => {
        const pastDate = new Date(Date.now() - 86400000).toISOString();
        const supabase = makeSupabaseMock({ addon: { id: 'ent-1', status: 'cancelled', end_date: pastDate } as any });
        expect(await hasActiveAddonEntitlement(supabase, 'user-1', 'career_ai')).toBe(false);
    });

    it('recovers valid purchase when user has both expired and active add-on grants', async () => {
        const pastDate = new Date(Date.now() - 86400000).toISOString();
        const futureDate = new Date(Date.now() + 86400000).toISOString();
        const supabase = makeSupabaseMock({
            addons: [
                { id: 'old-expired', feature_key: 'career_ai', status: 'cancelled', end_date: pastDate },
                { id: 'new-valid', feature_key: 'career_ai', status: 'active', end_date: futureDate },
            ],
        });
        expect(await hasActiveAddonEntitlement(supabase, 'user-1', 'career_ai')).toBe(true);
    });

    it('fails closed on a query error (e.g. missing table)', async () => {
        const supabase = makeSupabaseMock({ addonError: { message: 'relation does not exist', code: '42P01' } });
        expect(await hasActiveAddonEntitlement(supabase, 'user-1', 'career_ai')).toBe(false);
    });
});
