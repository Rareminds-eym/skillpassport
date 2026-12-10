/**
 * Member permission grants proxy (permission-based access plan, Phase C).
 *
 * All authorization rules live in the sso-worker RPCs (caller-verified,
 * fresh DB resolution). This proxy only authenticates the caller via
 * `withAuth`, forwards their access token, and shapes responses.
 *
 * Routes:
 * - GET  /api/organization/members-permissions?catalog=1
 * - GET  /api/organization/members-permissions?orgId=<uuid>&cursor=<n?>
 * - GET  /api/organization/members-permissions?membershipId=<uuid>
 * - POST /api/organization/members-permissions  { action: 'grant'|'revoke', membershipId, permissionKey }
 */

import { withAuth } from '../../lib/auth';
import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../lib/types';
import { apiSuccess, apiError } from '../../lib/response';
import {
  ssoGetMemberPermissions,
  ssoGrantMemberPermission,
  ssoListOrgMembersWithPermissions,
  ssoListPermissionCatalog,
  ssoRevokeMemberPermission,
} from '../../lib/sso-client';

function bearerToken(request: Request): string | null {
  const header = request.headers.get('Authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

function rpcFailure(context: AuthenticatedContext, reason: unknown) {
  const code = typeof reason === 'string' && reason ? reason : 'denied';
  return apiError(403, 'FORBIDDEN', `Permission operation denied (${code}).`, context.request);
}

export const onRequestGet = withAuth(async (context: AuthenticatedContext) => {
  const token = bearerToken(context.request);
  if (!token) return apiError(401, 'UNAUTHORIZED', 'Access token required.', context.request);

  const url = new URL(context.request.url);
  const env = context.env as unknown as Parameters<typeof ssoListPermissionCatalog>[0];

  try {
    if (url.searchParams.get('catalog') === '1') {
      const result = await ssoListPermissionCatalog(env, token, url.searchParams.get('targetMembershipId') || undefined);
      return apiSuccess(result, context.request);
    }

    const membershipId = url.searchParams.get('membershipId');
    if (membershipId) {
      const result = await ssoGetMemberPermissions(env, token, membershipId);
      return apiSuccess(result, context.request);
    }

    const orgId = url.searchParams.get('orgId');
    if (orgId) {
      const result = await ssoListOrgMembersWithPermissions(env, token, orgId, url.searchParams.get('cursor') ?? undefined);
      return apiSuccess(result, context.request);
    }

    return apiError(400, 'VALIDATION_ERROR', 'Provide one of: catalog=1, membershipId, orgId.', context.request);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === 'caller_lacks_access_manage') return rpcFailure(context, message);
    if (message === 'different_organization') return rpcFailure(context, message);
    console.error('members-permissions GET failed:', message);
    return apiError(500, 'INTERNAL_FAILURE', 'Member permissions request failed.', context.request);
  }
});

export const onRequestPost = withAuth(async (context: AuthenticatedContext) => {
  const token = bearerToken(context.request);
  if (!token) return apiError(401, 'UNAUTHORIZED', 'Access token required.', context.request);

  let body: { action?: unknown; membershipId?: unknown; permissionKey?: unknown };
  try {
    body = await context.request.json();
  } catch {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON body.', context.request);
  }

  const { action, membershipId, permissionKey } = body;
  if (
    (action !== 'grant' && action !== 'revoke') ||
    typeof membershipId !== 'string' || !membershipId ||
    typeof permissionKey !== 'string' || !permissionKey
  ) {
    return apiError(400, 'VALIDATION_ERROR', "Expected { action: 'grant'|'revoke', membershipId, permissionKey }.", context.request);
  }

  const env = context.env as unknown as Parameters<typeof ssoListPermissionCatalog>[0];
  try {
    const result = action === 'grant'
      ? await ssoGrantMemberPermission(env, token, membershipId, permissionKey)
      : await ssoRevokeMemberPermission(env, token, membershipId, permissionKey);
    if (!result?.success) return rpcFailure(context, result?.reason);
    return apiSuccess(result, context.request);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('members-permissions POST failed:', message);
    return apiError(500, 'INTERNAL_FAILURE', 'Permission change failed.', context.request);
  }
});
