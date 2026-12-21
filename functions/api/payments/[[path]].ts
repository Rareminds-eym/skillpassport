/**
 * Payments API Route Dispatcher
 *
 * Routes payment requests to dedicated handlers via Cloudflare Service Binding RPC.
 * All routes require SSO authentication except health check.
 *
 * Routes:
 * - POST /api/payments/update-event-payment-status
 * - POST /api/payments/create-event-order
 * - GET  /api/payments/health
 *
 * Legacy Gen1 subscription routes (purchase/write handlers, read handlers,
 * and add-on/bundle purchase routes) were removed; subscription purchase,
 * reads, lifecycle, add-on/bundle purchases, and analytics use the Gen2
 * /api/subscriptions endpoints. Remaining routes here: event/registration
 * payments and the get-user-entitlements read pending its Gen2 migration.
 */

import { withAuth, getContextUser, getAuthInstance } from '../../lib/auth';
import type { SeatRequestContext as AuthenticatedContext } from '../../lib/seat-access';

// Dedicated handlers — all routes use RPC or Supabase-direct (no proxy)
import { handleGetUserEntitlements } from './handlers/get-user-entitlements';
import { handleUpdateEventPaymentStatus } from './handlers/update-event-payment-status';
import { handleCreateEventOrder } from './handlers/create-event-order';
import { handleCreateRegistrationOrder } from './handlers/create-registration-order';
import { handleUpdateRegistrationPaymentStatus } from './handlers/update-registration-payment-status';


import { apiSuccess, apiError } from '../../lib/response';

function methodNotAllowed(request: Request): Response {
  return apiError(405, 'ERROR', 'Method not allowed', request);
}

function notFound(request: Request): Response {
  return apiError(404, 'NOT_FOUND', 'Not found', request);
}

/** Subscription decisions require authenticated identity; failures are never empty success. */
async function handleSubscriptionAuthRequest(
  context: { request: Request; env: Record<string, unknown>; data?: any },
  handler: (ctx: AuthenticatedContext) => Promise<Response>,
): Promise<Response> {
  try {
    const auth = getAuthInstance(context.env);
    return await auth.authenticate(async (_req, authedContext) => {
      context.data = context.data ?? {};
      context.data.user = authedContext.user;
      return handler(context as AuthenticatedContext);
    })(context.request);
  } catch (error) {
    console.error('[Payments:SubscriptionAuth] Verification unavailable', error);
    return apiError(503, 'SUBSCRIPTION_UNAVAILABLE', 'Unable to verify your session. Please retry.', context.request);
  }
}

/**
 * Route dispatcher for payments API.
 *
 * Public (no auth): health, create-registration-order, update-registration-payment-status.
 * Authenticated subscription reads: get-user-entitlements.
 * Required auth (all other endpoints): via withAuth SSO middleware.
 */
export async function onRequest(context: { request: Request; env: Record<string, unknown>; data?: any }) {
  const url = new URL(context.request.url);
  const path = url.pathname.replace('/api/payments', '').replace(/\/$/, '');
  const method = context.request.method;

  // Health check — no auth required (monitoring systems don't have SSO tokens)
  // The service binding itself proves connectivity to the payment-worker
  if (path === '/health') {
    return apiSuccess({
      status: 'ok',
      service: 'payments-gateway',
      timestamp: new Date().toISOString(),
      binding: 'PAYMENT_WORKER',
    }, context.request);
  }

  // Create registration order — no auth required (for /register/learner and /register/corporate)
  // Automatically generates registrationId and stores in pre_registrations table
  if (path === '/create-registration-order') {
    if (method !== 'POST') return methodNotAllowed(context.request);
    return handleCreateRegistrationOrder(context as any);
  }

  // Update registration payment status — no auth required (called after Razorpay payment)
  if (path === '/update-registration-payment-status') {
    if (method !== 'POST') return methodNotAllowed(context.request);
    return handleUpdateRegistrationPaymentStatus(context as any);
  }

  // Get user entitlements — optional auth (returns [] if not authenticated)
  // This prevents 401 race conditions during login when tokens aren't ready yet
  if (path === '/get-user-entitlements') {
    if (method !== 'GET') return methodNotAllowed(context.request);
    return handleSubscriptionAuthRequest(context, handleGetUserEntitlements);
  }

  // All other endpoints require SSO authentication
  return handleAuthenticatedRequest(context as AuthenticatedContext);
}

const handleAuthenticatedRequest = withAuth(async (context: AuthenticatedContext) => {
  const url = new URL(context.request.url);
  const path = url.pathname.replace('/api/payments', '').replace(/\/$/, '');
  const method = context.request.method;

  // Generate request ID for correlation
  const requestId = crypto.randomUUID();
  const user = getContextUser(context);
  console.log(`[Payments:${requestId}] ${method} ${path} user=${user.id}`);

  // --- POST routes ---

  if (path === '/update-event-payment-status') {
    if (method !== 'POST') return methodNotAllowed(context.request);
    return handleUpdateEventPaymentStatus(context);
  }








  if (path === '/create-event-order') {
    if (method !== 'POST') return methodNotAllowed(context.request);
    return handleCreateEventOrder(context);
  }



  // --- GET routes ---










  // get-user-entitlements is handled in onRequest with optional auth






  return notFound(context.request);
});
