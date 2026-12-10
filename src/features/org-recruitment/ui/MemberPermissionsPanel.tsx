/**
 * MemberPermissionsPanel — grant/revoke selected permissions for one member.
 *
 * Shows only permissions the signed-in admin may grant (catalog is filtered
 * server-side). Each row is: inherited (from role), granted (removable here),
 * or not held (grantable here). Grants made by someone who no longer holds
 * the permission are flagged "grantor no longer has this" but remain in
 * effect until revoked (product decision). Changes apply on the member's
 * next token refresh.
 */

import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getGrantableCatalog,
  getMemberPermissions,
  getOrgMembersWithPermissions,
  grantMemberPermission,
  revokeMemberPermission,
} from '@/entities/recruitment/api/memberPermissionsService';

interface MemberPermissionsPanelProps {
  orgId: string;
  /** Preselect this user; omit to show a member picker. */
  initialUserId?: string;
  /** Signed-in user id; their own picker option is disabled (self-grant is denied server-side). */
  currentUserId?: string;
}

export const MemberPermissionsPanel: React.FC<MemberPermissionsPanelProps> = ({ orgId, initialUserId, currentUserId }) => {
  const queryClient = useQueryClient();
  const [selectedUserId, setSelectedUserId] = useState<string>(initialUserId ?? '');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const membersQuery = useQuery({
    queryKey: ['member-permissions', 'members', orgId],
    queryFn: () => getOrgMembersWithPermissions(orgId),
    enabled: !!orgId,
  });
  const catalogQuery = useQuery({
    queryKey: ['member-permissions', 'catalog'],
    queryFn: () => getGrantableCatalog(),
  });
  const members = useMemo(() => membersQuery.data ?? [], [membersQuery.data]);
  const selectedMember = members.find((m) => m.userId === selectedUserId);

  // Target-filtered catalog (server enforces target-role eligibility)
  const selectedMembershipId = selectedMember?.membershipId;
  const targetCatalogQuery = useQuery({
    queryKey: ['member-permissions', 'catalog', selectedMembershipId],
    queryFn: () => getGrantableCatalog(selectedMembershipId),
    enabled: !!selectedMembershipId,
  });

  const detailQuery = useQuery({
    queryKey: ['member-permissions', 'detail', selectedMember?.membershipId],
    queryFn: () => getMemberPermissions(selectedMember!.membershipId),
    enabled: !!selectedMember?.membershipId,
  });

  const detail = detailQuery.data;
  const grantByKey = useMemo(
    () => new Map((detail?.grants ?? []).map((g) => [g.permissionKey, g])),
    [detail],
  );

  const effectiveCatalog = selectedMembershipId ? targetCatalogQuery.data : catalogQuery.data;
  const grouped = useMemo(() => {
    const groups = new Map<string, NonNullable<typeof effectiveCatalog>>();
    for (const perm of effectiveCatalog ?? []) {
      const list = groups.get(perm.group_name) ?? [];
      list.push(perm);
      groups.set(perm.group_name, list);
    }
    return [...groups.entries()];
  }, [effectiveCatalog]);

  const handleToggle = async (permissionKey: string, granted: boolean) => {
    if (!selectedMember) return;
    setBusyKey(permissionKey);
    setError(null);
    const ok = granted
      ? await revokeMemberPermission(selectedMember.membershipId, permissionKey)
      : await grantMemberPermission(selectedMember.membershipId, permissionKey);
    setBusyKey(null);
    if (!ok) {
      setError('That change was not allowed. You can only grant permissions you hold, and revoke grants you made.');
      return;
    }
    await queryClient.invalidateQueries({ queryKey: ['member-permissions', 'detail', selectedMember.membershipId] });
    await queryClient.invalidateQueries({ queryKey: ['member-permissions', 'members', orgId] });
  };

  if (!orgId) {
    return <p className="text-sm text-gray-500">Organization context unavailable.</p>;
  }

  return (
    <div className="space-y-4">
      <div>
        <label htmlFor="member-permissions-picker" className="block text-sm font-medium text-gray-700">
          Member
        </label>
        <select
          id="member-permissions-picker"
          value={selectedUserId}
          onChange={(e) => setSelectedUserId(e.target.value)}
          className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
        >
          <option value="">Select a member…</option>
          {members.map((member) => {
            const isSelf = !!currentUserId && member.userId === currentUserId;
            const label = member.displayName || member.email || member.userId;
            return (
              <option key={member.membershipId} value={member.userId} disabled={isSelf}>
                {label} ({member.roles.join(', ') || 'no role'}){isSelf ? ' — you' : ''}
              </option>
            );
          })}
        </select>
        {membersQuery.isError && (
          <p className="mt-1 text-sm text-red-600">Could not load members. Only org owners/admins can manage permissions.</p>
        )}
      </div>

      {selectedMember && detailQuery.isLoading && <p className="text-sm text-gray-500">Loading permissions…</p>}
      {selectedMember && detailQuery.isError && (
        <p className="text-sm text-red-600">Could not load this member&apos;s permissions.</p>
      )}

      {selectedMember && detail && (
        <>
          <p className="text-xs text-gray-500">
            Granted permissions apply on the member&apos;s next sign-in refresh (within ~15 minutes).
          </p>
          {error && <p className="text-sm text-red-600">{error}</p>}
          {grouped.map(([group, permissions]) => (
            <div key={group}>
              <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-500">{group}</h4>
              <ul className="mt-2 space-y-1">
                {permissions.map((perm) => {
                  const inherited = detail.defaults.includes(perm.key);
                  const grant = grantByKey.get(perm.key);
                  const granted = !!grant && !inherited;
                  return (
                    <li key={perm.key} className="flex items-center justify-between gap-3 rounded-md border border-gray-200 px-3 py-2">
                      <span className="text-sm">
                        <span className="font-medium">{perm.label}</span>{' '}
                        <span className="text-gray-400">({perm.key})</span>
                        {inherited && <span className="ml-2 rounded bg-blue-50 px-1.5 py-0.5 text-xs text-blue-700">from role</span>}
                        {granted && grant?.stale && (
                          <span className="ml-2 rounded bg-amber-50 px-1.5 py-0.5 text-xs text-amber-700">
                            grantor no longer has this
                          </span>
                        )}
                      </span>
                      {inherited ? (
                        <span className="text-xs text-gray-400">included</span>
                      ) : (
                        <button
                          type="button"
                          disabled={busyKey === perm.key}
                          onClick={() => handleToggle(perm.key, granted)}
                          className={`rounded-md px-3 py-1 text-sm font-medium ${
                            granted
                              ? 'bg-red-50 text-red-700 hover:bg-red-100'
                              : 'bg-green-50 text-green-700 hover:bg-green-100'
                          } disabled:opacity-50`}
                        >
                          {busyKey === perm.key ? '…' : granted ? 'Revoke' : 'Grant'}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
          {grouped.length === 0 && !catalogQuery.isLoading && (
            <p className="text-sm text-gray-500">No grantable permissions available for your role.</p>
          )}
        </>
      )}
    </div>
  );
};
