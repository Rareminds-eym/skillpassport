/**
 * Add-on Payment Service
 * Handles all add-on specific payment operations.
 *
 * Authentication is handled automatically by ssoClient.fetch() from @rareminds-eym/auth-client.
 * No manual token management required.
 */

import { ssoClient } from '@/shared/api/ssoClient';
import { extractErrorMessage } from './paymentsApiService';

// Use Pages Functions for payments (not direct worker access)
const getBaseUrl = () => {
  const origin = window.location.origin;
  return `${origin}/api/subscriptions/addons`;
};

/**
 * Add-on Payment Service
 * Handles all add-on specific payment operations
 */
export const addOnPaymentService = {
  /**
   * Create an add-on order with retry logic
   * Auth is handled automatically by ssoClient.fetch().
   * @param {Object} params - Order parameters
   * @param {string} params.featureKey - Feature key from subscription_plan_features
   * @param {string} params.userId - User ID
   * @param {string} params.billingPeriod - 'monthly' or 'annual'
   * @param {string} params.userEmail - User email for Razorpay prefill
   * @param {string} params.userName - User name for Razorpay prefill
   * @returns {Promise<Object>} - Order result with Razorpay data
   */
  async createAddOnOrder({
    featureKey,
    userId,
    billingPeriod,
    userEmail,
    userName,
  }) {
    try {
      const response = await ssoClient.fetch(
        `${getBaseUrl()}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            kind: 'create-addon-order',
            user_id: userId,
            feature_key: featureKey,
            billing_period: billingPeriod,
          }),
        },
      );

      const data = await response.json();

      if (!response.ok) {
        return {
          success: false,
          error: extractErrorMessage(data) || 'Failed to create addon order',
          code: data.error?.code,
          recoveryOrderId: data.data?.recovery_order_id,
        };
      }

      // apiSuccess wraps payload at { success, data: { ... } }
      const addonPayload = data.data;
      return {
        success: true,
        data: {
          orderId: addonPayload?.id,
          amount: addonPayload?.amount,
          currency: addonPayload?.currency || 'INR',
          addonName: addonPayload?.addon_name,
          razorpayKeyId: addonPayload?.razorpay_key_id,
          userEmail,
          userName,
        },
      };
    } catch (error) {
      return {
        success: false,
        error:
          error instanceof Error ? error.message : 'Failed to create order',
      };
    }
  },

  /**
   * Create a bundle order
   * Auth is handled automatically by ssoClient.fetch().
   * @param {Object} params - Order parameters
   * @param {string} params.bundleId - Bundle ID
   * @param {string} params.userId - User ID
   * @param {string} params.billingPeriod - 'monthly' or 'annual'
   * @param {string} params.userEmail - User email for Razorpay prefill
   * @param {string} params.userName - User name for Razorpay prefill
   * @returns {Promise<Object>} - Order result with Razorpay data
   */
  async createBundleOrder({
    bundleId,
    userId,
    billingPeriod,
    userEmail,
    userName,
  }) {
    try {
      const response = await ssoClient.fetch(
        `${getBaseUrl()}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            kind: 'create-bundle-order',
            user_id: userId,
            bundle_id: bundleId,
            billing_period: billingPeriod,
          }),
        },
      );

      const data = await response.json();

      if (!response.ok) {
        return {
          success: false,
          error: extractErrorMessage(data) || 'Failed to create bundle order',
        };
      }

      // apiSuccess wraps payload at { success, data: { ... } }
      const bundlePayload = data.data;
      return {
        success: true,
        data: {
          orderId: bundlePayload?.id,
          amount: bundlePayload?.amount,
          currency: bundlePayload?.currency || 'INR',
          bundleName: bundlePayload?.bundle_name,
          bundleId: bundleId,
          billingPeriod: billingPeriod,
          razorpayKeyId:
            bundlePayload?.razorpay_key_id ||
            bundlePayload?.key ||
            import.meta.env.VITE_RAZORPAY_KEY_ID,
          userEmail,
          userName,
        },
      };
    } catch (error) {
      return {
        success: false,
        error:
          error instanceof Error ? error.message : 'Failed to create order',
      };
    }
  },

  /**
   * Initiate an add-on purchase
   * @param {string} userId - User ID
   * @param {string} featureKey - Feature key from subscription_plan_features
   * @param {string} billingPeriod - 'monthly' or 'annual'
   * @returns {Promise<Object>} - Payment initiation result
   */
  async initiateAddonPurchase(userId, featureKey, billingPeriod = 'monthly') {
    const result = await this.createAddOnOrder({
      featureKey,
      userId,
      billingPeriod,
    });

    if (!result.success) {
      return result;
    }

    return {
      success: true,
      razorpayOrderId: result.data.orderId,
      amount: result.data.amount,
      currency: result.data.currency,
      addonName: result.data.addonName,
    };
  },

  /**
   * Verify add-on payment after Razorpay callback with retry logic
   * Auth is handled automatically by ssoClient.fetch().
   */
  async verifyAddonPayment(
    razorpayOrderId,
    razorpayPaymentId,
    razorpaySignature,
    featureKey,
    _amount,
    billingPeriod,
    retries = 3,
  ) {
    return this.completeAddonVerification(
      'verify-addon-payment',
      {
        razorpay_order_id: razorpayOrderId,
        razorpay_payment_id: razorpayPaymentId,
        razorpay_signature: razorpaySignature,
        feature_key: featureKey,
        billing_period: billingPeriod,
      },
      retries,
    );
  },

  async reconcileAddonPayment(orderId: string) {
    return this.completeAddonVerification(
      'reconcile-addon-payment',
      { razorpay_order_id: orderId },
      3,
    );
  },

  async completeAddonVerification(
    path: string,
    payload: Record<string, unknown>,
    retries: number,
  ) {
    for (let attempt = 1; attempt <= retries; attempt += 1) {
      try {
        const response = await ssoClient.fetch(`${getBaseUrl()}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind: path, ...payload }),
        });
        const data = await response.json();
        if (response.ok && data.data?.verified === true)
          return { success: true, verified: true, data: data.data };
        const retryable = response.status >= 500 || response.status === 429;
        if (!retryable || attempt === retries)
          return {
            success: false,
            verified: false,
            error: extractErrorMessage(data) || 'Access activation is pending.',
            code: data.error?.code,
            retryable,
          };
      } catch (error) {
        if (attempt === retries)
          return {
            success: false,
            verified: false,
            error:
              error instanceof Error
                ? error.message
                : 'Verification unavailable.',
            retryable: true,
          };
      }
      await new Promise((resolve) =>
        setTimeout(resolve, 2 ** (attempt - 1) * 1000),
      );
    }
    return {
      success: false,
      verified: false,
      error: 'Verification unavailable.',
      retryable: true,
    };
  },

  /**
   * Verify bundle payment after Razorpay callback
   */
  async verifyBundlePayment(
    razorpayOrderId,
    razorpayPaymentId,
    razorpaySignature,
    bundleId,
    amount,
    billingPeriod,
    retries = 3,
  ) {
    const attemptVerification = async (attempt) => {
      try {
        const response = await ssoClient.fetch(
          `${getBaseUrl()}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              kind: 'verify-bundle-payment',
              razorpay_order_id: razorpayOrderId,
              razorpay_payment_id: razorpayPaymentId,
              razorpay_signature: razorpaySignature,
              bundle_id: bundleId,
              amount: amount,
              billing_period: billingPeriod,
            }),
          },
        );

        const data = await response.json();

        if (!response.ok) {
          throw new Error(
            extractErrorMessage(data) || 'Bundle payment verification failed',
          );
        }

        return {
          success: true,
          verified: true,
          data,
        };
      } catch (error) {
        if (attempt < retries) {
          const delay = Math.pow(2, attempt - 1) * 1000;
          await new Promise((resolve) => setTimeout(resolve, delay));
          return attemptVerification(attempt + 1);
        }
        return {
          success: false,
          verified: false,
          error: error.message,
        };
      }
    };

    return attemptVerification(1);
  },
};

export default addOnPaymentService;
