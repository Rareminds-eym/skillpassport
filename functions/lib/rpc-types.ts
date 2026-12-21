/**
 * RPC type definitions for Cloudflare service bindings
 * Minimal typed surface for SSO_SERVICE used by heal-user + get-active-subscription
 */

export interface SsoWorkerRpc {
  getSubscriptionPaymentFulfillment(input: Pick<import('./sso-client').SubscriptionPaymentInput,
    'user_id' | 'plan_id' | 'organization_id' | 'razorpay_order_id' | 'razorpay_payment_id' | 'amount' | 'currency'>): Promise<import('./sso-client').SubscriptionPaymentResult | null>;
  fulfillSubscriptionPayment(input: import('./sso-client').SubscriptionPaymentInput): Promise<import('./sso-client').SubscriptionPaymentResult>;
  getCurrentSubscriptionExecution(accessToken: string, subscriptionId: string, productId: string): Promise<unknown>;
  getSubscriptionActionContext(accessToken: string, subscriptionId: string, productId: string): Promise<unknown>;
  getSubscriptionAudit(accessToken: string, subscriptionId: string, productId: string, cursor: string | null): Promise<unknown>;
  prepareSubscriptionRetakeSettlement(accessToken: string, productId: string, request: { subscriptionId: string; settlementId: string; referenceId: string }): Promise<unknown>;
  executeSubscriptionCommerce(accessToken: string, productId: string, operationId: string, request: unknown): Promise<unknown>;
  registerSubscriptionCommerceEntryContract(accessToken: string, productId: string, contract: unknown): Promise<unknown>;
  listSubscriptionExecutions(accessToken: string, productId: string, cursor: string | null): Promise<unknown>;
  getPendingCommerceCheckout(accessToken: string, productId: string): Promise<unknown>;
  recoverCapturedCommercePayment(accessToken: string, productId: string, input: unknown): Promise<unknown>;
  refundCapturedCommercePayment(accessToken: string, productId: string, input: unknown): Promise<unknown>;
  getServiceFeatureEntitlement(userId: string, productId: string, featureKey: string, acceptedValues?: readonly string[] | null): Promise<unknown>;
  getServiceNumericLimit(userId: string, productId: string, featureKey: string): Promise<unknown>;
  getServiceSubscriptionOrg(subscriptionId: string): Promise<unknown>;
  getServiceSubscriptionCapacity(subscriptionId: string): Promise<unknown>;
  getServiceUserSubscription(userId: string, productId: string): Promise<unknown>;
  listPublishedCatalogForAdministration(accessToken: string, productId: string,
    features: readonly { key: string; type: string; options?: readonly string[] }[], cursor: string | null): Promise<unknown>;
  listPublishedSubscriptionPlans(accessToken: string, productId: string,
    features: readonly { key: string; type: string; options?: readonly string[] }[], cursor: string | null,
    promoPlanId?: string, promoPriceAdjustmentMinor?: number, extendedPresentation?: boolean): Promise<unknown>;
  prepareSubscriptionCreditExecution(accessToken: string, productId: string, request: unknown,
    features: readonly { key: string; type: string; options?: readonly string[] }[]): Promise<unknown>;
  executeSubscriptionLifecycle(accessToken: string, productId: string, operationId: string, request: unknown): Promise<unknown>;
  // Member permission grants (caller-verified in sso-worker)
  listPermissionCatalog(accessToken: string, targetMembershipId?: string): Promise<unknown>;
  getMemberPermissions(accessToken: string, membershipId: string): Promise<unknown>;
  grantMemberPermission(accessToken: string, membershipId: string, permissionKey: string): Promise<unknown>;
  revokeMemberPermission(accessToken: string, membershipId: string, permissionKey: string): Promise<unknown>;
  listOrgMembersWithPermissions(accessToken: string, orgId: string, cursor?: string): Promise<unknown>;
  assignMembershipRole(data: { membership_id: string; role_id: string }): Promise<{ success: boolean }>;
  removeMembershipRole(data: { membership_id: string; role_id: string }): Promise<{ success: boolean }>;
  // User lookups
  getUserByEmail(email: string): Promise<{ id: string; email: string; is_email_verified: boolean } | null>;
  // ZOHO-WEBHOOK-01: career-site candidate account creation
  createCandidateUser(data: { email: string; name: string }): Promise<{
    success: boolean;
    user_id?: string;
    temp_password?: string;
    error?: string;
    errorCode?: string;
    sync_warning?: string;
  }>;
  getSubscriptionCatalogInventory(): Promise<unknown>;
  getSubscriptionPlanAuthoringContext(planId: string): Promise<unknown>;
  getSubscriptionCreditAuthoringContext(planId: string): Promise<unknown>;
  stageSubscriptionPlanRevisionBundle(accessToken: string, bundle: unknown, productId: string,
    features: readonly { key: string; type: string }[]): Promise<unknown>;
  prepareSubscriptionPlanPublication(accessToken: string, planId: string, revisionId: string,
    productId: string, features: readonly { id: string; key: string; type: string; options?: readonly string[] }[]): Promise<unknown>;
  publishSubscriptionPlanRevision(accessToken: string, planId: string, revisionId: string,
    expectedPreviousRevisionId: string | null, productId: string,
    features: readonly { id: string; key: string; type: string; options?: readonly string[] }[]): Promise<unknown>;
  installSubscriptionCatalog(accessToken: string, productId: string, request: unknown,
    features: readonly { id: string; key: string; type: string; options?: readonly string[] }[]): Promise<unknown>;
  makeSubscriptionCatalogAvailable(accessToken: string, productId: string, request: unknown,
    features: readonly { id: string; key: string; type: string; options?: readonly string[] }[]): Promise<unknown>;
  retireLegacySubscriptionCatalog(accessToken: string, productId: string, request: unknown): Promise<unknown>;
  getUserById(userId: string): Promise<{ id: string; email: string; is_email_verified: boolean; is_blocked: boolean; user_metadata: Record<string, unknown> | null; created_at: string; last_login_at: string | null } | null>;
  getOrganizationById(orgId: string): Promise<{ id: string; name: string; slug: string | null; metadata: Record<string, unknown> | null; created_at: string } | null>;
  getUserMemberships(userId: string): Promise<{ memberships: { id: string; org_id: string; role: string; roles?: string[]; status: string }[] }>;
  // Subscriptions
  getUserSubscription(userId: string): Promise<{ subscription: Record<string, unknown> | null; plan: Record<string, unknown> | null }>;
  syncSubscription(userId: string): Promise<{ subscription: Record<string, unknown> | null; plan: Record<string, unknown> | null }>;
  syncPlans(): Promise<{ plans: Record<string, unknown>[] }>;
  listRoles(): Promise<{ roles: { id: string; name: string; description: string | null }[] }>;
  // Career AI credit wallet (SSO-canonical; amounts are decimal strings)
  getAiCreditBalance(userId: string, productId: string): Promise<{
    ok: boolean; error?: string; product_id?: string;
    accounts?: Array<{ account_id: string; scope: string; granted_credits: string; spent_credits: string; available_credits: string; reserved_credits: string; revision: number }>;
  }>;
  getCareerCredits(userId: string): Promise<{
    ok: boolean; error?: string; account_id?: string; product_id?: string;
    scope?: string; reserved_credits?: string;
    granted_credits?: string; spent_credits?: string; remaining_credits?: string;
    revision?: number; active_operation_id?: string | null; has_pending_cost?: boolean;
  }>;
  getLearnerSeatAvailability(organizationId: string): Promise<{
    allowed: boolean;
    limited: boolean;
    used: number;
    limit: number | null;
    remaining: number | null;
    message?: string;
  }>;
  // Generic fallback for other RPCs
  [key: string]: (...args: any[]) => Promise<any>;
}

export interface PaymentWorkerRpc {
  [key: string]: (...args: any[]) => Promise<any>;
}

export interface EmailWorkerRpc {
  [key: string]: (...args: any[]) => Promise<any>;
}

export interface EmbeddingWorkerRpc {
  embedText(input: unknown, taskType?: string): Promise<{ embedding: number[]; model: string; dimensions: number }>;
  embedTexts?(input: string[]): Promise<{ embeddings: Array<{ index: number; embedding: number[]; dimensions: number }>; model: string; dimensions: number }>;
}

export interface RealtimeEventsQueue {
  send(message: unknown): Promise<void>;
  sendBatch(messages: unknown[]): Promise<void>;
}
