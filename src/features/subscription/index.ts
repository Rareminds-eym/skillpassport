/**
 * Subscription Feature - Public API
 * 
 * This is the main entry point for the subscription feature.
 * All external imports should go through this file.
 */

// Individual Subscription UI
export {
  AddOnMarketplace,
  AddOnCard,
  BundleCard,
  SubscriptionPlans,
  AddOns
} from './ui/individual';

// Organization Subscription UI
export {
  OrganizationSubscriptionDashboard,
  LicensePoolManager,
  InvitationManager,
  MemberAssignments,
  BillingDashboard,
  CreatePoolModal,
  EditPoolModal,
  DeletePoolModal,
  AssignToPoolModal,
  PoolAssignmentsModal,
  MemberTypeSelector,
  SeatSelector,
  PricingBreakdown,
  MemberSubscriptionView,
  OrganizationLearnerBenefitsCard,
  OrganizationPurchasePanel,
  PersonalAddOns,
  SubscriptionOverview
} from './ui/organization';

// Shared Subscription UI
export {
  SubscriptionProtectedRoute,
  FeatureGate,
  AdminFeatureLockedState,
  SubscriptionBanner,
  SubscriptionSettingsSection,
} from './ui/shared';

// DatePicker (default export)
export { default as DatePicker } from './ui/shared/DatePicker';

// Root UI Components (legacy exports for backward compatibility)
export { default as AddOnCardRoot } from './ui/AddOnCard';
export { default as AddOnCheckout } from './ui/AddOnCheckout';
export { default as AddOnMarketplaceRoot } from './ui/AddOnMarketplace';
export { default as BundleCardRoot } from './ui/BundleCard';
export { default as SubscriptionBannerRoot } from './ui/SubscriptionBanner';
export { default as SubscriptionPurchaseHeader } from './ui/SubscriptionPurchaseHeader';
export { default as SubscriptionSettingsSectionRoot } from './ui/SubscriptionSettingsSection';
export { default as SuccessHeader } from './ui/SuccessHeader';

// State Management (Hooks)
export {
  useOrganizationSubscription,
  useSubscriptionQuery,
  useFeatureGate,
  clearFeatureAccessCache
} from './model';

// API Services
export {
  loadRazorpayScript
} from './api/razorpayService';

export { default as entitlementService, EntitlementService } from './api/entitlementService';

// Utilities
export {
  isActiveOrPaused,
  isManageable,
  calculateDaysRemaining,
  calculateProgressPercentage,
  getSubscriptionStatusChecks
} from './lib/subscriptionHelpers';

export {
  hasFeatureAccess,
  getRequiredAddOn,
  isFeatureInBasePlan,
  getFeatureAccessLevel
} from './lib/featureGating';

// Types (re-export from model if needed)
export type {
  Subscription,
  SubscriptionPlan,
  LicensePool,
  OrganizationSubscription,
  PaymentTransaction
} from './model/types';

// API & Data Access
export * from './api';
export {
  capitalizeFirstLetter,
  getInitialFormData,
  formatOtp,
  validateSignupFields,
  formatPhoneNumber
} from './lib/signupValidation';

export { default as addOnCatalogService } from './api/addOnCatalogService';

export { default as addOnAnalyticsService } from './api/addOnAnalyticsService';

export { formatDate } from './lib/subscriptionHelpers';

export { default as addOnPaymentService } from './api/addOnPaymentService';

// Store exports
export * from './model/subscriptionStore';
