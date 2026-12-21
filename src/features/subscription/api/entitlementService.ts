/**
 * EntitlementService
 * 
 * Service for managing user entitlements for add-on subscriptions including:
 * - Getting user entitlements
 * - Cancelling add-ons
 * - Managing auto-renewal
 * - Calculating total costs
 * 
 * IMPORTANT: This service routes through authenticated Pages Functions
 * (/api/subscriptions/addons for reads and writes) instead of direct
 * Supabase calls.
 * 
 * @requirement REQ-3.2 - Entitlement Service
 */

import { apiGet, apiPost } from '@/shared/api/apiClient';

class EntitlementService {
  /**
   * Get all entitlements for a user
   * 
   * @param {string} userId - The user's UUID (kept for compatibility, though API uses SSO token)
   * @returns {Promise<{success: boolean, data?: Array, error?: string}>}
   */
  async getUserEntitlements(userId) {
    try {
      const result = await apiGet<{ success: boolean; data: any; error: string | null }>(
        `/subscriptions/addons?action=getUserEntitlements&_t=${Date.now()}`
      );
      
      return { success: result.success ?? true, data: result.data ?? [], error: result.error };
    } catch (error: any) {
      return { success: false, error: error.message || 'Unknown error' };
    }
  }

  /**
   * Cancel an add-on entitlement
   * 
   * @param {string} entitlementId - The entitlement UUID
   * @returns {Promise<{success: boolean, data?: Object, error?: string}>}
   */
  async cancelAddOn(entitlementId) {
    try {
      if (!entitlementId) {
        return { success: false, error: 'Entitlement ID is required' };
      }

      const result = await apiPost<{ success: boolean; data: any; error: string | null }>(
        '/subscriptions/addons',
        { kind: 'cancel-addon', entitlementId }
      );
      
      return { success: result.success ?? true, data: result.data, error: result.error };
    } catch (error: any) {
      return { success: false, error: error.message || 'Unknown error' };
    }
  }

  /**
   * Toggle auto-renewal for an entitlement
   * 
   * @param {string} entitlementId - The entitlement UUID
   * @param {boolean} autoRenew - Whether to enable auto-renewal
   * @returns {Promise<{success: boolean, data?: Object, error?: string}>}
   */
  async toggleAutoRenew(entitlementId, autoRenew) {
    try {
      if (!entitlementId) {
        return { success: false, error: 'Entitlement ID is required' };
      }

      if (typeof autoRenew !== 'boolean') {
        return { success: false, error: 'Auto-renew must be a boolean value' };
      }

      const result = await apiPost<{ success: boolean; data: any; error: string | null }>(
        '/subscriptions/addons',
        { kind: 'toggle-addon-autorenew', entitlementId, autoRenew }
      );
      
      return { success: result.success ?? true, data: result.data, error: result.error };
    } catch (error: any) {
      return { success: false, error: error.message || 'Unknown error' };
    }
  }


}

// Export singleton instance
export const entitlementService = new EntitlementService();
export default entitlementService;

// Also export the class for testing purposes
export { EntitlementService };
