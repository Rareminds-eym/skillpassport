/**
 * useFeatureGate Hook — UX-ONLY AFFORDANCE (NOT a security boundary).
 *
 * Custom hook for checking feature access based on subscription plan and add-on
 * entitlements. It provides a unified interface for feature gating across the
 * application so components can render the right affordance (enable/disable a
 * control, show an upgrade prompt via `showUpgradePrompt`, etc.).
 *
 * This hook (and its in-memory `accessCache`) is for PRESENTATION ONLY and MUST
 * NEVER be treated as a security boundary:
 *   - The values returned (`hasAccess`, `accessSource`, `requiredAddOn`,
 *     `canUpgrade`) are UI hints. Bypassing them client-side cannot grant
 *     access to gated data or operations.
 *   - The AUTHORITATIVE entitlement gate is the Cloudflare Function serving the
 *     request — `requireFeatureAccess(featureKey, handler)` → `entitlementCheck`
 *     (see `functions/lib/auth.ts` / `functions/lib/entitlements.ts`), which
 *     verifies entitlement server-side behind the verified JWT against the
 *     SSO-synced shadow caches.
 *   - This hook SHALL NOT be the sole gate for protected functionality
 *     (bug §9.2/§9.3, requirement E9.3).
 *
 * The Gen2 discovery/current grant read below is also advisory/UX: it informs
 * the prompt the user sees, not the access decision the server makes. Purchased
 * legacy add-on entitlements (subscriptionStore sync check) still grant access
 * for features bought as add-ons, exactly as before.
 *
 * KNOWN GAP (tracked, not introduced here): the server guard is implemented
 * (task 24.1) but applying it to LIVE handlers is deferred (task 24.2) until the
 * entitlement shadow caches are broadly populated. See the deferral note in
 * `functions/lib/auth.ts`.
 */

import addOnCatalogService from '../api/addOnCatalogService';
import { subscriptionExecutionService } from '../api/subscriptionExecutionService';
import { createFeatureAccessErrorLog, logError } from '@/shared/lib/error-logging';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useUserEntitlements } from '@/features/subscription/model/subscriptionStore';
import { useSubscriptionQuery } from '@/features/subscription/model/useSubscriptionQuery';
import { useUser } from '@/shared/model/authStore';
// Cache for feature access checks
const accessCache = new Map();
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

const clearExpiredCache = () => {
  const now = Date.now();
  for (const [key, value] of accessCache.entries()) {
    if (now - value.timestamp > CACHE_TTL) {
      accessCache.delete(key);
    }
  }
};

accessCache.clear();

export function useFeatureGate(featureKey) {
  const user = useUser();
  const { activeEntitlements, hasAddOnAccessSync, fetchUserEntitlements } = useUserEntitlements();
  const { subscriptionData: subscription } = useSubscriptionQuery();

  const [isLoading, setIsLoading] = useState(true);
  const [hasAccess, setHasAccess] = useState(false);
  const [accessSource, setAccessSource] = useState(null);
  const [requiredAddOn, setRequiredAddOn] = useState(null);
  const [error, setError] = useState(null);

  const requestSequence = useRef(0);
  const userId = user?.id;
  const [entitlementsLoadedFor, setEntitlementsLoadedFor] = useState(null);
  useEffect(() => {
    let cancelled = false;
    if (userId) {
      void fetchUserEntitlements(userId).then(() => {
        if (!cancelled) setEntitlementsLoadedFor(userId);
      });
    }
    return () => { cancelled = true; };
  }, [userId, fetchUserEntitlements]);

  // Get actual plan code from subscription
  const planCode = subscription?.plan || subscription?.plan_type || 'unknown';
  const contextKey = JSON.stringify([subscription, activeEntitlements]);
  const cacheKey = JSON.stringify([userId, user?.orgId, featureKey, contextKey]);

  const checkAccess = useCallback(async () => {
    const sequence = ++requestSequence.current;
    setError(null);
    if (!featureKey) {
      setIsLoading(false);
      setHasAccess(false);
      setAccessSource(null);
      setRequiredAddOn(null);
      return;
    }


    if (userId && entitlementsLoadedFor !== userId) {
      setIsLoading(true);
      return;
    }

    try {
      clearExpiredCache();

      const cached = accessCache.get(cacheKey);

      if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
        setHasAccess(cached.hasAccess);
        setAccessSource(cached.accessSource);
        setRequiredAddOn(cached.requiredAddOn);
        setIsLoading(false);
        return;
      }

      setIsLoading(true);

      const entitlement = activeEntitlements?.find(e => e.feature_key === featureKey
        && (!e.grant_tenant_id || e.grant_tenant_id === userId || e.grant_tenant_id === user?.orgId)
        && (!e.end_date || new Date(e.end_date).getTime() >= Date.now()));
      if (entitlement && hasAddOnAccessSync && hasAddOnAccessSync(featureKey)) {
        const source = entitlement?.bundle_id ? 'bundle' : 'addon';

        setHasAccess(true);
        setAccessSource(source);
        setRequiredAddOn(null);

        accessCache.set(cacheKey, {
          hasAccess: true,
          accessSource: source,
          requiredAddOn: null,
          timestamp: Date.now()
        });

        setIsLoading(false);
        return;
      }

      let access = false;
      let source = null;

      if (userId) {
        const discovery = await subscriptionExecutionService.discover();
        if (sequence !== requestSequence.current) return;
        const row = discovery.items.find(item => item.kind === 'initialized') ?? null;
        if (row) {
          const current = await subscriptionExecutionService.current(row, discovery);
          if (sequence !== requestSequence.current) return;
          const grant = (current.features || []).find(g => g.key === featureKey);
          access = grant?.enabled === true;
          source = access ? 'plan' : null;
        }
      }

      setHasAccess(access);
      setAccessSource(source);

      // Only query add-on catalog if the user does NOT already have plan access AND is authenticated
      let fetchedAddOn = null;
      if (!access && userId) {
        try {
          const addOnResult = await addOnCatalogService.getAddOnByFeatureKey(featureKey);
          if (sequence !== requestSequence.current) return;
          if (addOnResult.success && addOnResult.data) {
            fetchedAddOn = addOnResult.data;
          }
        } catch {
          // No add-on pack exists for this feature (core plan capability)
        }
      }

      if (sequence !== requestSequence.current) return;
      setRequiredAddOn(fetchedAddOn);

      accessCache.set(cacheKey, {
        hasAccess: access,
        accessSource: source,
        requiredAddOn: fetchedAddOn,
        timestamp: Date.now()
      });
    } catch (err) {
      if (sequence !== requestSequence.current) return;
      setAccessSource(null);
      setRequiredAddOn(null);
      setError(err.message);
      setHasAccess(false);

      // Log feature access error
      if (userId) {
        const errorLog = createFeatureAccessErrorLog(
          userId,
          featureKey,
          planCode,
          err.message || 'Unexpected error during feature access check',
          err instanceof Error ? err : undefined
        );
        logError(errorLog);
      }

      // Default to denying access on error
      console.error('[FeatureGate] Error checking feature access:', err);
    } finally {
      if (sequence === requestSequence.current) setIsLoading(false);
    }
  }, [featureKey, userId, hasAddOnAccessSync, activeEntitlements, planCode, cacheKey, entitlementsLoadedFor, user?.orgId]);

  useEffect(() => {
    void checkAccess();
    return () => { requestSequence.current++; };
  }, [checkAccess]);

  const invalidateCache = useCallback(() => {
    accessCache.delete(cacheKey);
    return checkAccess();
  }, [cacheKey, checkAccess]);

  const showUpgradePrompt = useCallback(() => {
    if (requiredAddOn) {
      const event = new CustomEvent('showUpgradePrompt', {
        detail: { featureKey, addOn: requiredAddOn }
      });
      window.dispatchEvent(event);
    }
  }, [featureKey, requiredAddOn]);

  return useMemo(() => ({
    hasAccess,
    isLoading,
    accessSource,
    requiredAddOn,
    error,
    showUpgradePrompt,
    invalidateCache,
    canUpgrade: !hasAccess && !!requiredAddOn,
    upgradePrice: requiredAddOn ? {
      monthly: requiredAddOn.addon_price_monthly,
      annual: requiredAddOn.addon_price_annual
    } : null
  }), [hasAccess, isLoading, accessSource, requiredAddOn, error, showUpgradePrompt, invalidateCache]);
}

export function useMultipleFeatureGates(featureKeys) {
  const [results, setResults] = useState({});
  const [isLoading, setIsLoading] = useState(true);
  const user = useUser();
  const { hasAddOnAccessSync, activeEntitlements } = useUserEntitlements();
  const userId = user?.id;

  useEffect(() => {
    const checkAllFeatures = async () => {
      if (!featureKeys || featureKeys.length === 0) {
        setIsLoading(false);
        return;
      }

      setIsLoading(true);
      const newResults = {};
      let grants = null;

      for (const featureKey of featureKeys) {
        if (hasAddOnAccessSync && hasAddOnAccessSync(featureKey)) {
          const entitlement = activeEntitlements?.find(e => e.feature_key === featureKey);
          newResults[featureKey] = {
            hasAccess: true,
            accessSource: entitlement?.bundle_id ? 'bundle' : 'addon'
          };
          continue;
        }

        if (userId) {
          if (grants === null) {
            const discovery = await subscriptionExecutionService.discover();
            const row = discovery.items.find(item => item.kind === 'initialized') ?? null;
            grants = row ? (await subscriptionExecutionService.current(row, discovery)).features || [] : [];
          }
          const grant = grants.find(g => g.key === featureKey);
          newResults[featureKey] = grant?.enabled === true
            ? { hasAccess: true, accessSource: 'plan' }
            : { hasAccess: false, accessSource: null };
        } else {
          newResults[featureKey] = { hasAccess: false, accessSource: null };
        }
      }

      setResults(newResults);
      setIsLoading(false);
    };

    checkAllFeatures();
  }, [featureKeys, userId, hasAddOnAccessSync, activeEntitlements]);

  return { results, isLoading };
}

export function clearFeatureAccessCache() {
  accessCache.clear();
}

export default useFeatureGate;
