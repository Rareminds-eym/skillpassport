import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../lib/types';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { PagesEnv } from '../../lib/types';
import { isValidOrganizationPhone, normalizeOrganizationPhone, ORGANIZATION_PHONE_ERROR } from '../../../src/shared/lib/organizationPhone';
import { getContextUser, hasPermission } from '../../lib/auth';
import { pickPrimaryRole } from '../../lib/user-roles';
import { apiDbError, apiError, apiSuccess } from '../../lib/response';
import { ROLE_CATEGORIES } from '../../lib/roleCategories';
import { getServiceClient } from '../../lib/supabase';
import { createLogger } from '../../lib/logger';
import { authorizeSeatMemberRemoval, authorizeSeatOrganization, seatRpcError } from '../../lib/seat-access';
import { requireSubscriptionAccess, getServiceSubscriptionOrg, refreshSubscriptionCapacitySnapshot } from '../../shared/lib/subscription-access';
import { subscriptionActionAuthorization } from '../../lib/subscriptions/action';
import {
  ssoAssignMembershipRole,
  ssoCreateMembership,
  ssoGetUserMemberships,
  ssoListRoles,
  ssoRemoveMembershipRole,
} from '../../lib/sso-client';

const logger = createLogger('organization-handler');

function getSupabase(context: AuthenticatedContext) {
  const env = context.env as { SUPABASE_URL: string; SUPABASE_SECRET_KEY: string };
  return getServiceClient(env);
}

function getUserId(context: AuthenticatedContext): string {
  return getContextUser(context).id;
}

async function requireOrganizationWrite(context: AuthenticatedContext, organizationId: string) {
  const access = await requireSubscriptionAccess({ env: context.env as PagesEnv, request: context.request,
    actorId: getUserId(context), subject: { kind: 'organization', id: organizationId }, mode: 'write' });
  return access instanceof Response ? access : null;
}

/** Commercial mutations resolve the organization from the retained subscription. */
async function requireSubscriptionOrganizationWrite(context: AuthenticatedContext, subscriptionId: string) {
  const resolved = await getServiceSubscriptionOrg(context.env as PagesEnv, subscriptionId);
  if (!resolved) return apiError(404, 'NOT_FOUND', 'Subscription not found', context.request);
  const denied = await authorizeSeatOrganization(getSupabase(context), getUserId(context), resolved.organizationId, context.request, true);
  return denied || requireOrganizationWrite(context, resolved.organizationId);
}

type OrganizationType = 'school' | 'college' | 'university';
type MemberType = 'educator' | 'learner';

// ============================================================================
// Access Control Helper
// ============================================================================

/**
 * Verifies that the user is a member of the specified organization
 * @returns Member data with role if user is a member, null otherwise
 */
async function verifyOrgMembership(
  supabase: SupabaseClient,
  userId: string,
  orgId: string
): Promise<{ role: string; status: string } | null> {
  const { data, error } = await supabase
    .from('organization_members')
    .select('role, status')
    .eq('user_id', userId)
    .eq('organization_id', orgId)
    .eq('status', 'active')
    .maybeSingle();

  if (error) {
    console.error('[verifyOrgMembership] Database error:', error);
    return null;
  }

  return data;
}

/**
 * Verifies user has admin privileges (owner or admin role)
 */
function isAdmin(role: string): boolean {
  return role === 'owner' || role === 'admin';
}

/** Platform/system admins may administer any organization profile. */
function isPlatformAdmin(context: AuthenticatedContext): boolean {
  const roles = getContextUser(context).roles ?? [];
  return roles.some((role: string) => (ROLE_CATEGORIES.system as readonly string[]).includes(role));
}

/**
 * Requires the caller to administer the organization: platform admin, the
 * organization's recorded admin, or an owner/admin member. When the org row
 * does not exist yet (local-org creation right after SSO signup), the
 * caller's own organization claim is accepted instead. Returns an error
 * response, or null when authorized.
 */
async function requireOrganizationAdmin(context: AuthenticatedContext, organizationId: unknown): Promise<Response | null> {
  if (!organizationId || typeof organizationId !== 'string') {
    return apiError(400, 'VALIDATION_ERROR', 'organizationId is required', context.request);
  }
  if (isPlatformAdmin(context)) return null;
  const supabase = getSupabase(context);
  const userId = getUserId(context);
  const membership = await verifyOrgMembership(supabase, userId, organizationId);
  if (membership && isAdmin(membership.role)) return null;
  const { data: org, error } = await supabase.from('organizations').select('admin_id').eq('id', organizationId).maybeSingle();
  if (error) return apiDbError(error, context.request);
  if (org?.admin_id === userId) return null;
  const orgClaim = (getContextUser(context) as { org_id?: string }).org_id;
  if (!org && orgClaim && orgClaim === organizationId) return null;
  return apiError(403, 'FORBIDDEN', 'Organization administrator access required', context.request);
}

// ============================================================================
// License Pools
// ============================================================================

async function createPool(context: AuthenticatedContext, body: any) {
  const supabase = getSupabase(context);
  const userId = getUserId(context);
  const { organizationSubscriptionId, organizationId, organizationType, poolName, memberType, allocatedSeats, autoAssignNewMembers, assignmentCriteria } = body;

  // 🔒 SECURITY: Verify user is a member of the organization
  const membership = await verifyOrgMembership(supabase, userId, organizationId);
  if (!membership) {
    return apiError(403, 'FORBIDDEN', 'Not a member of this organization', context.request);
  }

  // 🔒 SECURITY: Only admins can create license pools
  if (!isAdmin(membership.role)) {
    return apiError(403, 'FORBIDDEN', 'Insufficient permissions. Admin role required.', context.request);
  }

  const refreshed = await refreshSubscriptionCapacitySnapshot(context.env as PagesEnv, organizationSubscriptionId);
  if (!refreshed) return apiError(503, 'SUBSCRIPTION_UNAVAILABLE', 'Unable to verify subscription capacity.', context.request);
  const resolvedSub = await getServiceSubscriptionOrg(context.env as PagesEnv, organizationSubscriptionId);
  const subscription = resolvedSub && resolvedSub.organizationId === organizationId
    ? { seat_count: resolvedSub.seatCount ?? 0 } : null;

  if (!Number.isInteger(allocatedSeats) || allocatedSeats < 1) return apiError(400, 'VALIDATION_ERROR', 'Allocated seats must be a positive integer', context.request);
  const availableSeats = subscription ? subscription.seat_count : 0;
  if (!subscription || availableSeats < allocatedSeats) {
    return apiError(400, 'VALIDATION_ERROR', 'Insufficient available seats in subscription', context.request);
  }
  // Capacity is subscription-wide: seats already allocated to other pools
  // of the same subscription count against the new pool.
  const { data: existingPools, error: poolsError } = await supabase
    .from('license_pools')
    .select('allocated_seats')
    .eq('organization_subscription_id', organizationSubscriptionId)
    .eq('is_active', true);
  if (poolsError) throw poolsError;
  const alreadyAllocated = (existingPools ?? []).reduce((sum: number, pool: { allocated_seats?: number }) => sum + (Number(pool.allocated_seats) || 0), 0);
  if (alreadyAllocated + allocatedSeats > availableSeats) {
    return apiError(400, 'VALIDATION_ERROR', 'Allocated seats exceed subscription capacity', context.request);
  }
  const accessDenied = await requireOrganizationWrite(context, organizationId);
  if (accessDenied) return accessDenied;

  const { data, error } = await supabase
    .from('license_pools')
    .insert({
      organization_subscription_id: organizationSubscriptionId,
      organization_id: organizationId,
      organization_type: organizationType,
      pool_name: poolName,
      member_type: memberType,
      allocated_seats: allocatedSeats,
      assigned_seats: 0,
      auto_assign_new_members: autoAssignNewMembers || false,
      assignment_criteria: assignmentCriteria || {},
      is_active: true,
      created_by: userId,
    })
    .select()
    .single();

  if (error) throw error;
  return apiSuccess(data, context.request);
}

async function getLicensePools(context: AuthenticatedContext) {
  const supabase = getSupabase(context);
  const userId = getUserId(context);
  const url = new URL(context.request.url);
  const orgId = url.searchParams.get('orgId');
  const orgType = url.searchParams.get('orgType');
  if (!orgId) return apiError(400, 'VALIDATION_ERROR', 'orgId is required', context.request);

  // 🔒 SECURITY: Verify user is a member of the organization
  const membership = await verifyOrgMembership(supabase, userId, orgId);
  if (!membership) {
    return apiError(403, 'FORBIDDEN', 'Not a member of this organization', context.request);
  }

  let query = supabase.from('license_pools').select('*').eq('organization_id', orgId);
  if (orgType) query = query.eq('organization_type', orgType);
  const { data, error } = await query.order('created_at', { ascending: false });
  if (error) throw error;
  const enriched = await enrichPoolAssignedSeats(supabase, data || []);
  return apiSuccess(enriched, context.request);
}

async function updatePoolAllocation(context: AuthenticatedContext, body: any) {
  const supabase = getSupabase(context);
  const { poolId, newAllocation } = body;

  const { data: pool } = await supabase.from('license_pools').select('*').eq('id', poolId).single();
  if (!pool) return apiError(404, 'NOT_FOUND', 'License pool not found', context.request);
  const denied = await authorizeSeatOrganization(supabase, getUserId(context), pool.organization_id, context.request, true);
  if (denied) return denied;
  const accessDenied = await requireOrganizationWrite(context, pool.organization_id);
  if (accessDenied) return accessDenied;
  if (!Number.isInteger(newAllocation) || newAllocation < 1) return apiError(400, 'VALIDATION_ERROR', 'Allocation must be a positive integer', context.request);
  if (newAllocation < pool.assigned_seats) {
    return apiError(400, 'VALIDATION_ERROR', `Cannot reduce allocation below assigned seats (${pool.assigned_seats})`, context.request);
  }
  const refreshed = await refreshSubscriptionCapacitySnapshot(context.env as PagesEnv, pool.organization_subscription_id);
  if (!refreshed) return apiError(503, 'SUBSCRIPTION_UNAVAILABLE', 'Unable to verify subscription capacity.', context.request);
  const resolvedSub = await getServiceSubscriptionOrg(context.env as PagesEnv, pool.organization_subscription_id);
  if (!resolvedSub) return apiError(404, 'NOT_FOUND', 'Subscription not found', context.request);
  const subscription = { seat_count: resolvedSub.seatCount ?? 0 };
  const { data: otherPools, error: poolsError } = await supabase
    .from('license_pools')
    .select('allocated_seats')
    .eq('organization_subscription_id', pool.organization_subscription_id)
    .eq('is_active', true)
    .neq('id', poolId);
  if (poolsError) throw poolsError;
  const othersAllocated = (otherPools ?? []).reduce((sum: number, other: { allocated_seats?: number }) => sum + (Number(other.allocated_seats) || 0), 0);
  if (othersAllocated + newAllocation > Number(subscription.seat_count)) {
    return apiError(400, 'VALIDATION_ERROR', 'Allocated seats exceed subscription capacity', context.request);
  }

  const { data, error } = await supabase.from('license_pools').update({ allocated_seats: newAllocation, updated_at: new Date().toISOString() }).eq('id', poolId).select().single();
  if (error) throw error;
  return apiSuccess(data, context.request);
}

async function mutateLicense(context: AuthenticatedContext, body: Record<string, string>, operation: 'assign' | 'revoke' | 'transfer') {
  const supabase = getSupabase(context);
  if ((operation === 'assign' && (!body.poolId || !body.userId)) ||
      (operation === 'revoke' && !body.assignmentId) ||
      (operation === 'transfer' && (!body.fromUserId || !body.toUserId || !body.organizationSubscriptionId))) {
    return apiError(400, 'VALIDATION_ERROR', 'Required license identifiers are missing', context.request);
  }
  // Resolve scope from the persisted resource. The caller's subscription or
  // organization fields are never an authority for this lifecycle decision.
  const resource = operation === 'assign'
    ? await supabase.from('license_pools').select('organization_id,member_type,organization_subscription_id').eq('id', body.poolId).maybeSingle()
    : operation === 'revoke'
      ? await supabase.from('license_assignments').select('organization_subscription_id').eq('id', body.assignmentId).maybeSingle()
      : await supabase.from('license_assignments').select('organization_subscription_id,member_type')
        .eq('user_id', body.fromUserId).eq('organization_subscription_id', body.organizationSubscriptionId).eq('status', 'active').maybeSingle();
  if (resource.error) return seatRpcError(resource.error, context.request);
  if (!resource.data) return apiError(404, 'NOT_FOUND', 'License or pool not found', context.request);
  let organizationId = resource.data.organization_id;
  if (operation !== 'assign') {
    const resolved = await getServiceSubscriptionOrg(context.env as PagesEnv, resource.data.organization_subscription_id);
    if (!resolved) return apiError(404, 'NOT_FOUND', 'Subscription not found', context.request);
    organizationId = resolved.organizationId;
  }
  const denied = await authorizeSeatOrganization(supabase, getUserId(context), organizationId, context.request, true);
  if (denied) return denied;
  const includedLearner = operation !== 'revoke' && resource.data.member_type === 'learner';
  if (operation !== 'revoke' && !['learner', 'educator'].includes(resource.data.member_type)) {
    return apiError(503, 'UNAVAILABLE', 'Persisted license member type unavailable', context.request);
  }
  const access = await requireSubscriptionAccess({ env: context.env as PagesEnv, request: context.request,
    actorId: getUserId(context), subject: { kind: 'organization', id: organizationId }, mode: 'write',
    ...(includedLearner ? { actionKey: 'organization.learner.assign' } : {}) });
  if (access instanceof Response) return access;
  if (includedLearner && (!('binding' in access) || access.grant.type !== 'numeric_limit'
    || access.binding.quota?.period !== 'concurrent' || access.binding.quota.countingEvent !== 'learner_assignment'
    || access.context.state.id !== resource.data.organization_subscription_id)) {
    return apiError(503, 'UNAVAILABLE', 'Included learner capacity configuration unavailable', context.request);
  }
  // Existing owner repeats membership checks under its locks and performs the
  // assignment/counter changes atomically. This guard does not reserve capacity.
  const refreshed = await refreshSubscriptionCapacitySnapshot(context.env as PagesEnv, resource.data.organization_subscription_id);
  if (!refreshed) return apiError(503, 'SUBSCRIPTION_UNAVAILABLE', 'Unable to verify subscription capacity.', context.request);
  const { data, error } = await supabase.rpc(includedLearner ? 'manage_subscription_learner_license' : 'manage_organization_license', {
    p_operation: operation, p_actor: getUserId(context), p_pool: body.poolId || null,
    p_target: operation === 'transfer' ? body.toUserId : body.userId || null,
    p_assignment: body.assignmentId || null, p_source_user: body.fromUserId || null,
    p_subscription: body.organizationSubscriptionId || null, p_reason: body.reason || null,
    ...(includedLearner && 'binding' in access ? { p_authorization: subscriptionActionAuthorization(access) } : {}),
  });
  if (error) return seatRpcError(error, context.request);
  return apiSuccess(data, context.request);
}

const assignLicense = (context: AuthenticatedContext, body: Record<string, string>) => mutateLicense(context, body, 'assign');
const unassignLicense = (context: AuthenticatedContext, body: Record<string, string>) => mutateLicense(context, body, 'revoke');
const transferLicense = (context: AuthenticatedContext, body: Record<string, string>) => mutateLicense(context, body, 'transfer');

async function getUserAssignments(context: AuthenticatedContext) {
  const supabase = getSupabase(context);
  const url = new URL(context.request.url);
  const userId = url.searchParams.get('userId');
  if (!userId) return apiError(400, 'VALIDATION_ERROR', 'userId is required', context.request);
  if (userId !== getUserId(context)) return apiError(403, 'FORBIDDEN', 'Only your own assignments may be requested', context.request);

  const { data, error } = await supabase.from('license_assignments').select('*').eq('user_id', userId).order('created_at', { ascending: false });
  if (error) throw error;
  return apiSuccess(data || [], context.request);
}

async function getPoolAssignments(context: AuthenticatedContext) {
  const supabase = getSupabase(context);
  const url = new URL(context.request.url);
  const poolId = url.searchParams.get('poolId');
  if (!poolId) return apiError(400, 'VALIDATION_ERROR', 'poolId is required', context.request);
  const { data: pool, error: poolError } = await supabase.from('license_pools').select('organization_id').eq('id', poolId).maybeSingle();
  if (poolError) throw poolError;
  if (!pool) return apiError(404, 'NOT_FOUND', 'License pool not found', context.request);
  const denied = await authorizeSeatOrganization(supabase, getUserId(context), pool.organization_id, context.request);
  if (denied) return denied;

  const { data, error } = await supabase.from('license_assignments').select('*').eq('license_pool_id', poolId).order('created_at', { ascending: false });
  if (error) throw error;
  return apiSuccess(data || [], context.request);
}

async function configureAutoAssignment(context: AuthenticatedContext, body: any) {
  const supabase = getSupabase(context);
  const { poolId, criteria, enabled } = body;
  const { data: pool, error: poolError } = await supabase.from('license_pools').select('organization_id').eq('id', poolId).maybeSingle();
  if (poolError) throw poolError;
  if (!pool) return apiError(404, 'NOT_FOUND', 'License pool not found', context.request);
  const denied = await authorizeSeatOrganization(supabase, getUserId(context), pool.organization_id, context.request, true);
  if (denied) return denied;
  const accessDenied = await requireOrganizationWrite(context, pool.organization_id);
  if (accessDenied) return accessDenied;
  if (typeof enabled !== 'boolean') return apiError(400, 'VALIDATION_ERROR', 'enabled must be boolean', context.request);

  const { data, error } = await supabase.from('license_pools').update({ auto_assign_new_members: enabled, assignment_criteria: criteria, updated_at: new Date().toISOString() }).eq('id', poolId).select().single();
  if (error) throw error;
  return apiSuccess(data, context.request);
}

// ============================================================================
// Organization Invitations
// ============================================================================

async function inviteMember(context: AuthenticatedContext, body: any) {
  const supabase = getSupabase(context);
  const user = getUserId(context);
  const { organizationId, organizationType, email, memberType, autoAssignSubscription, licensePoolId, invitationMessage, metadata } = body;

  // Educator invitations are sent through SSO (single source of truth), never through this path.
  if (memberType === 'educator') {
    return apiError(400, 'VALIDATION_ERROR', 'Educator invitations are sent through SSO. Use the Invitations tab to send an educator invite.', context.request);
  }
  if (memberType !== 'learner') {
    return apiError(400, 'VALIDATION_ERROR', 'memberType must be learner', context.request);
  }

  // 🔒 SECURITY: Verify user is a member of the organization
  const membership = await verifyOrgMembership(supabase, user, organizationId);
  if (!membership) {
    return apiError(403, 'FORBIDDEN', 'Not a member of this organization', context.request);
  }

  // 🔒 SECURITY: Inviting requires the member.invite permission (seeded to
  // org owner/admin roles; grantable per-member by admins). Membership above
  // scopes the check to this organization.
  if (!hasPermission(getContextUser(context), 'member.invite')) {
    return apiError(403, 'FORBIDDEN', 'Insufficient permissions. Admin role required to send invitations.', context.request);
  }

  const accessDenied = await requireOrganizationWrite(context, organizationId);
  if (accessDenied) return accessDenied;

  const { data: existing } = await supabase.from('organization_invitations').select('*').eq('organization_id', organizationId).eq('invitee_email', email.toLowerCase()).eq('status', 'pending').maybeSingle();
  if (existing) return apiError(409, 'DUPLICATE', 'An invitation is already pending for this email', context.request);

  // TODO(12.1 review): NOT an authz allow/deny — `invited_by_role` is audit
  // metadata recording the inviter's role. It reads the current user's single
  // shadow `users.role`; converting to the JWT `roles[]` would require selecting a
  // primary role (a semantic change). Deferred; flagged for review.
  const invitedByRole = pickPrimaryRole(getContextUser(context).roles) || 'school_admin';
  const inviteeRole = 'learner';
  const invitationToken = Array.from({ length: 64 }, () => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'.charAt(Math.floor(Math.random() * 62))).join('');
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

  const { data: invitation, error } = await supabase.from('organization_invitations').insert({ organization_id: organizationId, organization_type: organizationType, invitee_email: email.toLowerCase(), invitee_role: inviteeRole, invited_by: user, invited_by_role: invitedByRole, license_pool_id: autoAssignSubscription ? licensePoolId : null, status: 'pending', invitation_token: invitationToken, expires_at: expiresAt, invitation_message: invitationMessage, metadata: metadata || {} }).select().single();
  if (error) throw error;
  return apiSuccess(invitation, context.request);
}

async function resendInvitation(context: AuthenticatedContext, body: any) {
  const supabase = getSupabase(context);
  const { invitationId } = body;

  const { data: invitation, error } = await supabase.from('organization_invitations').select('*').eq('id', invitationId).single();
  if (error || !invitation) return apiError(404, 'NOT_FOUND', 'Invitation not found', context.request);
  const denied = await requireOrganizationAdmin(context, invitation.organization_id);
  if (denied) return denied;
  if (invitation.status !== 'pending') return apiError(400, 'VALIDATION_ERROR', 'Can only resend pending invitations', context.request);
  if (isEducatorInvitation(invitation)) return educatorInviteRetired(context);

  const newToken = Array.from({ length: 64 }, () => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'.charAt(Math.floor(Math.random() * 62))).join('');
  const newExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const { error: updateError } = await supabase.from('organization_invitations').update({ invitation_token: newToken, expires_at: newExpiresAt, updated_at: new Date().toISOString() }).eq('id', invitationId);
  if (updateError) throw updateError;
  return apiSuccess({ invitation_token: newToken }, context.request);
}

async function cancelInvitation(context: AuthenticatedContext, body: any) {
  const supabase = getSupabase(context);
  const user = getUserId(context);
  const { invitationId } = body;

  const { data: invitation, error: loadError } = await supabase.from('organization_invitations').select('organization_id').eq('id', invitationId).maybeSingle();
  if (loadError) throw loadError;
  if (!invitation) return apiError(404, 'NOT_FOUND', 'Invitation not found', context.request);
  const denied = await requireOrganizationAdmin(context, invitation.organization_id);
  if (denied) return denied;

  const { error } = await supabase.from('organization_invitations').update({ status: 'cancelled', cancelled_at: new Date().toISOString(), cancelled_by: user, updated_at: new Date().toISOString() }).eq('id', invitationId).eq('status', 'pending');
  if (error) throw error;
  return apiSuccess({ success: true }, context.request);
}

const EDUCATOR_INVITE_RETIRED_MESSAGE = 'Educator invitations are now sent by email through the central sign-in service. Ask your administrator to send a new invitation.';

function isEducatorInvitation(invitation: { invitee_role?: string | null }): boolean {
  return typeof invitation.invitee_role === 'string' && invitation.invitee_role.includes('educator');
}

function educatorInviteRetired(context: AuthenticatedContext) {
  return apiError(410, 'EDUCATOR_INVITE_RETIRED', EDUCATOR_INVITE_RETIRED_MESSAGE, context.request);
}

async function acceptInvitation(context: AuthenticatedContext, body: any) {
  const supabase = getSupabase(context);
  // The accepting user is always the authenticated session user; body.userId is never read.
  const user = getContextUser(context);
  const token = body?.token;
  if (typeof token !== 'string' || token.length === 0 || token.length > 128) {
    return apiError(400, 'VALIDATION_ERROR', 'A valid invitation token is required', context.request);
  }

  const { data: invitation, error } = await supabase.from('organization_invitations').select('*').eq('invitation_token', token).eq('status', 'pending').single();
  if (error || !invitation) return apiError(404, 'NOT_FOUND', 'Invalid or expired invitation', context.request);

  if (new Date(invitation.expires_at) < new Date()) {
    await supabase.from('organization_invitations').update({ status: 'expired' }).eq('id', invitation.id);
    return apiError(410, 'EXPIRED', 'Invitation has expired', context.request);
  }

  if (isEducatorInvitation(invitation)) return educatorInviteRetired(context);

  // The invitation is bound to an email address: the session user must own it.
  if (!user.email || user.email.toLowerCase() !== String(invitation.invitee_email ?? '').toLowerCase()) {
    logger.warn('acceptInvitation: session email does not match invitation', { userId: user.id, invitationId: invitation.id });
    return apiError(403, 'FORBIDDEN', 'This invitation was sent to a different email address', context.request);
  }

  if (invitation.license_pool_id) {
    const { data, error: acceptanceError } = await supabase.rpc('accept_organization_learner_invitation', {
      p_invitation: invitation.id, p_actor: user.id, p_email: user.email,
    });
    if (acceptanceError) return seatRpcError(acceptanceError, context.request);
    return apiSuccess(data, context.request);
  }

  // Claim first: only one concurrent request can move the row out of 'pending'.
  const { data: claimed, error: updateError } = await supabase.from('organization_invitations')
    .update({ status: 'accepted', accepted_at: new Date().toISOString(), accepted_by_user_id: user.id, updated_at: new Date().toISOString() })
    .eq('id', invitation.id)
    .eq('status', 'pending')
    .select('id');
  if (updateError) throw updateError;
  if (!claimed || claimed.length === 0) {
    return apiError(409, 'ALREADY_ACCEPTED', 'This invitation has already been accepted', context.request);
  }

  // Map invitee_role to SSO role for organization_members
  let memberRole = 'member';
  if (invitation.invitee_role === 'owner') memberRole = 'owner';
  else if (invitation.invitee_role.includes('admin')) memberRole = 'admin';

  const { error: omError } = await supabase
    .from('organization_members')
    .upsert({
      user_id: user.id,
      organization_id: invitation.organization_id,
      role: memberRole,
      status: 'active',
    }, { onConflict: 'user_id, organization_id' });
  if (omError) console.error('[accept-invitation] Failed to upsert organization_members:', omError);

  await linkUserToOrganization(supabase, user.id, invitation.organization_id, invitation.organization_type, invitation.invitee_role, invitation.invitee_email);

  // SSO is the source of truth for membership (the permissions panel and JWT
  // claims read it); app-side rows alone leave invited members invisible to
  // SSO-backed screens. Ensure the SSO membership + role, mirroring the
  // recruitment invitations accept flow. Fail-soft: the claim is already
  // consumed, so a transient SSO failure must not fail the user's accept.
  try {
    const ssoEnv = context.env as PagesEnv;
    if (ssoEnv?.SSO_SERVICE) {
      const { memberships } = await ssoGetUserMemberships(ssoEnv as never, user.id);
      const existing = memberships?.find((m: any) => m.org_id === invitation.organization_id);
      if (!existing) {
        const created = await ssoCreateMembership(ssoEnv as never, {
          user_id: user.id,
          org_id: invitation.organization_id,
          status: 'active',
        });
        const inviteeRole = String(invitation.invitee_role ?? '');
        const ssoRoleName = inviteeRole === 'owner' ? 'owner'
          : inviteeRole.includes('admin') ? 'admin'
          : inviteeRole.includes('learner') ? 'learner'
          : 'member';
        const { roles } = await ssoListRoles(ssoEnv as never);
        const roleRow = roles?.find((r: any) => r.name === ssoRoleName);
        if (roleRow && created?.id) {
          await ssoAssignMembershipRole(ssoEnv as never, {
            membership_id: created.id,
            role_id: roleRow.id,
          });
        }
      }
    }
  } catch (ssoError) {
    logger.error('acceptInvitation: SSO membership ensure failed', {
      invitationId: invitation.id, userId: user.id, error: String(ssoError),
    });
  }

  return apiSuccess(invitation, context.request);
}

async function linkUserToOrganization(supabase: any, userId: string, organizationId: string, organizationType: string, inviteeRole: string, inviteeEmail?: string) {
  const isLearner = inviteeRole.includes('learner');
  const memberUpdateData: Record<string, any> = {};
  if (organizationType === 'school') memberUpdateData.school_id = organizationId;
  else if (organizationType === 'college' || organizationType === 'university') memberUpdateData.college_id = organizationId;

  if (isLearner && Object.keys(memberUpdateData).length > 0) {
    const { data: updatedByUserId } = await supabase.from('learners').update(memberUpdateData).eq('user_id', userId).select('id');
    if ((!updatedByUserId || updatedByUserId.length === 0) && inviteeEmail) {
      await supabase.from('learners').update({ ...memberUpdateData, user_id: userId }).eq('email', inviteeEmail.toLowerCase()).select('id');
    }
  }

  await supabase.from('users').update({ organizationId: organizationId }).eq('id', userId);
}

async function getPendingInvitations(context: AuthenticatedContext) {
  const supabase = getSupabase(context);
  const userId = getUserId(context);
  const url = new URL(context.request.url);
  const orgId = url.searchParams.get('orgId');
  const orgType = url.searchParams.get('orgType');
  if (!orgId) return apiError(400, 'VALIDATION_ERROR', 'orgId is required', context.request);

  // 🔒 SECURITY: Verify user is a member of the organization
  const membership = await verifyOrgMembership(supabase, userId, orgId);
  if (!membership) {
    return apiError(403, 'FORBIDDEN', 'Not a member of this organization', context.request);
  }

  let query = supabase.from('organization_invitations').select('*').eq('organization_id', orgId).eq('status', 'pending').order('created_at', { ascending: false });
  if (orgType) query = query.eq('organization_type', orgType);
  const { data, error } = await query;
  if (error) throw error;
  return apiSuccess(data || [], context.request);
}

async function getAllInvitations(context: AuthenticatedContext) {
  const supabase = getSupabase(context);
  const userId = getUserId(context);
  const url = new URL(context.request.url);
  const orgId = url.searchParams.get('orgId');
  const status = url.searchParams.get('status');
  const memberType = url.searchParams.get('memberType');
  const limit = url.searchParams.get('limit') ? parseInt(url.searchParams.get('limit')!) : undefined;
  if (!orgId) return apiError(400, 'VALIDATION_ERROR', 'orgId is required', context.request);

  // 🔒 SECURITY: Verify user is a member of the organization
  const membership = await verifyOrgMembership(supabase, userId, orgId);
  if (!membership) {
    return apiError(403, 'FORBIDDEN', 'Not a member of this organization', context.request);
  }

  let query = supabase.from('organization_invitations').select('*').eq('organization_id', orgId).order('created_at', { ascending: false });
  if (status) query = query.eq('status', status);
  if (memberType) query = query.eq('invitee_role', memberType);
  if (limit) query = query.limit(limit);
  const { data, error } = await query;
  if (error) throw error;
  return apiSuccess(data || [], context.request);
}

async function getInvitationByToken(context: AuthenticatedContext) {
  const supabase = getSupabase(context);
  const url = new URL(context.request.url);
  const token = url.searchParams.get('token');
  if (!token) return apiError(400, 'VALIDATION_ERROR', 'token is required', context.request);

  const { data, error } = await supabase.from('organization_invitations').select('*').eq('invitation_token', token).single();
  if (error) return apiSuccess(null, context.request);
  const organization = await supabase.from('organizations').select('name').eq('id', data.organization_id).maybeSingle();
  if (organization.error) throw organization.error;
  return apiSuccess({ ...data, organization_name: organization.data?.name ?? null }, context.request);
}

async function getInvitationStats(context: AuthenticatedContext) {
  const supabase = getSupabase(context);
  const url = new URL(context.request.url);
  const orgId = url.searchParams.get('orgId');
  if (!orgId) return apiError(400, 'VALIDATION_ERROR', 'orgId is required', context.request);

  const membership = await verifyOrgMembership(supabase, getUserId(context), orgId);
  if (!membership) return apiError(403, 'FORBIDDEN', 'Not a member of this organization', context.request);

  const { data, error } = await supabase.from('organization_invitations').select('status').eq('organization_id', orgId);
  if (error) throw error;

  const stats = { total: data?.length || 0, pending: 0, accepted: 0, expired: 0, cancelled: 0, acceptanceRate: 0 };
  (data || []).forEach((inv: any) => { if (stats[inv.status as keyof typeof stats] !== undefined) (stats[inv.status as keyof typeof stats] as number)++; });
  const completed = stats.accepted + stats.expired + stats.cancelled;
  stats.acceptanceRate = completed > 0 ? Math.round((stats.accepted / completed) * 100) : 0;
  return apiSuccess(stats, context.request);
}

async function getOrganizationNameHandler(context: AuthenticatedContext) {
  const supabase = getSupabase(context);
  const url = new URL(context.request.url);
  const orgId = url.searchParams.get('orgId');
  if (!orgId) return apiError(400, 'VALIDATION_ERROR', 'orgId is required', context.request);

  const { data, error } = await supabase.from('organizations').select('name').eq('id', orgId).maybeSingle();
  if (error) throw error;
  return apiSuccess(data?.name || '', context.request);
}

async function searchOrganizationsHandler(context: AuthenticatedContext) {
  const supabase = getSupabase(context);
  const url = new URL(context.request.url);
  const searchTerm = url.searchParams.get('searchTerm') || '';
  const orgType = url.searchParams.get('orgType');

  if (!orgType) return apiError(400, 'VALIDATION_ERROR', 'orgType is required', context.request);

  const { data, error } = await supabase.from('organizations').select('name, state, city').eq('organization_type', orgType).ilike('name', `%${searchTerm}%`).limit(10);
  if (error) throw error;
  return apiSuccess(data || [], context.request);
}

async function expireOldInvitations(context: AuthenticatedContext) {
  if (!isPlatformAdmin(context)) {
    return apiError(403, 'FORBIDDEN', 'Platform administrator access required', context.request);
  }
  const supabase = getSupabase(context);
  const { data, error } = await supabase.from('organization_invitations').update({ status: 'expired', updated_at: new Date().toISOString() }).eq('status', 'pending').lt('expires_at', new Date().toISOString()).select();
  if (error) throw error;
  return apiSuccess({ count: data?.length || 0 }, context.request);
}

// ============================================================================
// Organization CRUD
// ============================================================================

async function createOrganizationHandler(context: AuthenticatedContext, body: any) {
  const env = context.env as PagesEnv;
  
  // Extract organization data
  const { action: _action, ...orgFields } = body;
  
  try {
    // Validate SSO service availability
    if (!env.SSO_SERVICE) {
      console.error('[organization] SSO_SERVICE not configured in environment');
      return apiError(500, 'SERVICE_UNAVAILABLE', 'SSO service not configured', context.request);
    }

    const user = getContextUser(context);
    const userId = getUserId(context);
    
    // Validate required fields
    if (typeof orgFields.name !== 'string' || !orgFields.name.trim()) {
      return apiError(400, 'VALIDATION_ERROR', 'Organization name is required', context.request);
    }
    
    if (!orgFields.organization_type) {
      return apiError(400, 'VALIDATION_ERROR', 'Organization type is required', context.request);
    }
    
    if (!['school', 'college', 'university'].includes(orgFields.organization_type)) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid organization type. Must be school, college, or university', context.request);
    }

    if (!user.roles?.includes(`${orgFields.organization_type}_admin`)) {
      return apiError(403, 'FORBIDDEN', 'Only the matching institution admin can complete registration', context.request);
    }

    // Institution profile data belongs in the existing SkillPassport columns.
    // SSO owns the organization identity and its canonical name.
    const profile: Record<string, unknown> = {
      name: orgFields.name.trim(), organization_type: orgFields.organization_type, admin_id: userId,
    };
    for (const field of ['address', 'city', 'state', 'country', 'phone', 'email', 'website']) {
      if (orgFields[field] !== undefined) {
        if (typeof orgFields[field] !== 'string') return apiError(400, 'VALIDATION_ERROR', `${field} must be text`, context.request);
        profile[field] = field === 'phone' ? normalizeOrganizationPhone(orgFields[field]) : orgFields[field].trim();
      }
    }
    if ((profile.name as string).length < 3 || (profile.name as string).length > 200 || !profile.city || !profile.state) {
      return apiError(400, 'VALIDATION_ERROR', 'Institution name, city and state are required', context.request);
    }
    if (typeof profile.phone === 'string' && !isValidOrganizationPhone(profile.phone)) {
      return apiError(400, 'VALIDATION_ERROR', ORGANIZATION_PHONE_ERROR, context.request);
    }
    const saveProfile = async (id: string) => {
      const { error } = await getSupabase(context).from('organizations').upsert({
        ...profile, id, updated_at: new Date().toISOString(),
      }, { onConflict: 'id' });
      if (error) return apiError(503, 'REGISTRATION_SAVE_FAILED', 'Institution details could not be saved. Retry registration; do not make another payment.', context.request);
      return apiSuccess({ ...profile, id }, context.request);
    };
    
    if (!userId) {
      return apiError(401, 'UNAUTHORIZED', 'User authentication required', context.request);
    }
    
    // Check if user already has an org (from signup)
    const existingOrgId = user?.org_id;
    
    if (existingOrgId) {
      console.log(`[organization] Updating existing org ${existingOrgId}`);
      
      try {
        const updateResult = await env.SSO_SERVICE.updateOrganization({
          id: existingOrgId,
          name: profile.name as string,
        });
        
        if (!updateResult.success) {
          const errorMsg = updateResult.error || 'Failed to update organization in SSO';
          console.error(`[organization] SSO update failed: ${errorMsg}`);
          return apiError(500, 'SSO_UPDATE_FAILED', errorMsg, context.request);
        }
        
        return await saveProfile(existingOrgId);
      } catch (ssoError) {
        const errorMsg = ssoError instanceof Error ? ssoError.message : 'Unknown SSO error';
        console.error(`[organization] SSO update exception:`, ssoError);
        return apiError(500, 'SSO_ERROR', `Failed to update organization: ${errorMsg}`, context.request);
      }
    }
    
    // Create new organization
    console.log(`[organization] Creating new organization for user ${userId}`);
    
    try {
      const ssoResult = await env.SSO_SERVICE.createOrganization({
        name: profile.name as string,
        slug: orgFields.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || `org-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        created_by: userId,
        metadata: {
          organization_type: orgFields.organization_type
        }
      });
      
      if (!ssoResult.success) {
        const errorMsg = ssoResult.error || 'Failed to create organization in SSO';
        console.error(`[organization] SSO creation failed: ${errorMsg}`);
        return apiError(500, 'SSO_CREATE_FAILED', errorMsg, context.request);
      }
      
      if (!ssoResult.org_id) {
        console.error('[organization] SSO did not return org_id');
        return apiError(500, 'SSO_INVALID_RESPONSE', 'SSO did not return organization ID', context.request);
      }
      
      console.log(`[organization] Successfully created org ${ssoResult.org_id} in SSO`);
      
      return await saveProfile(ssoResult.org_id);
    } catch (ssoError) {
      const errorMsg = ssoError instanceof Error ? ssoError.message : 'Unknown SSO error';
      console.error(`[organization] SSO creation exception:`, ssoError);
      return apiError(500, 'SSO_ERROR', `Failed to create organization: ${errorMsg}`, context.request);
    }
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : 'Unknown error';
    console.error(`[organization] Unexpected error in createOrganizationHandler:`, err);
    return apiError(500, 'INTERNAL_ERROR', `Organization creation failed: ${errorMsg}`, context.request);
  }
}

async function updateOrganizationHandler(context: AuthenticatedContext, body: any) {
  const supabase = getSupabase(context);
  // Exclude 'action' and 'id' from updates - these are routing/identifier fields, not data columns
  const { id, action, ...updates } = body;

  if (!id || typeof id !== 'string') {
    return apiError(400, 'VALIDATION_ERROR', 'id is required', context.request);
  }
  const denied = await requireOrganizationAdmin(context, id);
  if (denied) return denied;

  // Ownership/audit fields are never client-writable through profile updates.
  const safeUpdates: Record<string, any> = { ...updates };
  delete safeUpdates.admin_id;
  delete safeUpdates.created_by;
  delete safeUpdates.created_at;
  delete safeUpdates.deleted_at;

  if (Object.prototype.hasOwnProperty.call(safeUpdates, 'phone')) {
    // The phone is optional; null is another way to clear it.
    if (safeUpdates.phone === null) safeUpdates.phone = '';
    if (typeof safeUpdates.phone !== 'string') {
      return apiError(400, 'VALIDATION_ERROR', 'phone must be text', context.request);
    }
    const normalizedPhone = normalizeOrganizationPhone(safeUpdates.phone);
    if (isValidOrganizationPhone(normalizedPhone)) {
      safeUpdates.phone = normalizedPhone;
    } else {
      const { data: existingOrg, error: phoneLookupError } = await supabase.from('organizations')
        .select('phone').eq('id', id).maybeSingle();
      if (phoneLookupError) return apiDbError(phoneLookupError, context.request);
      if (!existingOrg) return apiError(404, 'NOT_FOUND', 'Organization not found', context.request);
      if (safeUpdates.phone !== existingOrg.phone) {
        return apiError(400, 'VALIDATION_ERROR', ORGANIZATION_PHONE_ERROR, context.request);
      }
      // Preserve an unchanged legacy value without writing it back over newer data.
      delete safeUpdates.phone;
    }
  }

  if (safeUpdates.metadata && typeof safeUpdates.metadata === 'object' && !Array.isArray(safeUpdates.metadata)) {
    const { data: existingOrg, error: existingError } = await supabase
      .from('organizations')
      .select('metadata')
      .eq('id', id)
      .maybeSingle();

    if (existingError) throw existingError;

    safeUpdates.metadata = {
      ...((existingOrg?.metadata as Record<string, unknown>) || {}),
      ...safeUpdates.metadata,
    };
  }

  const { data, error } = await supabase.from('organizations').update({ ...safeUpdates, updated_at: new Date().toISOString() }).eq('id', id).select().single();
  if (error) throw error;
  return apiSuccess(data, context.request);
}

async function deleteOrganizationHandler(context: AuthenticatedContext, body: any) {
  const supabase = getSupabase(context);
  const { id } = body;
  if (!id || typeof id !== 'string') {
    return apiError(400, 'VALIDATION_ERROR', 'id is required', context.request);
  }
  const denied = await requireOrganizationAdmin(context, id);
  if (denied) return denied;
  const { error } = await supabase.from('organizations').delete().eq('id', id);
  if (error) throw error;
  return apiSuccess({ success: true }, context.request);
}

async function createLocalOrganizationHandler(context: AuthenticatedContext, body: any) {
  const supabase = getSupabase(context);
  const userId = getUserId(context);
  const { p_organization_id, p_organization_name, p_recruitment_enabled, p_max_recruiters } = body;

  const denied = await requireOrganizationAdmin(context, p_organization_id);
  if (denied) return denied;
  if (p_max_recruiters !== undefined && (!Number.isSafeInteger(p_max_recruiters) || p_max_recruiters <= 0)) {
    return apiError(400, 'VALIDATION_ERROR', 'p_max_recruiters must be a positive integer', context.request);
  }

  console.log('[createLocalOrganizationHandler] Calling create_local_organization with:', {
    p_organization_id,
    p_organization_name,
    p_recruitment_enabled: p_recruitment_enabled ?? true,
    p_max_recruiters: p_max_recruiters ?? 10,
    p_created_by_user_id: userId,
  });

  const { data, error } = await supabase.rpc('create_local_organization', {
    p_organization_id,
    p_organization_name,
    p_recruitment_enabled: p_recruitment_enabled ?? true,
    p_max_recruiters: p_max_recruiters ?? 10,
    p_created_by_user_id: userId,
  });

  if (error) {
    console.error('[createLocalOrganizationHandler] Database error:', error);
    throw error;
  }

  console.log('[createLocalOrganizationHandler] Success:', data);
  return apiSuccess(data, context.request);
}

async function createOrganizationRecruitmentSettingsHandler(context: AuthenticatedContext, body: any) {
  const supabase = getSupabase(context);
  const { p_organization_id, p_industry, p_company_size, p_admin_name, p_phone, p_email, p_address } = body;
  const denied = await requireOrganizationAdmin(context, p_organization_id);
  if (denied) return denied;
  const { data, error } = await supabase.rpc('create_organization_recruitment_settings', {
    p_organization_id,
    p_industry,
    p_company_size,
    p_admin_name,
    p_phone: p_phone || null,
    p_email,
    p_address,
  });
  if (error) throw error;
  return apiSuccess(data, context.request);
}

async function checkOrganizationNameExistsHandler(context: AuthenticatedContext) {
  const supabase = getSupabase(context);
  const url = new URL(context.request.url);
  const name = url.searchParams.get('name');
  const orgType = url.searchParams.get('orgType');
  const excludeId = url.searchParams.get('excludeId');
  if (!name || !orgType) return apiError(400, 'VALIDATION_ERROR', 'name and orgType are required', context.request);

  let query = supabase.from('organizations').select('id').ilike('name', name).eq('organization_type', orgType);
  if (excludeId) query = query.neq('id', excludeId);
  const { data } = await query.maybeSingle();
  return apiSuccess(data !== null, context.request);
}

async function getOrganizationByIdHandler(context: AuthenticatedContext) {
  const supabase = getSupabase(context);
  const url = new URL(context.request.url);
  const id = url.searchParams.get('id');
  if (!id) return apiError(400, 'VALIDATION_ERROR', 'id is required', context.request);

  const { data, error } = await supabase.from('organizations').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return apiSuccess(data, context.request);
}

async function getOrganizationByAdminIdHandler(context: AuthenticatedContext) {
  const supabase = getSupabase(context);
  const url = new URL(context.request.url);
  const adminId = url.searchParams.get('adminId');
  const orgType = url.searchParams.get('orgType');
  
  if (!adminId) {
    return apiError(400, 'VALIDATION_ERROR', 'adminId is required', context.request);
  }
  if (adminId !== getUserId(context) && !isPlatformAdmin(context)) {
    return apiError(403, 'FORBIDDEN', 'You can only look up your own organizations', context.request);
  }

  try {
    // Try direct admin_id lookup first (fastest path)
    let query = supabase.from('organizations').select('*').eq('admin_id', adminId);
    if (orgType) query = query.eq('organization_type', orgType);
    
    const { data, error } = await query.maybeSingle();
    
    if (error) {
      console.error(`[organization] Database error querying by admin_id:`, error);
      return apiError(500, 'DATABASE_ERROR', 'Failed to query organization', context.request);
    }
    
    // Found via direct lookup - success
    if (data) {
      return apiSuccess(data, context.request);
    }
    
    // Try metadata lookup: auth-sync-consumer populates metadata->admin_id but may not
    // have updated the admin_id column yet. Auto-fix it when found.
    console.log(`[organization] admin_id column null, querying metadata for ${adminId}`);
    
    try {
      let metadataQuery = supabase
        .from('organizations')
        .select('*')
        .contains('metadata', { admin_id: adminId });
      
      if (orgType) metadataQuery = metadataQuery.eq('organization_type', orgType);
      
      const { data: metadataOrg, error: metadataError } = await metadataQuery.maybeSingle();
      
      if (metadataError) {
        console.error(`[organization] Error querying metadata:`, metadataError);
        return apiError(500, 'DATABASE_ERROR', 'Failed to query organization metadata', context.request);
      }
      
      if (metadataOrg) {
        console.log(`[organization] Found org ${metadataOrg.id} via metadata, fixing admin_id column`);
        
        // Auto-fix: Update admin_id column for future queries
        const { error: updateError } = await supabase
          .from('organizations')
          .update({ admin_id: adminId })
          .eq('id', metadataOrg.id);
        
        if (updateError) {
          console.error(`[organization] Failed to update admin_id column:`, updateError);
          // Don't fail the request - we still found the org
        }
        
        return apiSuccess(metadataOrg, context.request);
      }
    } catch (metadataErr) {
      console.error(`[organization] Metadata lookup exception:`, metadataErr);
      // Continue to return null instead of failing
    }
    
    // Not found in either location
    return apiSuccess(null, context.request);
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : 'Unknown error';
    console.error(`[organization] Unexpected error in getOrganizationByAdminIdHandler:`, err);
    return apiError(500, 'INTERNAL_ERROR', `Failed to retrieve organization: ${errorMsg}`, context.request);
  }
}

async function getOrganizationsHandler(context: AuthenticatedContext) {
  const supabase = getSupabase(context);
  const url = new URL(context.request.url);
  const orgType = url.searchParams.get('orgType');
  const adminId = url.searchParams.get('adminId');
  const isActive = url.searchParams.get('isActive');
  const approvalStatus = url.searchParams.get('approvalStatus');
  const city = url.searchParams.get('city');
  const state = url.searchParams.get('state');
  const searchTerm = url.searchParams.get('searchTerm');

  let query = supabase.from('organizations').select('*').order('name');
  if (!isPlatformAdmin(context)) {
    // Non-platform callers only ever see organizations they administer or
    // belong to via their organization claim — never the full registry.
    const callerId = getUserId(context);
    const orgClaim = (getContextUser(context) as { org_id?: string }).org_id;
    if (orgClaim && /^[0-9a-fA-F-]{36}$/.test(orgClaim) && /^[0-9a-fA-F-]{36}$/.test(callerId)) {
      query = query.or(`admin_id.eq.${callerId},id.eq.${orgClaim}`);
    } else {
      query = query.eq('admin_id', callerId);
    }
  }
  if (orgType) query = query.eq('organization_type', orgType);
  if (adminId) query = query.eq('admin_id', adminId);
  if (isActive !== null) query = query.eq('is_active', isActive === 'true');
  if (approvalStatus) query = query.eq('approval_status', approvalStatus);
  if (city) query = query.ilike('city', `%${city}%`);
  if (state) query = query.ilike('state', `%${state}%`);
  if (searchTerm) query = query.ilike('name', `%${searchTerm}%`);
  const { data, error } = await query;
  if (error) throw error;
  return apiSuccess(data || [], context.request);
}

async function getOrganizationByEmailHandler(context: AuthenticatedContext) {
  const supabase = getSupabase(context);
  const url = new URL(context.request.url);
  const email = url.searchParams.get('email');
  const orgType = url.searchParams.get('orgType');
  if (!email) return apiError(400, 'VALIDATION_ERROR', 'email is required', context.request);

  let query = supabase.from('organizations').select('*').eq('email', email);
  if (orgType) query = query.eq('organization_type', orgType);
  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  return apiSuccess(data, context.request);
}

// ============================================================================
// Organization Members
// ============================================================================

async function getMemberCountsHandler(context: AuthenticatedContext) {
  const supabase = getSupabase(context);
  const url = new URL(context.request.url);
  const orgId = url.searchParams.get('orgId');
  const orgType = url.searchParams.get('orgType') as OrganizationType | null;
  if (!orgId || !orgType) return apiError(400, 'VALIDATION_ERROR', 'orgId and orgType are required', context.request);

  const membership = await verifyOrgMembership(supabase, getUserId(context), orgId);
  if (!membership) return apiError(403, 'FORBIDDEN', 'Not a member of this organization', context.request);

  let learnerQuery = supabase.from('learners').select('id', { count: 'exact', head: true });
  if (orgType === 'school') learnerQuery = learnerQuery.eq('school_id', orgId);
  else if (orgType === 'college') learnerQuery = learnerQuery.eq('college_id', orgId);
  else learnerQuery = learnerQuery.eq('universityId', orgId);
  learnerQuery = learnerQuery.or('is_deleted.is.null,is_deleted.eq.false');
  const { count: learnerCount } = await learnerQuery;

  let educatorCount = 0;
  if (orgType === 'school') {
    const { count } = await supabase.from('school_educators').select('id', { count: 'exact', head: true }).eq('school_id', orgId);
    educatorCount = count || 0;
  } else if (orgType === 'college') {
    const { count } = await supabase.from('college_lecturers').select('id', { count: 'exact', head: true }).eq('collegeId', orgId);
    educatorCount = count || 0;
  }

  return apiSuccess({ learners: learnerCount || 0, educators: educatorCount, total: (learnerCount || 0) + educatorCount }, context.request);
}

async function getLearners(context: AuthenticatedContext) {
  const supabase = getSupabase(context);
  const url = new URL(context.request.url);
  const orgId = url.searchParams.get('orgId');
  const orgType = url.searchParams.get('orgType');
  const searchQuery = url.searchParams.get('searchQuery');
  const limit = parseInt(url.searchParams.get('limit') || '100');
  const offset = parseInt(url.searchParams.get('offset') || '0');
  if (!orgId || !orgType) return apiError(400, 'VALIDATION_ERROR', 'orgId and orgType are required', context.request);

  const membership = await verifyOrgMembership(supabase, getUserId(context), orgId);
  if (!membership) return apiError(403, 'FORBIDDEN', 'Not a member of this organization', context.request);

  let query = supabase.from('learners').select('*', { count: 'exact' });
  if (orgType === 'school') query = query.eq('school_id', orgId);
  else if (orgType === 'college') query = query.eq('college_id', orgId);
  else query = query.eq('universityId', orgId);
  if (searchQuery) query = query.or(`name.ilike.%${searchQuery}%,email.ilike.%${searchQuery}%`);
  query = query.or('is_deleted.is.null,is_deleted.eq.false');
  query = query.range(offset, offset + limit - 1);
  const { data, error, count } = await query;
  if (error) throw error;
  return apiSuccess({ members: data || [], total: count || 0 }, context.request);
}

async function getEducators(context: AuthenticatedContext) {
  const supabase = getSupabase(context);
  const url = new URL(context.request.url);
  const orgId = url.searchParams.get('orgId');
  const orgType = url.searchParams.get('orgType');
  const searchQuery = url.searchParams.get('searchQuery');
  const limit = parseInt(url.searchParams.get('limit') || '100');
  const offset = parseInt(url.searchParams.get('offset') || '0');
  if (!orgId || !orgType) return apiError(400, 'VALIDATION_ERROR', 'orgId and orgType are required', context.request);

  const membership = await verifyOrgMembership(supabase, getUserId(context), orgId);
  if (!membership) return apiError(403, 'FORBIDDEN', 'Not a member of this organization', context.request);

  if (orgType === 'school') {
    let query = supabase.from('school_educators').select('*', { count: 'exact' }).eq('school_id', orgId);
    if (searchQuery) query = query.or(`first_name.ilike.%${searchQuery}%,last_name.ilike.%${searchQuery}%,email.ilike.%${searchQuery}%`);
    query = query.range(offset, offset + limit - 1);
    const { data, error, count } = await query;
    if (error) throw error;
    return apiSuccess({ members: data || [], total: count || 0 }, context.request);
  } else if (orgType === 'college') {
    let query = supabase.from('college_lecturers').select('*', { count: 'exact' }).eq('collegeId', orgId);
    if (searchQuery) query = query.or(`first_name.ilike.%${searchQuery}%,last_name.ilike.%${searchQuery}%,email.ilike.%${searchQuery}%`);
    query = query.range(offset, offset + limit - 1);
    const { data, error, count } = await query;
    if (error) throw error;
    return apiSuccess({ members: data || [], total: count || 0 }, context.request);
  }
  return apiSuccess({ members: [], total: 0 }, context.request);
}

async function getLicensedMembers(context: AuthenticatedContext) {
  const supabase = getSupabase(context);
  const userId = getUserId(context);
  const url = new URL(context.request.url);
  const orgId = url.searchParams.get('orgId');
  if (!orgId) return apiError(400, 'VALIDATION_ERROR', 'orgId is required', context.request);

  // 🔒 SECURITY: Verify user is a member of the organization
  const membership = await verifyOrgMembership(supabase, userId, orgId);
  if (!membership) {
    return apiError(403, 'FORBIDDEN', 'Not a member of this organization', context.request);
  }

  const poolsRes = await supabase.from('license_pools').select('id, pool_name').eq('organization_id', orgId);
  if (poolsRes.error) throw poolsRes.error;
  const orgAccess = await requireSubscriptionAccess({ env: context.env as PagesEnv, request: context.request,
    actorId: getUserId(context), subject: { kind: 'organization', id: orgId }, mode: 'read' });
  if (orgAccess instanceof Response && orgAccess.status === 503) throw new Error('Subscription owner unavailable');
  const orgSubs = orgAccess instanceof Response ? [] : [{ id: (orgAccess as { current: { state: { id: string } } }).current.state.id }];

  const poolMap = Object.fromEntries((pools || []).map((p: { id: string; pool_name: string }) => [p.id, p.pool_name]));
  const poolIds = Object.keys(poolMap).filter((id) => typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id));
  const subIds = (orgSubs || []).map((s: { id: string }) => s.id).filter((id) => typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id));

  if (poolIds.length === 0 && subIds.length === 0) {
    return apiSuccess({ assignments: [], poolMap: {} }, context.request);
  }

  let query = supabase.from('license_assignments').select('id, user_id, assigned_at, license_pool_id, organization_subscription_id').eq('status', 'active');
  if (poolIds.length > 0 && subIds.length > 0) {
    query = query.or(`license_pool_id.in.("${poolIds.join('","')}"),organization_subscription_id.in.("${subIds.join('","')}")`);
  } else if (poolIds.length > 0) {
    query = query.in('license_pool_id', poolIds);
  } else {
    query = query.in('organization_subscription_id', subIds);
  }

  const { data: assignments, error } = await query;
  if (error) throw error;

  return apiSuccess({ assignments: assignments || [], poolMap }, context.request);
}

// ============================================================================
// Subscription Cache
// ============================================================================

async function enrichPoolAssignedSeats(supabase: SupabaseClient, pools: Array<Record<string, unknown>>) {
  if (!pools.length) return [];
  const { data, error } = await supabase.rpc('organization_seat_usage', { p_pool_ids: pools.map(pool => pool.id), p_subscription_ids: [] });
  if (error) throw error;
  return pools.map(pool => {
    const assigned = Number(data.pools[pool.id as string] ?? 0);
    return { ...pool, assigned_seats: assigned, available_seats: Math.max(0, Number(pool.allocated_seats) - assigned) };
  });
}

async function enrichAssignedSeats(supabase: SupabaseClient, subs: Array<Record<string, unknown>>) {
  if (!subs.length) return [];
  const { data, error } = await supabase.rpc('organization_seat_usage', { p_pool_ids: [], p_subscription_ids: subs.map(sub => sub.id) });
  if (error) throw error;
  return subs.map(sub => ({ ...sub, assigned_seats: Number(data.subscriptions[sub.id as string] ?? 0) }));
}

async function getSubscriptions(context: AuthenticatedContext) {
  const user = getContextUser(context);
  const supabase = getSupabase(context);
  const url = new URL(context.request.url);
  const subId = url.searchParams.get('subId');

  if (subId) {
    const resolved = await getServiceSubscriptionOrg(context.env as PagesEnv, subId);
    if (!resolved) return apiError(404, 'NOT_FOUND', 'Subscription not found', context.request);
    const denied = await authorizeSeatOrganization(supabase, user.id, resolved.organizationId, context.request);
    if (denied) return denied;
    return apiSuccess({ id: subId, organization_id: resolved.organizationId, seat_count: resolved.seatCount }, context.request);
  }

  const orgId = url.searchParams.get('orgId');
  if (!orgId) return apiError(400, 'VALIDATION_ERROR', 'orgId is required', context.request);

  // 🔒 SECURITY: Verify user is a member of the organization
  const membership = await verifyOrgMembership(supabase, getUserId(context), orgId);
  if (!membership) {
    return apiError(403, 'FORBIDDEN', 'Not a member of this organization', context.request);
  }

  // Live Gen2 read for the organization's subscription (no shadow fallback).
  const orgAccess = await requireSubscriptionAccess({ env: context.env as PagesEnv, request: context.request,
    actorId: getUserId(context), subject: { kind: 'organization', id: orgId }, mode: 'read' });
  if (orgAccess instanceof Response) {
    if (orgAccess.status === 503) throw new Error('Subscription owner unavailable');
    return apiSuccess([], context.request);
  }
  const resolvedId = orgAccess.current.state.id;
  const subs = [{ id: resolvedId, organization_id: orgId, status: orgAccess.current.state.status,
    plan_id: orgAccess.current.state.planId, plan_revision_id: orgAccess.current.state.revisionId }];

  // NOTE: No broad fallback across all organizations — an unscoped fallback here would
  // leak other organizations' subscriptions to any authenticated user.

  const enriched = await enrichAssignedSeats(supabase, subs || []);
  return apiSuccess(enriched, context.request);
}

async function getPlansCache(context: AuthenticatedContext) {
  const supabase = getSupabase(context);
  const url = new URL(context.request.url);
  const planId = url.searchParams.get('planId');

  let query = supabase.from('subscription_plan_projections').select('plan_id, projection')
    .eq('product_id', '912d5049-e195-46e9-a319-49e3502bf7e7')
    .order('staged_at', { ascending: false }).limit(50);
  if (planId) query = query.eq('plan_id', planId);
  const { data, error } = await query;
  if (error) throw error;
  const rows = (data ?? []).map((r: { plan_id: string; projection: { bundle?: { draft?: { plan?: { code?: string }; name?: string } } } }) => ({
    id: r.plan_id,
    plan_code: r.projection?.bundle?.draft?.plan?.code ?? null,
    name: r.projection?.bundle?.draft?.name ?? null,
  }));
  return apiSuccess(planId ? (rows[0] ?? null) : rows, context.request);
}

// ============================================================================
// User Entitlements
// ============================================================================

async function getUserEntitlementsHandler(context: AuthenticatedContext) {
  const supabase = getSupabase(context);
  const url = new URL(context.request.url);
  const userId = url.searchParams.get('userId');
  if (!userId) return apiError(400, 'VALIDATION_ERROR', 'userId is required', context.request);
  if (userId !== getUserId(context) && !isPlatformAdmin(context)) {
    return apiError(403, 'FORBIDDEN', 'You can only read your own entitlements', context.request);
  }

  const { data, error } = await supabase.from('user_entitlements').select('*').eq('user_id', userId).eq('is_active', true);
  if (error) throw error;
  return apiSuccess(data || [], context.request);
}

/** Resolve the organization that owns a subscription (for grant target checks). */
async function subscriptionOrganizationId(context: AuthenticatedContext, organizationSubscriptionId: unknown): Promise<string | Response> {
  const resolved = await getServiceSubscriptionOrg(context.env as PagesEnv, String(organizationSubscriptionId));
  if (!resolved) return apiError(404, 'NOT_FOUND', 'Subscription not found', context.request);
  return resolved.organizationId;
}

/**
 * Grants may only target catalog features and active members of the
 * subscription's organization — never arbitrary users or invented keys.
 */
async function assertGrantTargets(
  supabase: SupabaseClient,
  organizationId: string,
  userIds: string[],
  featureKeys: string[],
  request: Request,
): Promise<Response | null> {
  for (const featureKey of featureKeys) {
    const { data: feature, error: featureError } = await supabase.from('features').select('id').eq('feature_key', featureKey).maybeSingle();
    if (featureError) throw featureError;
    if (!feature) return apiError(400, 'VALIDATION_ERROR', `Unknown feature: ${featureKey}`, request);
  }
  const { data: members, error: memberError } = await supabase
    .from('organization_members')
    .select('user_id')
    .eq('organization_id', organizationId)
    .eq('status', 'active')
    .in('user_id', userIds);
  if (memberError) throw memberError;
  const memberIds = new Set((members ?? []).map((member: { user_id: string }) => member.user_id));
  if (userIds.some((userId) => !memberIds.has(userId))) {
    return apiError(403, 'FORBIDDEN', 'All target users must be active members of this organization', request);
  }
  return null;
}

async function grantEntitlement(context: AuthenticatedContext, body: any) {
  const supabase = getSupabase(context);
  const { userId, featureKey, organizationSubscriptionId, expiresAt } = body;
  const denied = await requireSubscriptionOrganizationWrite(context, organizationSubscriptionId);
  if (denied) return denied;
  if (!userId || typeof userId !== 'string' || !featureKey || typeof featureKey !== 'string') {
    return apiError(400, 'VALIDATION_ERROR', 'userId and featureKey are required', context.request);
  }
  if (expiresAt !== undefined && expiresAt !== null
    && (typeof expiresAt !== 'string' || Number.isNaN(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.now())) {
    return apiError(400, 'VALIDATION_ERROR', 'expiresAt must be a future date', context.request);
  }
  const organizationId = await subscriptionOrganizationId(context, organizationSubscriptionId);
  if (organizationId instanceof Response) return organizationId;
  const invalidTarget = await assertGrantTargets(supabase, organizationId, [userId], [featureKey], context.request);
  if (invalidTarget) return invalidTarget;
  const { data, error } = await supabase.from('user_entitlements').insert({ user_id: userId, feature_key: featureKey, is_active: true, granted_by_organization: true, organization_subscription_id: organizationSubscriptionId, granted_by: getUserId(context), expires_at: expiresAt ?? null }).select().single();
  if (error) throw error;
  return apiSuccess(data, context.request);
}

async function revokeEntitlements(context: AuthenticatedContext, body: any) {
  const supabase = getSupabase(context);
  const { userId, organizationSubscriptionId } = body;
  const denied = await requireSubscriptionOrganizationWrite(context, organizationSubscriptionId);
  if (denied) return denied;
  const { error } = await supabase.from('user_entitlements').update({ is_active: false, updated_at: new Date().toISOString() }).eq('user_id', userId).eq('organization_subscription_id', organizationSubscriptionId).eq('granted_by_organization', true);
  if (error) throw error;
  return apiSuccess({ success: true }, context.request);
}

async function bulkGrantEntitlements(context: AuthenticatedContext, body: any) {
  const supabase = getSupabase(context);
  const { userIds, featureKeys, organizationSubscriptionId } = body;
  const denied = await requireSubscriptionOrganizationWrite(context, organizationSubscriptionId);
  if (denied) return denied;
  const isStringList = (value: unknown): value is string[] =>
    Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === 'string' && item.length > 0);
  if (!isStringList(userIds) || !isStringList(featureKeys)) {
    return apiError(400, 'VALIDATION_ERROR', 'userIds and featureKeys must be non-empty string arrays', context.request);
  }
  const organizationId = await subscriptionOrganizationId(context, organizationSubscriptionId);
  if (organizationId instanceof Response) return organizationId;
  const invalidTarget = await assertGrantTargets(supabase, organizationId, userIds, featureKeys, context.request);
  if (invalidTarget) return invalidTarget;

  const records = userIds.flatMap((userId: string) =>
    featureKeys.map((featureKey: string) => ({
      user_id: userId,
      feature_key: featureKey,
      is_active: true,
      granted_by_organization: true,
      organization_subscription_id: organizationSubscriptionId,
      granted_by: getUserId(context),
    }))
  );

  const { data, error } = await supabase.from('user_entitlements').insert(records).select();
  if (error) throw error;
  if (!data || data.length !== records.length) {
    throw new Error(`Bulk entitlements insert incomplete: expected ${records.length}, got ${data?.length || 0}`);
  }
  return apiSuccess(data, context.request);
}

async function bulkRevokeEntitlements(context: AuthenticatedContext, body: any) {
  const supabase = getSupabase(context);
  const { userIds, organizationSubscriptionId } = body;
  const denied = await requireSubscriptionOrganizationWrite(context, organizationSubscriptionId);
  if (denied) return denied;
  const { error } = await supabase.from('user_entitlements').update({ is_active: false, updated_at: new Date().toISOString() }).in('user_id', userIds).eq('organization_subscription_id', organizationSubscriptionId).eq('granted_by_organization', true);
  if (error) throw error;
  return apiSuccess({ success: true }, context.request);
}

async function getOrganizationEntitlementStatsHandler(context: AuthenticatedContext) {
  const supabase = getSupabase(context);
  const url = new URL(context.request.url);
  const subId = url.searchParams.get('subscriptionId');
  if (!subId) return apiError(400, 'VALIDATION_ERROR', 'subscriptionId is required', context.request);
  const resolved = await getServiceSubscriptionOrg(context.env as PagesEnv, subId);
  if (!resolved) return apiError(404, 'NOT_FOUND', 'Subscription not found', context.request);
  const denied = await authorizeSeatOrganization(supabase, getUserId(context), resolved.organizationId, context.request);
  if (denied) return denied;

  const { data: entitlements } = await supabase.from('user_entitlements').select('user_id, feature_key').eq('organization_subscription_id', subId).eq('granted_by_organization', true).eq('is_active', true);
  if (!entitlements) return apiSuccess({ totalMembers: 0, activeEntitlements: 0, featureBreakdown: {} }, context.request);

  const uniqueMembers = new Set(entitlements.map((e: any) => e.user_id));
  const featureBreakdown: Record<string, number> = {};
  entitlements.forEach((e: any) => { featureBreakdown[e.feature_key] = (featureBreakdown[e.feature_key] || 0) + 1; });
  return apiSuccess({ totalMembers: uniqueMembers.size, activeEntitlements: entitlements.length, featureBreakdown }, context.request);
}

// ============================================================================
// Subscription Operations
// ============================================================================

async function updateMemberRoleHandler(context: AuthenticatedContext, body: any) {
  const env = context.env as PagesEnv;
  if (!env.SSO_SERVICE) {
    return apiError(500, 'SERVICE_UNAVAILABLE', 'SSO service not configured', context.request);
  }
  const user = getContextUser(context);
  // Authorization: permission-based (member.role_assign from the verified JWT),
  // plus an active SSO membership in the target organization. The SSO role
  // RPCs themselves are trusted-binding only, so enforcement lives here.
  if (!hasPermission(user, 'member.role_assign')) {
    return apiError(403, 'FORBIDDEN', 'Insufficient permissions. Admin role required to assign member roles.', context.request);
  }
  const { organizationId, targetUserId, addRoles, removeRoles } = body ?? {};
  const validRoleList = (v: unknown) => Array.isArray(v) && v.every((r) => typeof r === 'string' && r.length > 0);
  if (typeof organizationId !== 'string' || !organizationId
    || typeof targetUserId !== 'string' || !targetUserId
    || (addRoles !== undefined && !validRoleList(addRoles))
    || (removeRoles !== undefined && !validRoleList(removeRoles))
    || !((addRoles?.length) || (removeRoles?.length))) {
    return apiError(400, 'VALIDATION_ERROR', 'Valid organizationId, targetUserId and addRoles/removeRoles are required.', context.request);
  }
  if (targetUserId === user.id) {
    return apiError(403, 'FORBIDDEN', 'You cannot modify your own roles.', context.request);
  }
  if ((removeRoles ?? []).includes('owner')) {
    return apiError(400, 'VALIDATION_ERROR', 'The owner role cannot be removed via this endpoint.', context.request);
  }

  const { memberships: callerMemberships } = await ssoGetUserMemberships(env as never, user.id);
  const callerActive = callerMemberships?.some((m: any) => m.org_id === organizationId && m.status === 'active');
  if (!callerActive) {
    return apiError(403, 'FORBIDDEN', 'Not a member of this organization', context.request);
  }
  const { memberships: targetMemberships } = await ssoGetUserMemberships(env as never, targetUserId);
  const target = targetMemberships?.find((m: any) => m.org_id === organizationId && m.status === 'active');
  if (!target) {
    return apiError(404, 'NOT_FOUND', 'Target user has no active membership in this organization', context.request);
  }

  const { roles: allRoles } = await ssoListRoles(env as never);
  const roleByName = new Map<string, { id: string }>((allRoles || []).map((r: any) => [r.name, r]));
  for (const name of [...(addRoles ?? []), ...(removeRoles ?? [])]) {
    if (!roleByName.has(name)) {
      return apiError(400, 'VALIDATION_ERROR', `Unknown role: ${name}`, context.request);
    }
  }
  for (const name of addRoles ?? []) {
    await ssoAssignMembershipRole(env as never, { membership_id: target.id, role_id: roleByName.get(name)!.id });
  }
  for (const name of removeRoles ?? []) {
    await ssoRemoveMembershipRole(env as never, { membership_id: target.id, role_id: roleByName.get(name)!.id });
  }
  return apiSuccess({ membershipId: target.id, added: addRoles ?? [], removed: removeRoles ?? [] }, context.request);
}

async function removeMemberHandler(context: AuthenticatedContext, body: Record<string, string>) {
  const supabase = getSupabase(context);
  const denied = await authorizeSeatOrganization(supabase, getUserId(context), body.organizationId, context.request);
  if (denied) return denied;
  // member.remove is resolved for the token's active org; another org must not inherit it.
  const user = getContextUser(context) as { org_id?: string };
  if (user.org_id !== body.organizationId || !hasPermission(user, 'member.remove')) {
    return apiError(403, 'FORBIDDEN', 'The member.remove permission is required to remove members', context.request);
  }
  const accessDenied = await requireOrganizationWrite(context, body.organizationId);
  if (accessDenied) return accessDenied;
  if (!body.memberId || !['learner', 'educator'].includes(body.memberType) || !['school', 'college', 'university'].includes(body.organizationType)) {
    return apiError(400, 'VALIDATION_ERROR', 'Valid member and organization type are required', context.request);
  }
  const targetDenied = await authorizeSeatMemberRemoval(supabase, getUserId(context), body.organizationId,
    { id: body.memberId, type: body.memberType, organizationType: body.organizationType }, context.request);
  if (targetDenied) return targetDenied;
  const { data, error } = await supabase.rpc('remove_organization_seat_member', {
    p_actor: getUserId(context), p_organization: body.organizationId, p_member: body.memberId,
    p_member_type: body.memberType, p_organization_type: body.organizationType,
  });
  if (error) return seatRpcError(error, context.request);
  return apiSuccess(data, context.request);
}

// ============================================================================
// Dispatch
// ============================================================================

export async function handleOrganizationPost(context: AuthenticatedContext): Promise<Response> {
  try {
    const body: any = await context.request.json();
    const { action } = body;

    switch (action) {
      // License pools
      case 'createPool': return await createPool(context, body);
      case 'updatePoolAllocation': return await updatePoolAllocation(context, body);
      case 'assignLicense': return await assignLicense(context, body);
      case 'unassignLicense': return await unassignLicense(context, body);
      case 'transferLicense': return await transferLicense(context, body);
      case 'configureAutoAssignment': return await configureAutoAssignment(context, body);

      // Invitations
      case 'inviteMember': return await inviteMember(context, body);
      case 'resendInvitation': return await resendInvitation(context, body);
      case 'cancelInvitation': return await cancelInvitation(context, body);
      case 'acceptInvitation': return await acceptInvitation(context, body);
      case 'expireOldInvitations': return await expireOldInvitations(context);

      // Organization CRUD
      case 'createOrganization': return await createOrganizationHandler(context, body);
      case 'updateOrganization': return await updateOrganizationHandler(context, body);
      case 'deleteOrganization': return await deleteOrganizationHandler(context, body);
      case 'createLocalOrganization': return await createLocalOrganizationHandler(context, body);
      case 'createOrganizationRecruitmentSettings': return await createOrganizationRecruitmentSettingsHandler(context, body);

      // Member operations
      case 'removeMember': return await removeMemberHandler(context, body);
      case 'updateMemberRole': return await updateMemberRoleHandler(context, body);

      // Entitlements
      case 'grantEntitlement': return await grantEntitlement(context, body);
      case 'revokeEntitlements': return await revokeEntitlements(context, body);
      case 'bulkGrantEntitlements': return await bulkGrantEntitlements(context, body);
      case 'bulkRevokeEntitlements': return await bulkRevokeEntitlements(context, body);

      default:
        return apiError(400, 'VALIDATION_ERROR', `Unknown action: ${action}`, context.request);
    }
  } catch (error) {
    console.error('[Organization] Error:', error);
    return apiError(500, 'INTERNAL_ERROR', error instanceof Error ? error.message : 'Unknown error', context.request);
  }
}

export async function handleOrganizationGet(context: AuthenticatedContext): Promise<Response> {
  try {
    const url = new URL(context.request.url);
    const action = url.searchParams.get('action');

    switch (action) {
      // License pools
      case 'getLicensePools': return await getLicensePools(context);
      case 'getUserAssignments': return await getUserAssignments(context);
      case 'getPoolAssignments': return await getPoolAssignments(context);

      // Invitations
      case 'getPendingInvitations': return await getPendingInvitations(context);
      case 'getAllInvitations': return await getAllInvitations(context);
      case 'getInvitationByToken': return await getInvitationByToken(context);
      case 'getInvitationStats': return await getInvitationStats(context);

      // Organization queries
      case 'getOrganizationById': return await getOrganizationByIdHandler(context);
      case 'getOrganizationByAdminId': return await getOrganizationByAdminIdHandler(context);
      case 'getOrganizations': return await getOrganizationsHandler(context);
      case 'getOrganizationByEmail': return await getOrganizationByEmailHandler(context);
      case 'checkOrganizationNameExists': return await checkOrganizationNameExistsHandler(context);

      // Members
      case 'getMemberCounts': return await getMemberCountsHandler(context);
      case 'getLearners': return await getLearners(context);
      case 'getEducators': return await getEducators(context);
      case 'getLicensedMembers': return await getLicensedMembers(context);

      // Subscriptions
      case 'getSubscriptions': return await getSubscriptions(context);
      case 'getPlansCache': return await getPlansCache(context);

      // Organization name
      case 'getOrganizationName': return await getOrganizationNameHandler(context);

      // Search
      case 'searchOrganizations': return await searchOrganizationsHandler(context);

      // Entitlements
      case 'getUserEntitlements': return await getUserEntitlementsHandler(context);
      case 'getOrganizationEntitlementStats': return await getOrganizationEntitlementStatsHandler(context);

      default:
        return apiError(400, 'VALIDATION_ERROR', `Unknown action: ${action}`, context.request);
    }
  } catch (error) {
    console.error('[Organization] Error:', error);
    return apiError(500, 'INTERNAL_ERROR', error instanceof Error ? error.message : 'Unknown error', context.request);
  }
}
