/**
 * SubscriptionProtectedRoute
 * 
 * Industrial-grade route guard that protects routes requiring active subscription.
 * Combines authentication check + role check + subscription access check.
 * 
 * Features:
 * - State machine for predictable state transitions
 * - Retry logic with exponential backoff
 * - Post-payment navigation handling with cache synchronization
 * - Comprehensive error handling and recovery
 * - Debug logging for troubleshooting
 * - Safety timeouts to prevent infinite loading
 * 
 * Usage:
 * <SubscriptionProtectedRoute 
 *   allowedRoles={['learner', 'learner']}
 *   requireSubscription={true}
 * >
 *   <LearnerLayout />
 * </SubscriptionProtectedRoute>
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import Loader from '@/shared/ui/Loader';
import SubscriptionBanner from './SubscriptionBanner';

import { useSubscriptionQuery } from '@/features/subscription/model/useSubscriptionQuery';
import { ACCESS_REASONS } from '@/features/subscription/model/subscriptionStore';
import { resolveGuardRole } from '@/features/subscription/lib/guardRole';
import { useUser, useIsAuthenticated, useAuthLoading, useUserRole } from '@/shared/model/authStore';
// ============================================================================
// CONSTANTS
// ============================================================================

const DEBUG = import.meta.env.DEV || localStorage.getItem('DEBUG_SUBSCRIPTION') === 'true';

/** Route guard states */
const GUARD_STATES = {
  INITIALIZING: 'initializing',
  CHECKING_AUTH: 'checking_auth',
  CHECKING_ROLE: 'checking_role',
  CHECKING_SUBSCRIPTION: 'checking_subscription',
  POST_PAYMENT_SYNC: 'post_payment_sync',
  ACCESS_GRANTED: 'access_granted',
  ACCESS_DENIED: 'access_denied',
  ERROR: 'error',
};

/** Configuration */
const CONFIG = {
  POST_PAYMENT_MAX_RETRIES: 3,
  POST_PAYMENT_RETRY_DELAY_MS: 1000,
  POST_PAYMENT_TIMEOUT_MS: 10000,
  SUBSCRIPTION_CHECK_TIMEOUT_MS: 15000,
};

/** User type mapping from URL path */
const PATH_TO_USER_TYPE = {
  '/learner': 'learner',
  '/recruitment': 'recruiter',
  '/educator': 'educator',
  '/college-admin': 'college_admin',
  '/school-admin': 'school_admin',
  '/university-admin': 'university_admin',
};

// ============================================================================
// UTILITIES
// ============================================================================

/**
 * Debug logger that only logs in development or when DEBUG flag is set
 */
const log = {
  info: (...args) => DEBUG && console.log('[SubscriptionGuard]', ...args),
  warn: (...args) => DEBUG && console.warn('[SubscriptionGuard]', ...args),
  error: (...args) => console.error('[SubscriptionGuard]', ...args),
  state: (state, data = {}) => DEBUG && console.log('[SubscriptionGuard] State:', state, data),
};

/**
 * Get the user type for subscription plans based on current URL path
 */
function getUserTypeFromPath(pathname) {
  for (const [prefix, userType] of Object.entries(PATH_TO_USER_TYPE)) {
    if (pathname.startsWith(prefix)) {
      return userType;
    }
  }
  return null;
}

/**
 * Sleep utility for retry delays
 */
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Retry with exponential backoff
 */
async function retryWithBackoff(fn, maxRetries, baseDelayMs, onRetry) {
  let lastError;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt < maxRetries - 1) {
        const delay = baseDelayMs * Math.pow(2, attempt);
        onRetry?.(attempt + 1, delay, error);
        await sleep(delay);
      }
    }
  }

  throw lastError;
}

// ============================================================================
// CUSTOM HOOK: usePostPaymentSync
// ============================================================================

/**
 * Hook to handle post-payment subscription synchronization
 * Ensures subscription cache is refreshed before allowing access
 */
function usePostPaymentSync(isPostPayment, hasAccess, refreshSubscription) {
  const [syncState, setSyncState] = useState({
    status: 'idle', // 'idle' | 'syncing' | 'synced' | 'failed'
    attempts: 0,
    error: null,
  });

  const syncStartedRef = useRef(false);
  const timeoutRef = useRef(null);
  const mountedRef = useRef(true);

  // Cleanup on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
    };
  }, []);

  // Perform sync when coming from payment
  useEffect(() => {
    // Skip if not post-payment, already has access, or already started sync
    if (!isPostPayment || hasAccess || syncStartedRef.current) {
      return;
    }

    syncStartedRef.current = true;
    setSyncState({ status: 'syncing', attempts: 0, error: null });
    log.info('Post-payment sync started');

    // Set overall timeout
    timeoutRef.current = setTimeout(() => {
      if (mountedRef.current) {
        log.warn('Post-payment sync timeout reached');
        setSyncState(prev => prev.status !== 'syncing' ? prev : ({
          ...prev,
          status: 'failed',
          error: new Error('Sync timeout'),
        }));
      }
    }, CONFIG.POST_PAYMENT_TIMEOUT_MS);

    // Perform sync with retries
    retryWithBackoff(
      async () => {
        const subscription = await refreshSubscription();
        if (!subscription) throw new Error('Subscription activation is still pending');
        // Small delay to ensure React Query cache is updated
        await sleep(100);
      },
      CONFIG.POST_PAYMENT_MAX_RETRIES,
      CONFIG.POST_PAYMENT_RETRY_DELAY_MS,
      (attempt, delay, error) => {
        log.warn(`Post-payment sync retry ${attempt}/${CONFIG.POST_PAYMENT_MAX_RETRIES} after ${delay}ms`, error);
        if (mountedRef.current) {
          setSyncState(prev => ({ ...prev, attempts: attempt }));
        }
      }
    )
      .then(() => {
        if (mountedRef.current) {
          log.info('Post-payment sync completed successfully');
          setSyncState({ status: 'synced', attempts: 0, error: null });
        }
      })
      .catch((error) => {
        if (mountedRef.current) {
          log.error('Post-payment sync failed after all retries', error);
          setSyncState({ status: 'failed', attempts: CONFIG.POST_PAYMENT_MAX_RETRIES, error });
        }
      })
      .finally(() => {
        if (timeoutRef.current) {
          clearTimeout(timeoutRef.current);
        }
      });
  }, [isPostPayment, hasAccess, refreshSubscription, syncState.status]);

  // Reset sync state when hasAccess becomes true
  useEffect(() => {
    if (hasAccess && syncState.status === 'syncing') {
      log.info('Access granted during sync, marking as synced');
      setSyncState({ status: 'synced', attempts: 0, error: null });
    }
  }, [hasAccess, syncState.status]);

  return {
    isSyncing: syncState.status === 'syncing' || (syncState.status === 'idle' && isPostPayment && !hasAccess),
    isSynced: syncState.status === 'synced' || syncState.status === 'idle',
    syncFailed: syncState.status === 'failed',
    syncAttempts: syncState.attempts,
    syncError: syncState.error,
  };
}

// ============================================================================
// CUSTOM HOOK: useGuardState
// ============================================================================

/**
 * Hook to manage the route guard state machine
 */
function useGuardState({
  authLoading,
  isAuthenticated,
  role,
  allowedRoles,
  requireSubscription,
  subscriptionLoading,
  hasAccess,
  isRefetching,
  subscriptionError,
  isPostPayment,
  postPaymentSync,
}) {
  const [state, setState] = useState(GUARD_STATES.INITIALIZING);
  const prevStateRef = useRef(state);

  // Compute the current state based on all inputs
  const computedState = useMemo(() => {
    // Step 1: Auth loading
    if (authLoading) {
      log.info('Step 1: authLoading=true → CHECKING_AUTH');
      return GUARD_STATES.CHECKING_AUTH;
    }

    // Step 2: Not authenticated
    if (!isAuthenticated) {
      log.info('Step 2: isAuthenticated=false → ACCESS_DENIED');
      return GUARD_STATES.ACCESS_DENIED;
    }

    // A different administrator role does not authorize this dashboard.
    if (allowedRoles.length > 0 && !allowedRoles.includes(role)) {
      return GUARD_STATES.ACCESS_DENIED;
    }

    // Step 4: Subscription not required
    if (!requireSubscription) {
      log.info('Step 4: requireSubscription=false → ACCESS_GRANTED');
      return GUARD_STATES.ACCESS_GRANTED;
    }

    // Step 5: Post-payment sync in progress
    if (isPostPayment && postPaymentSync.isSyncing) {
      log.info('Step 5: Post-payment syncing → POST_PAYMENT_SYNC');
      return GUARD_STATES.POST_PAYMENT_SYNC;
    }

    // Step 6: Subscription loading or refetching
    if (subscriptionLoading || (!hasAccess && isRefetching)) {
      log.info('Step 6: subscriptionLoading=', subscriptionLoading, 'isRefetching=', isRefetching, '→ CHECKING_SUBSCRIPTION');
      return GUARD_STATES.CHECKING_SUBSCRIPTION;
    }

    // Step 7: Verification errors require retry, never dashboard access.
    if (subscriptionError) {
      log.info('Step 7: subscriptionError → ERROR');
      return GUARD_STATES.ERROR;
    }

    // Step 8: Check access
    if (hasAccess) {
      log.info('Step 8: hasAccess=true → ACCESS_GRANTED');
      return GUARD_STATES.ACCESS_GRANTED;
    }

    // Step 9: A payment-navigation flag cannot substitute for verified activation.
    if (isPostPayment && postPaymentSync.syncFailed) {
      return GUARD_STATES.ERROR;
    }

    log.info('Step 10: Fallback → ACCESS_DENIED', {
      hasAccess, subscriptionLoading, isRefetching, accessReason: subscriptionError?.message,
      isPostPayment, postPaymentSync
    });
    return GUARD_STATES.ACCESS_DENIED;
  }, [
    authLoading,
    isAuthenticated,
    role,
    allowedRoles,
    requireSubscription,
    subscriptionLoading,
    hasAccess,
    isRefetching,
    subscriptionError,
    isPostPayment,
    postPaymentSync,
  ]);

  // Update state when computed state changes
  useEffect(() => {
    if (computedState !== prevStateRef.current) {
      log.state(computedState, {
        from: prevStateRef.current,
        hasAccess,
        isPostPayment,
        syncStatus: postPaymentSync,
      });
      prevStateRef.current = computedState;
      setState(computedState);
    }
  }, [computedState, hasAccess, isPostPayment, postPaymentSync]);

  return state;
}

// ============================================================================
// MAIN COMPONENT
// ============================================================================

const SubscriptionProtectedRoute = ({
  children,
  allowedRoles = [],
  requireSubscription = true,
  subscriptionFallbackPath = '/subscription/plans',
  loginFallbackPath = '/login',
}) => {
  const isAuthenticated = useIsAuthenticated();
  const { role: primaryRole } = useUserRole();
  const authLoading = useAuthLoading();
  const user = useUser();
  const role = resolveGuardRole(allowedRoles, primaryRole, user?.roles);
  const location = useLocation();

  // Relays a referral code lost when post-signup navigation bypassed the
  // referralCode-bearing route (see UnifiedSignup.tsx) into the subscription
  // fallback redirect below, for every role. Read once per mount, then
  // cleared so it never leaks into an unrelated later subscription-required
  // redirect for the same browser session.
  const [pendingReferralCode] = useState(() => sessionStorage.getItem('pending_referral_code') || '');
  useEffect(() => {
    if (pendingReferralCode) sessionStorage.removeItem('pending_referral_code');
  }, [pendingReferralCode]);

  // Debug logging for redirect loop investigation
  useEffect(() => {
    if (DEBUG) {
      console.log('[SubscriptionGuard] Mount/Update:', {
        path: location.pathname,
        isAuthenticated,
        role,
        authLoading,
        userId: user?.id,
        allowedRoles,
        requireSubscription,
      });
    }
  }, [location.pathname, isAuthenticated, role, authLoading, user?.id, allowedRoles, requireSubscription]);

  const {
    hasAccess,
    accessReason,
    loading: subscriptionLoading,
    showWarning,
    warningType,
    warningMessage,
    error: subscriptionError,
    isRefetching,
    refreshSubscription,
  } = useSubscriptionQuery();

  // Detect post-payment navigation
  const isPostPayment = location.state?.fromPayment === true;

  // Post-payment synchronization
  const postPaymentSync = usePostPaymentSync(isPostPayment, hasAccess, refreshSubscription);

  // Guard state machine
  const guardState = useGuardState({
    authLoading,
    isAuthenticated,
    role,
    allowedRoles,
    requireSubscription,
    subscriptionLoading,
    hasAccess,
    isRefetching,
    subscriptionError,
    isPostPayment,
    postPaymentSync,
  });

  // Build subscription fallback URL
  const getSubscriptionFallbackUrl = useCallback(() => {
    let url = subscriptionFallbackPath;
    if (!url.includes('type=')) {
      const userType = getUserTypeFromPath(location.pathname);
      if (userType) {
        const separator = url.includes('?') ? '&' : '?';
        url = `${url}${separator}type=${userType}`;
      }
    }
    if (pendingReferralCode) {
      const separator = url.includes('?') ? '&' : '?';
      url = `${url}${separator}referralCode=${encodeURIComponent(pendingReferralCode)}`;
    }
    return url;
  }, [subscriptionFallbackPath, location.pathname, pendingReferralCode]);

  // Build redirect state for subscription plans
  const buildRedirectState = useCallback((message) => ({
    from: location,
    reason: accessReason,
    userRole: role,
    message,
  }), [location, accessReason, role]);

  // ============================================================================
  // RENDER BASED ON STATE
  // ============================================================================

  log.state('guardState', guardState);

  // Loading states
  if (
    guardState === GUARD_STATES.INITIALIZING ||
    guardState === GUARD_STATES.CHECKING_AUTH ||
    guardState === GUARD_STATES.CHECKING_SUBSCRIPTION ||
    guardState === GUARD_STATES.POST_PAYMENT_SYNC
  ) {
    return <Loader />;
  }

  // Error state - allow access with warning
  if (guardState === GUARD_STATES.ERROR) {
    return (
      <div role="alert" className="p-8 text-center">
        <p>Unable to verify your subscription. Please try again.</p>
        <button type="button" onClick={() => window.location.reload()} className="mt-4 underline">Retry</button>
      </div>
    );
  }

  // Access denied - determine redirect
  if (guardState === GUARD_STATES.ACCESS_DENIED) {
    // Not authenticated
    if (!isAuthenticated) {
      const redirectPath = location.pathname.includes('learner')
        ? loginFallbackPath
        : '/';
      log.info('Not authenticated, redirecting to:', redirectPath);
      return <Navigate to={redirectPath} state={{ from: location }} replace />;
    }

    const roleMatches = allowedRoles.length === 0 || allowedRoles.includes(role);
    if (!roleMatches) return <Navigate to="/unauthorized" replace />;

    // Role matches (or admin exception applies) but no subscription access
    const fallbackUrl = getSubscriptionFallbackUrl();
    let message = 'A subscription is required to access this area.';

    if (accessReason === ACCESS_REASONS.EXPIRED) {
      message = 'Your subscription has expired. Please renew to continue.';
    } else if (accessReason === ACCESS_REASONS.CANCELLED) {
      message = 'Your subscription has ended. Subscribe again to access.';
    }

    log.info('No subscription access, redirecting to:', fallbackUrl, 'Reason:', accessReason, 'Role:', role);
    return (
      <Navigate
        to={fallbackUrl}
        state={buildRedirectState(message)}
        replace
      />
    );
  }

  // Access granted
  if (guardState === GUARD_STATES.ACCESS_GRANTED) {
    log.info('Access granted');
    return (
      <>
        {showWarning && (
          <SubscriptionBanner
            type={warningType}
            message={warningMessage}
          />
        )}
        {children}
      </>
    );
  }

  // Fallback - should never reach here
  log.error('Unexpected guard state:', guardState);
  return <Loader />;
};

export default SubscriptionProtectedRoute;
