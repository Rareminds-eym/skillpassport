import { ROLE_CATEGORIES } from '@/shared/types/generated/roles';

const ADMINISTRATOR_ROLES: readonly string[] = ROLE_CATEGORIES.admin;

/**
 * Picks the role a dashboard guard checks against `allowedRoles`.
 *
 * Multi-role users may enter with any allowed role they hold, except when their
 * primary role is a different administrator role: an institution admin also
 * holds the generic `owner` role, and that must not open another dashboard
 * (for example a school admin entering the recruiter area through `owner`).
 */
export function resolveGuardRole(
  allowedRoles: readonly string[],
  primaryRole: string | null | undefined,
  roles: readonly string[] | null | undefined,
): string | null | undefined {
  if (primaryRole && (allowedRoles.includes(primaryRole) || ADMINISTRATOR_ROLES.includes(primaryRole))) {
    return primaryRole;
  }
  return allowedRoles.find((allowed) => roles?.includes(allowed)) ?? primaryRole;
}
