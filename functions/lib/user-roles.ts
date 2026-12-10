import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Cross-user role lookups from `user_roles_shadow` (Phase G/L5).
 *
 * The shadow mirrors sso-worker membership_roles per (user, org). It replaces
 * reads of the legacy single `users.role` column for OTHER users (the
 * caller's own roles always come from the verified JWT). Not an
 * authorization source for the caller.
 */

const ROLE_PRIORITY = [
  'super_admin', 'rm_admin', 'rm_manager',
  'university_admin', 'college_admin', 'school_admin',
  'owner', 'admin', 'company_admin',
  'college_educator', 'school_educator', 'educator',
  'learner', 'recruiter', 'hr', 'member',
] as const;

/** Pick the primary role using the same priority order as the frontend auth store. */
export function pickPrimaryRole(roles: readonly string[] | null | undefined): string | null {
  if (!roles?.length) return null;
  for (const candidate of ROLE_PRIORITY) {
    if (roles.includes(candidate)) return candidate;
  }
  return roles[0] ?? null;
}

/** All shadow roles for a user, optionally scoped to one organization. */
export async function getShadowRoles(
  db: SupabaseClient,
  userId: string,
  organizationId?: string | null,
): Promise<string[]> {
  let query = db.from('user_roles_shadow').select('role_name').eq('user_id', userId);
  if (organizationId) query = query.eq('organization_id', organizationId);
  const { data, error } = await query;
  if (error) throw error;
  return [...new Set((data ?? []).map((row: { role_name: string }) => row.role_name))];
}

/** Every shadow row (user_id, role_name) — for aggregate stats only. */
export async function getShadowRolesAll(
  db: SupabaseClient,
): Promise<{ user_id: string; role_name: string }[]> {
  const { data, error } = await db.from('user_roles_shadow').select('user_id, role_name');
  if (error) throw error;
  return (data ?? []) as { user_id: string; role_name: string }[];
}

/** User ids holding a role in the shadow (optionally within one org). */
export async function getUserIdsWithRole(
  db: SupabaseClient,
  roleName: string,
  organizationId?: string | null,
): Promise<string[]> {
  let query = db.from('user_roles_shadow').select('user_id').eq('role_name', roleName);
  if (organizationId) query = query.eq('organization_id', organizationId);
  const { data, error } = await query;
  if (error) throw error;
  return [...new Set((data ?? []).map((row: { user_id: string }) => row.user_id))];
}
