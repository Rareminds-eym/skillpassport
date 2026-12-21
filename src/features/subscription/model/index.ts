// React Query hooks (preferred for subscription server state)
export { useSubscriptionQuery, prefetchSubscriptionData, useSubscriptionCache } from './useSubscriptionQuery';
export { default as useOrganizationSubscription } from './useOrganizationSubscription';
export { useFeatureGate, clearFeatureAccessCache } from './useFeatureGate';
export { useAddOnCatalog } from './useAddOnCatalog';
export { useEntitlementManifest } from './useEntitlementManifest';
export { useFeatureEntitlement } from './useFeatureEntitlement';

// Zustand store hooks (entitlements + purchase actions only)
// NOTE: useSubscription is a combined hook that wraps useSubscriptionQuery + entitlements
export {
  useSubscription,
  useUserEntitlements,
  useSubscriptionPurchase,
  WARNING_TYPES,
  ACCESS_REASONS,
} from './subscriptionStore';
