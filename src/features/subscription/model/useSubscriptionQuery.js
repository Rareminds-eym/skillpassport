import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import { useLocation } from 'react-router-dom';

import { subscriptionExecutionService } from '@/features/subscription/api/subscriptionExecutionService';
import { queryLogger } from '@/shared/lib/debug/queryLogger';
import { isActiveOrPaused } from '@/features/subscription/lib/subscriptionHelpers';
import { queryKeys } from '@/shared/lib/queryKeys';

import { useUser } from '@/shared/model/authStore';
/**
 * React Query configuration for subscription
 */
const STALE_TIME = 2 * 60 * 1000; // 2 minutes
const CACHE_TIME = 5 * 60 * 1000; // 5 minutes

export const getSubscriptionScope = (pathname) => pathname.startsWith('/college-admin') ? 'college_admin'
  : pathname.startsWith('/school-admin') ? 'school_admin'
    : pathname.startsWith('/university-admin') ? 'university_admin'
      : pathname.startsWith('/learner') ? 'learner'
        : pathname.startsWith('/educator') ? 'educator'
          : pathname.startsWith('/recruitment') ? 'recruiter' : undefined;

export const subscriptionQueryKey = (userId, scope) => [
  ...queryKeys.subscription.data.byOrganization(userId), scope ?? 'default',
];

/**
 * Format raw subscription data from API
 */

/**
 * Compute access state from subscription data
 * Determines whether the user has platform access, why, and any warnings.
 */
export const computeAccessState = (sub) => {
  if (!sub) {
    return {
      hasAccess: false,
      accessReason: 'no_subscription',
      showWarning: false,
      warningType: null,
      warningMessage: null,
      daysUntilExpiry: null,
    };
  }

  const status = sub.status;
  const now = Date.now();
  const end = sub.endDate ? Date.parse(sub.endDate) : null;
  if (sub.lifecycleAccess !== null && sub.lifecycleAccess !== undefined) {
    const hasAccess = ['full', 'restricted', 'read_only'].includes(sub.lifecycleAccess)
      && (!sub.startDate || Date.parse(sub.startDate) <= now)
      && (!sub.licenseAssignmentId || end === null || end > now);
    const limited = hasAccess && sub.lifecycleAccess !== 'full';
    return { hasAccess, accessReason: hasAccess ? sub.lifecycleAccess : 'no_subscription',
      showWarning: limited, warningType: limited ? sub.lifecycleAccess : null,
      warningMessage: !limited ? null : sub.lifecycleAccess === 'read_only'
        ? `${sub.status === 'cancelled' ? 'Your subscription is cancelled. ' : ''}You have read-only subscription access. New subscription activities are unavailable.`
        : 'Your subscription access is restricted. Some subscription activities are unavailable.',
      daysUntilExpiry: null };
  }
  if ((sub.startDate && !(Date.parse(sub.startDate) <= now)) ||
      (end !== null && !(end + (status === 'grace_period' ? 7 * 86400000 : 0) > now))) {
    return { hasAccess: false, accessReason: 'expired', showWarning: false, daysUntilExpiry: 0 };
  }
  let accessReason = 'no_subscription';
  let hasAccess = false;
  let showWarning = false;
  let warningType = null;
  let warningMessage = null;
  let daysUntilExpiry = null;

  if (status === 'active') {
    accessReason = 'active';
    hasAccess = true;
  } else if (status === 'paused') {
    accessReason = 'paused';
    hasAccess = true;
    showWarning = true;
    warningType = 'paused';
    warningMessage = 'Your subscription is paused. Some features may be limited.';
  } else if (status === 'grace_period') {
    accessReason = 'grace_period';
    hasAccess = true;
    showWarning = true;
    warningType = 'grace_period';
    const endDate = sub.endDate;
    const daysLeft = endDate
      ? Math.ceil((new Date(endDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24))
      : null;
    warningMessage = daysLeft != null && daysLeft > 0
      ? `Your subscription is in a grace period. Renew within ${daysLeft} day${daysLeft !== 1 ? 's' : ''} to avoid losing access.`
      : 'Your subscription is in a grace period. Please renew to continue access.';
  } else if (status === 'cancelled') {
    accessReason = 'cancelled';
    const endDate = sub.endDate;
    if (endDate && new Date(endDate) >= new Date()) {
      hasAccess = true;
    }
  }

  // Check expiry warning (for active/paused)
  if (hasAccess) {
    const endDate = sub.endDate;
    if (endDate) {
      const msUntilExpiry = new Date(endDate).getTime() - Date.now();
      daysUntilExpiry = Math.ceil(msUntilExpiry / (1000 * 60 * 60 * 24));

      if (daysUntilExpiry <= 7 && daysUntilExpiry > 0 && status === 'active') {
        showWarning = true;
        warningType = 'expiring_soon';
        warningMessage = `Your subscription expires in ${daysUntilExpiry} day${daysUntilExpiry !== 1 ? 's' : ''}. Renew now to avoid interruption.`;
      }
    }
  }

  return { hasAccess, accessReason, showWarning, warningType, warningMessage, daysUntilExpiry };
};

/**
 * Map a Gen2 current-subscription read into the legacy formatted shape consumed
 * by layouts/guards (status, planName, organization fields, lifecycleAccess).
 */
const formatGen2Current = (current) => {
  if (!current) return null;
  const { state } = current;
  const toIso = (ms) => (ms == null ? null : new Date(ms).toISOString());
  const endDate = toIso(state.periodEndsAt ?? state.trialEndsAt ?? current.subscriptionEndsAt);
  return {
    planId: state.planId,
    productId: state.productId,
    revisionId: state.revisionId,
    lifecycleState: state,
    lifecycleAccess: current.access,
    isOrganizationSubscription: state.subject.kind === 'organization',
    isHybrid: current.plan?.name === 'Hybrid',
    id: state.id,
    plan: current.plan?.code ?? null,
    status: state.status,
    startDate: toIso(state.periodStartsAt),
    endDate,
    features: current.features.filter((f) => f.enabled).map((f) => f.key),
    grants: current.features,
    isFreePlan: current.plan.purchaseMode === 'free',
    autoRenew: state.renewalEnabled,
    reportedAutoRenew: state.renewalEnabled,
    nextBillingDate: endDate,
    paymentStatus: null,
    planName: current.plan?.name ?? null,
    planPrice: null,
    fullName: null,
    email: null,
    phone: null,
    billingCycle: null,
    razorpaySubscriptionId: null,
    razorpayPaymentId: null,
    razorpayOrderId: null,
    receiptUrl: null,
    cancelledAt: toIso(state.cancelledAt),
    cancellationReason: null,
    userRole: null,
    isOrganizationLicense: false,
    organizationId: state.subject.kind === 'organization' ? state.subject.id : null,
    organizationType: state.subject.kind === 'organization' ? current.audience : null,
    organizationName: null,
    organizationEmail: null,
    organizationPhone: null,
    licenseAssignmentId: null,
  };
};

/**
 * Fetch subscription data via the Gen2 execution service.
 * Returns null if no subscription exists (user should be redirected to subscription page).
 * Scope is retained only as a query-key separator; discovery returns the actor's
 * subscriptions and the first initialized one is used.
 */
const fetchSubscription = async (userId) => {
  if (!userId) return null;

  try {
    const discovery = await subscriptionExecutionService.discover();
    const row = discovery.items.find((item) => item.kind === 'initialized') ?? null;
    if (!row) return null;
    const current = await subscriptionExecutionService.current(row, discovery);
    return formatGen2Current(current);
  } catch (error) {
    // Carry the HTTP status on the thrown error so the graded
    // fail-open/fail-closed classification in SubscriptionProtectedRoute can
    // distinguish 4xx (auth — fail closed) from 5xx/network (fail open).
    const fetchError = error instanceof Error ? error : new Error('Failed to fetch subscription');
    const statusMatch = /failed \((\d{3})\)/.exec(fetchError.message);
    if (statusMatch) fetchError.status = Number(statusMatch[1]);
    throw fetchError;
  }
};

/**
 * Main hook for subscription data with React Query
 */
export const useSubscriptionQuery = (options = {}) => {
  const user = useUser();
  const { pathname } = useLocation();
  const scope = getSubscriptionScope(pathname);
  const queryClient = useQueryClient();

  // Check if the query can run
  const isQueryEnabled = !!user && options.enabled !== false;
  const queryKey = user?.id ? subscriptionQueryKey(user.id, scope) : queryKeys.subscription.data.all;

  const query = useQuery({
    queryKey,
    queryFn: () => fetchSubscription(user?.id, scope),
    enabled: isQueryEnabled,
    staleTime: STALE_TIME,
    gcTime: CACHE_TIME,
    // Re-verify on window focus / mount so an open page notices subscription
    // upgrades (e.g. after payment) silently in the background. Bounded by
    // staleTime (2 min) — no more than one background re-check per 2 minutes.
    refetchOnWindowFocus: true,
    refetchOnMount: true,
    retry: (failureCount) => {
      // ponytail: Only retry if no data exists (initial sync after login)
      // If we have data, don't retry - it's cached and fresh
      const cachedData = queryClient.getQueryData(queryKey);
      if (cachedData) return false;
      return failureCount < 3; // Max 3 retries for initial load
    },
    retryDelay: (attemptIndex) => {
      // ponytail: Exponential backoff for queue sync - 1s, 2s, 4s
      return Math.min(1000 * Math.pow(2, attemptIndex), 4000);
    },
  });

  // Log when data changes (replaces onSuccess) - dev only
  useEffect(() => {
    if (query.data) {
      queryLogger.log('📦 [React Query] Subscription cached:', query.data?.status);
    }
  }, [query.data]);

  // Log errors (replaces onError)
  useEffect(() => {
    if (query.error) {
      queryLogger.error('❌ [React Query] Subscription fetch error:', query.error);
    }
  }, [query.error]);

  // Prefetch subscription data (useful for navigation)
  const prefetchSubscription = async () => {
    if (!user?.id) return;

    await queryClient.prefetchQuery({
      queryKey,
      queryFn: () => fetchSubscription(user.id, scope),
      staleTime: STALE_TIME,
    });
  };

  // Invalidate and refetch subscription
  const refreshSubscription = async () => {
    await queryClient.invalidateQueries({
      queryKey: user?.id ? queryKeys.subscription.data.byOrganization(user.id) : queryKeys.subscription.data.all
    });
    if (!user?.id) return null;
    return queryClient.fetchQuery({ queryKey, queryFn: () => fetchSubscription(user.id, scope), staleTime: 0 });
  };

  // Clear subscription cache
  const clearSubscriptionCache = () => {
    queryClient.removeQueries({
      queryKey: queryKeys.subscription.all
    });
  };

  // Access state (from computeAccessState)
  const accessState = useMemo(
    () => computeAccessState(query.data),
    [query.data]
  );

  // Memoize expensive checks
  const hasActiveSubscription = useMemo(
    () => query.data?.status === 'active',
    [query.data?.status]
  );

  // Check if subscription has valid access (active, paused, or cancelled but not expired)
  const hasValidSubscriptionAccess = accessState.hasAccess;

  const hasActiveOrPausedSubscription = useMemo(
    () => query.data && isActiveOrPaused(query.data.status),
    [query.data]
  );

  return {
    subscriptionData: query.data,
    // loading is true if:
    // 1. The query is loading (initial fetch)
    // 2. The query is pending (not yet enabled - waiting for user)
    // 3. Query is fetching/retrying without any cached data (covers queue sync delay after login)
    // Background refetches with cached data (window focus / mount) stay silent so an
    // open page is never blocked by a full-screen loader while re-checking quota.
    loading: query.isLoading || query.isPending || !isQueryEnabled || (query.isFetching && !query.data),
    error: query.error,
    isRefetching: query.isRefetching,
    hasActiveSubscription,
    hasActiveOrPausedSubscription,
    hasValidSubscriptionAccess,
    // Access state (matches computeAccessState from subscriptionStore)
    hasAccess: accessState.hasAccess,
    accessReason: accessState.accessReason,
    showWarning: accessState.showWarning,
    warningType: accessState.warningType,
    warningMessage: accessState.warningMessage,
    daysUntilExpiry: accessState.daysUntilExpiry,
    prefetchSubscription,
    refreshSubscription,
    clearSubscriptionCache,
  };
};

/**
 * Prefetch subscription data before navigation
 * Call this when you know user will navigate to subscription pages
 */
export const prefetchSubscriptionData = (queryClient, userId) => {
  if (!userId) return;

  return queryClient.prefetchQuery({
    queryKey: queryKeys.subscription.data.byOrganization(userId),
    queryFn: () => fetchSubscription(userId),
    staleTime: STALE_TIME,
  });
};

/**
 * Hook to get subscription status without triggering fetch
 * Useful for quick checks when data might already be cached
 */
export const useSubscriptionCache = () => {
  const user = useUser();
  const queryClient = useQueryClient();

  const cachedData = queryClient.getQueryData(
    user?.id ? queryKeys.subscription.data.byOrganization(user.id) : queryKeys.subscription.data.all
  );

  return {
    subscriptionData: cachedData,
    hasActiveSubscription: cachedData?.status === 'active',
    hasActiveOrPausedSubscription: cachedData && isActiveOrPaused(cachedData.status),
    isCached: !!cachedData,
  };
};

