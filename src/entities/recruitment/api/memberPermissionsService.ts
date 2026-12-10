/**
 * Member permission grants client (permission-based access plan, Phase E).
 *
 * Thin client over `/api/organization/members-permissions`, which proxies the
 * caller-verified sso-worker RPCs. Responses are advisory for UX only — the
 * RPC enforces every rule (delegable, caller-held, same-org, owner safety).
 */

import { apiGet, apiPost } from '@/shared/api/apiClient';
import { getLogger } from '@/shared/config/logging';

const logger = getLogger('memberPermissionsService');

export interface GrantablePermission {
  key: string;
  label: string;
  group_name: string;
}

export interface MemberGrant {
  permissionKey: string;
  grantedBy: string | null;
  createdAt: string;
  stale: boolean;
}

export interface MemberPermissions {
  membershipId: string;
  roles: string[];
  defaults: string[];
  grants: MemberGrant[];
  permissions: string[];
}

export interface OrgMemberSummary {
  membershipId: string;
  userId: string;
  status: string;
  roles: string[];
  permissions: string[];
  email?: string | null;
  displayName?: string | null;
}

function unwrap<T>(response: any): T {
  return (response?.data ?? response) as T;
}

export const getGrantableCatalog = async (targetMembershipId?: string): Promise<GrantablePermission[]> => {
  const qs = targetMembershipId ? `&targetMembershipId=${encodeURIComponent(targetMembershipId)}` : '';
  const response: any = await apiGet(`/organization/members-permissions?catalog=1${qs}`);
  return unwrap<{ permissions: GrantablePermission[] }>(response)?.permissions ?? [];
};

export const getOrgMembersWithPermissions = async (orgId: string): Promise<OrgMemberSummary[]> => {
  const response: any = await apiGet(`/organization/members-permissions?orgId=${encodeURIComponent(orgId)}`);
  return unwrap<{ members: OrgMemberSummary[] }>(response)?.members ?? [];
};

export const getMemberPermissions = async (membershipId: string): Promise<MemberPermissions> => {
  const response: any = await apiGet(`/organization/members-permissions?membershipId=${encodeURIComponent(membershipId)}`);
  return unwrap<MemberPermissions>(response);
};

export const grantMemberPermission = async (membershipId: string, permissionKey: string): Promise<boolean> => {
  try {
    const response: any = await apiPost('/organization/members-permissions', { action: 'grant', membershipId, permissionKey });
    return response?.success !== false;
  } catch (error) {
    logger.error('Grant permission failed', error instanceof Error ? error : new Error(String(error)), { membershipId, permissionKey });
    return false;
  }
};

export const revokeMemberPermission = async (membershipId: string, permissionKey: string): Promise<boolean> => {
  try {
    const response: any = await apiPost('/organization/members-permissions', { action: 'revoke', membershipId, permissionKey });
    return response?.success !== false;
  } catch (error) {
    logger.error('Revoke permission failed', error instanceof Error ? error : new Error(String(error)), { membershipId, permissionKey });
    return false;
  }
};
