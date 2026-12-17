import { ROLE_CATEGORIES, type UserRole } from '@/shared/types/generated/roles';

const ADMINISTRATOR_ROLES: readonly string[] = ROLE_CATEGORIES.admin;
/** Generic organization-creator role; every institution admin signup also holds it. */
const OWNER_ROLE: UserRole = 'owner';

/**
 * Picks the role a dashboard guard checks against `allowedRoles`.
 *
 * Multi-role users may enter with any allowed role they hold. The one exception
 * is the generic `owner` role: when the primary role is a different
 * administrator role (an institution admin also holds `owner`), `owner` must
 * not open another dashboard, e.g. a school admin entering the recruiter area.
 * Other allowed roles the user holds (such as an educator role) still count.
 */
export function resolveGuardRole(
  allowedRoles: readonly string[],
  primaryRole: string | null | undefined,
  roles: readonly string[] | null | undefined,
): string | null | undefined {
  if (primaryRole && allowedRoles.includes(primaryRole)) return primaryRole;
  const ignoreOwner = !!primaryRole && primaryRole !== OWNER_ROLE && ADMINISTRATOR_ROLES.includes(primaryRole);
  const held = (roles ?? []).filter((role) => !(ignoreOwner && role === OWNER_ROLE));
  return allowedRoles.find((allowed) => held.includes(allowed)) ?? primaryRole;
}
