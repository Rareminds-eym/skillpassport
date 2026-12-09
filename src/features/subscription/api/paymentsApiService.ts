/**
 * Payments API Service
 * Frontend API client for event/registration Pages Functions.
 *
 * Subscription purchase and lifecycle writes go through the Gen2 execution
 * service (`subscriptionExecutionService`), not this module. The legacy
 * subscription order/verify/pause/resume/deactivate methods were removed
 * with the Gen1 plan surface.
 *
 * Authentication is handled automatically by ssoClient.fetch() from @rareminds-eym/auth-client.
 * Callers do NOT need to pass tokens — they are injected by the auth client.
 *
 * AVAILABLE METHODS:
 * - createEventOrder()            - Create Razorpay order for events
 * - createRegistrationOrder()     - Create Razorpay order for registrations
 * - updateEventPaymentStatus()    - Update event payment status
 * - updateRegistrationPaymentStatus() - Update registration payment status
 */

import { ssoClient } from '@/shared/api/ssoClient';

// Use Pages Functions for payments (not direct worker access)
const getBaseUrl = () => {
  const origin = window.location.origin;
  return `${origin}/api/payments`;
};

/**
 * Extract a human-readable error message from the worker/proxy response.
 * Handles both formats:
 *   - Worker v2: { success: false, error: { code, message } }
 *   - Pages Functions: { error: { code, message } }
 *   - Flat: { error: "string" }
 */
export function extractErrorMessage(errorObj) {
  if (!errorObj) return 'Unknown error';
  if (errorObj.error && typeof errorObj.error === 'object' && errorObj.error.message) {
    return errorObj.error.message;
  }
  if (typeof errorObj.error === 'string') {
    return errorObj.error;
  }
  return errorObj.message || errorObj.details || 'Unknown error';
}

// ==================== EVENT / REGISTRATION PAYMENT ENDPOINTS ====================

/**
 * Create a Razorpay order for event registration
 * @param {Object} params - Order parameters
 * @param {number} params.amount - Amount in paise
 * @param {string} params.currency - Currency code
 * @param {string} params.registrationId - Event registration ID (optional)
 * @param {string} params.planName - Event name
 * @param {string} params.userEmail - User's email
 * @param {string} params.userName - User's name
 * @param {string} params.userPhone - User's phone
 * @param {string} params.campaign - Campaign name
 * @param {string} params.origin - Request origin
 * @returns {Promise<Object>} Order details from Razorpay + registration ID
 */
export async function createEventOrder({ amount, currency = 'INR', registrationId, planName, userEmail, userName, userPhone, campaign, origin }) {
  const response = await ssoClient.fetch(`${getBaseUrl()}/create-event-order`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount, currency, registrationId, planName, userEmail, userName, userPhone, campaign, origin }),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(extractErrorMessage(error) || 'Failed to create event order');
  }

  return response.json();
}

/**
 * Create a Razorpay order for learner/corporate registration
 * Automatically generates registrationId on the backend
 * Public endpoint - no authentication required
 * @param {Object} params - Order parameters
 * @param {number} params.amount - Amount in paise
 * @param {string} params.currency - Currency code (default: INR)
 * @param {string} params.planName - Registration plan name
 * @param {string} params.userEmail - User's email
 * @param {string} params.userName - User's name
 * @param {string} params.userPhone - User's phone
 * @param {string} params.campaign - Campaign name (e.g., 'skill-passport')
 * @param {string} params.origin - Request origin
 * @returns {Promise<Object>} Order details from Razorpay + auto-generated registrationId
 */
export async function createRegistrationOrder({ amount, currency = 'INR', planName, userEmail, userName, userPhone, campaign, origin }) {
  const response = await ssoClient.fetch(`${getBaseUrl()}/create-registration-order`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount, currency, planName, userEmail, userName, userPhone, campaign, origin }),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(extractErrorMessage(error) || 'Failed to create registration order');
  }

  return response.json();
}

/**
 * Update event payment status (success or failure)
 * @param {Object} params - Payment status update parameters
 * @param {string} params.registrationId - Registration ID (UUID)
 * @param {string} params.orderId - Razorpay order ID
 * @param {string} params.paymentId - Razorpay payment ID (optional for failures)
 * @param {string} params.status - Payment status ('completed' or 'failed')
 * @param {string} params.error - Error message (optional, for failures)
 * @param {string} params.planName - Plan name (to determine table)
 * @returns {Promise<Object>} Update result
 */
export async function updateEventPaymentStatus({ registrationId, orderId, paymentId, status, error, planName }) {
  const response = await ssoClient.fetch(`${getBaseUrl()}/update-event-payment-status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ registrationId, orderId, paymentId, status, error, planName }),
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(extractErrorMessage(errorData) || 'Failed to update payment status');
  }

  return response.json();
}

/**
 * Update registration payment status in pre_registrations table
 * Public endpoint - no authentication required
 * @param {Object} params - Payment status update parameters
 * @param {string} params.registrationId - Registration ID (UUID)
 * @param {string} params.orderId - Razorpay order ID
 * @param {string} params.paymentId - Razorpay payment ID (optional for failures)
 * @param {string} params.status - Payment status ('completed' or 'failed')
 * @param {string} params.error - Error message (optional, for failures)
 * @returns {Promise<Object>} Update result
 */
export async function updateRegistrationPaymentStatus({ registrationId, orderId, paymentId, status, error }) {
  const response = await ssoClient.fetch(`${getBaseUrl()}/update-registration-payment-status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ registrationId, orderId, paymentId, status, error }),
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(extractErrorMessage(errorData) || 'Failed to update registration payment status');
  }

  return response.json();
}

// Default export with all methods
const paymentsApiService = {
  createEventOrder,
  createRegistrationOrder,
  updateEventPaymentStatus,
  updateRegistrationPaymentStatus,
};

export { paymentsApiService };
export default paymentsApiService;
