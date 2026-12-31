/**
 * Organization API Route Dispatcher
 *
 * Handles organization data operations via the apiPost/apiGet pattern.
 * All routes require SSO authentication.
 *
 * Routes:
 * - POST /api/organization (JSON body with action field)
 * - GET  /api/organization?action=xxx&param1=value1
 * - GET  /api/organization/health
 */

import { withAuth, withAuthAllowUnverified } from '../../lib/auth';
import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../lib/types';
import { apiSuccess, apiError, apiMethodNotAllowed, apiNotFound } from '../../lib/response';
import { handleOrganizationPost, handleOrganizationGet } from './handler';

export async function onRequest(context: { request: Request; env: Record<string, unknown>; data?: any }) {
  const url = new URL(context.request.url);
  const path = url.pathname.replace('/api/organization', '').replace(/\/$/, '');
  const method = context.request.method;

  // Health check - no auth required
  if (path === '/health') {
    return apiSuccess({ status: 'ok', service: 'organization', timestamp: new Date().toISOString() }, context.request);
  }

  // Signup-flow actions must work right after SSO signup, while the JWT still
  // has is_email_verified: false. Every other action gets the full withAuth chain.
  if (method === 'POST') {
    const body = await context.request.clone().json().catch(() => null) as { action?: unknown } | null;
    const signupFlow = typeof body?.action === 'string' && SIGNUP_FLOW_ACTIONS.has(body.action);
    return (signupFlow ? handleSignupFlowPost : handlePostRequest)(context as AuthenticatedContext);
  }

  // GET handlers are read-only data access — require full auth (email verified)
  if (method === 'GET') {
    // Public: invitation token validation — the token itself is the authorization
    // (random unguessable string). Returned data is non-sensitive (email, org name, role).
    // Only the accept endpoint (POST) requires authentication.
    const action = url.searchParams.get('action');
    if (action === 'getInvitationByToken') {
      return handleOrganizationGet(context);
    }
    return handleGetRequest(context as AuthenticatedContext);
  }

  return apiMethodNotAllowed(context.request);
}

const SIGNUP_FLOW_ACTIONS = new Set(['createLocalOrganization', 'updateOrganization',
  'createOrganizationRecruitmentSettings', 'createOrganization', 'acceptInvitation']);

const handleSignupFlowPost = withAuthAllowUnverified(async (context: AuthenticatedContext) => {
  return handleOrganizationPost(context);
});

const handlePostRequest = withAuth(async (context: AuthenticatedContext) => {
  return handleOrganizationPost(context);
});

const handleGetRequest = withAuth(async (context: AuthenticatedContext) => {
  return handleOrganizationGet(context);
});
