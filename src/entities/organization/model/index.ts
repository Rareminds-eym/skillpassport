/**
 * Organization Entity - Model Layer Public API
 */

// Types
export type {
  Organization,
  OrganizationType,
  OrganizationFilters,
  OrganizationSubscription,
  OrgSubscriptionPurchaseRequest,
  PricingBreakdown,
  RenewalOptions,
  OrganizationMember,
  FetchMembersOptions,
  FetchMembersResult,
  OrganizationEntitlement,
  OrganizationPurchaseData,
} from './types';

// Validation
export {
  isValidOrganizationType,
  validateOrganization,
  isValidPhone,
  isValidWebsite,
  validateSeatCount,
  canReduceSeats,
} from './validation';

// Utils
export {
  getOrganizationDisplayName,
  getOrganizationTypeLabel,
  calculateVolumeDiscount,
  calculateBulkPricing,
  filterOrganizationsByType,
  filterActiveOrganizations,
  searchOrganizations,
  sortOrganizationsByName,
  isSameOrganization,
  getAvailableSeats,
  calculateSeatUtilization,
  isSubscriptionActive,
  getMemberTypeLabel,
  formatMemberCount,
} from './utils';

export type {
  PoolAssignmentApiResponse,
  PoolAssignmentRawItem,
  PoolAssignmentRawUser,
  NormalizedPoolMemberAssignment,
} from './types';

export {
  normalizePoolMemberAssignment,
} from './normalization';
