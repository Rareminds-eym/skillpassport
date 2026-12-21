/**
 * Event registration email handlers
 * POST /api/email/event-confirmation - Send confirmation emails
 * POST /api/email/event-otp - Send OTP verification email
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Env } from '../../../lib/types';
import type { EventConfirmationRequest, EventOTPRequest } from '../types';
import { apiSuccess, apiError } from '../../../lib/response';
import { apiLogger } from '../../../lib/logger';
import { sendEmail } from '../../../lib/email-service';
import { resolveAppUrl } from '../types';
import { getPreRegistrationByOrderId } from '../services/database';
import {
  generateUserConfirmationHtml,
  generateAdminNotificationHtml,
  generateOTPEmailHtml,
  getUserConfirmationSubject,
  getAdminNotificationSubject,
  getOTPSubject
} from '../services/templates';

/**
 * Handle event registration confirmation emails
 * Sends both user confirmation and admin notification
 * POST /api/email/event-confirmation
 */
export async function handleEventConfirmation(
  body: EventConfirmationRequest,
  env: Env,
  supabase?: SupabaseClient
): Promise<Response> {
  const { orderId, campaign } = body;

  if (!orderId) {
    return apiError(400, 'VALIDATION_ERROR', 'Missing required field: orderId');
  }
  if (!supabase) {
    return apiError(500, 'INTERNAL_ERROR', 'Database connection failed');
  }

  // Confirmation terms are derived from the server-side registration and
  // its payment state — never from client-supplied name/email/amount, so
  // anyone can no longer mint convincing payment confirmations at will.
  const { data: registration, error: lookupError } = await getPreRegistrationByOrderId(supabase, orderId);
  if (lookupError) {
    apiLogger.error('Event confirmation registration lookup failed', lookupError as Error);
    return apiError(500, 'INTERNAL_ERROR', 'Failed to verify registration');
  }
  if (!registration) {
    return apiError(404, 'NOT_FOUND', 'Registration not found for this order');
  }
  if ((registration.payment_status || '').toLowerCase() !== 'completed') {
    return apiError(409, 'PAYMENT_NOT_COMPLETED', 'Payment is not completed for this order');
  }

  const name = registration.full_name || body.name;
  const email = registration.email;
  const phone = registration.phone || body.phone || '';
  const amount = registration.amount ?? body.amount;
  if (!name || !email || !phone || !amount) {
    return apiError(400, 'VALIDATION_ERROR', 'Registration is missing confirmation details');
  }

  // Validate required env vars first (fail-fast)
  if (!env.ADMIN_EMAIL) {
    apiLogger.error('Missing ADMIN_EMAIL environment variable - cannot send admin notifications');
    return apiError(500, 'INTERNAL_ERROR', 'ADMIN_EMAIL environment variable is not configured');
  }

  apiLogger.debug('Event confirmation request started', { userEmail: email, courseId: orderId });

  try {
    // Base URL for PDF download link
    const baseUrl = resolveAppUrl(env);
    
    // Generate email templates
    const userHtml = generateUserConfirmationHtml({
      name,
      email,
      phone,
      amount,
      orderId,
      campaign: campaign || 'direct',
      baseUrl
    });

    const adminHtml = generateAdminNotificationHtml({
      name,
      email,
      phone,
      amount,
      orderId,
      campaign: campaign || 'direct'
    });

    const userSubject = getUserConfirmationSubject(name);
    const adminSubject = getAdminNotificationSubject(name, amount);

    // Send both emails in parallel using centralized service
    const results = await Promise.all([
      // User confirmation email
      sendEmail(env, {
        to: email,
        subject: userSubject,
        html: userHtml,
      }).catch((error) => {
        apiLogger.error('User confirmation email error', error);
        throw error;
      }),
      // Admin notification email
      sendEmail(env, {
        to: env.ADMIN_EMAIL,
        subject: adminSubject,
        html: adminHtml,
      }).catch((error) => {
        apiLogger.error('Admin notification email error', error);
        throw error;
      }),
    ]);

    // Check if both emails succeeded
    if (!results[0].success || !results[1].success) {
      throw new Error('One or more emails failed to send');
    }

    // Log successful email sends
    apiLogger.info('Both confirmation emails sent successfully', {
      userEmail: email,
      adminEmail: env.ADMIN_EMAIL,
      userMessageId: results[0].messageId,
      adminMessageId: results[1].messageId,
    });

    return apiSuccess({
      message: 'Confirmation emails sent successfully',
      data: {
        userEmail: email,
        adminEmail: env.ADMIN_EMAIL
      }
    });

  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Failed to send confirmation emails';
    apiLogger.error('Error sending event confirmation emails', error as Error);
    return apiError(500, 'INTERNAL_ERROR', errorMessage);
  }
}

/**
 * Handle OTP verification email
 * POST /api/email/event-otp
 */
export async function handleEventOTP(
  body: EventOTPRequest,
  env: Env
): Promise<Response> {
  const { email, otp, name } = body;

  if (!email || !otp) {
    return apiError(400, 'VALIDATION_ERROR', 'Missing required fields: email, otp');
  }

  try {
    const html = generateOTPEmailHtml({ otp, name });
    const subject = getOTPSubject(otp);

    const result = await sendEmail(env, {
      to: email,
      subject,
      html,
    });

    if (!result.success) {
      throw new Error(result.error || 'Email sending failed');
    }

    return apiSuccess({
      message: 'OTP email sent successfully',
      data: { email, messageId: result.messageId }
    });

  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Failed to send OTP email';
    apiLogger.error('Error sending OTP email', error as Error);
    return apiError(500, 'INTERNAL_ERROR', errorMessage);
  }
}
