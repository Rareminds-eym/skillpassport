import type { VerifiedAuthUser } from '@rareminds-eym/auth-core';
import type { AuthenticatedPagesContext as AuthenticatedContext } from './types';
import type { SupabaseClient } from '@supabase/supabase-js';
import { apiDbError, apiError } from './response';

export type SeatRequestContext = AuthenticatedContext & { request: Request; env: Record<string, unknown>; data: { user: VerifiedAuthUser } };

const SEAT_ADMIN_ROLES = new Set(['owner', 'admin', 'school_admin', 'college_admin', 'university_admin', 'company_admin']);

/** Service-client seat operations must authorize the tenant before reading or writing it. */
export async function authorizeSeatOrganization(
  supabase: SupabaseClient, userId: string, organizationId: string, request: Request, admin = false,
): Promise<Response | null> {
  if (!organizationId) return apiError(400, 'VALIDATION_ERROR', 'Organization is required', request);
  const { data, error } = await supabase.from('organization_members').select('role')
    .eq('user_id', userId).eq('organization_id', organizationId).eq('status', 'active').maybeSingle();
  if (error) return apiDbError(error, request);
  if (!data || (admin && !SEAT_ADMIN_ROLES.has(data.role))) {
    return apiError(403, 'FORBIDDEN', admin ? 'Organization administrator access required' : 'Not a member of this organization', request);
  }
  return null;
}

/** Profile tables remove_organization_seat_member updates, keyed by member type and organization type. */
const SEAT_MEMBER_SOURCES: Readonly<Record<string, { table: string; orgColumn: string }>> = {
  'learner:school': { table: 'learners', orgColumn: 'school_id' },
  'learner:college': { table: 'learners', orgColumn: 'college_id' },
  'learner:university': { table: 'learners', orgColumn: 'college_id' },
  'educator:school': { table: 'school_educators', orgColumn: 'school_id' },
  'educator:college': { table: 'college_lecturers', orgColumn: 'collegeId' },
};

async function activeSeatRole(supabase: SupabaseClient, userId: string, organizationId: string) {
  return supabase.from('organization_members').select('role')
    .eq('user_id', userId).eq('organization_id', organizationId).eq('status', 'active').maybeSingle();
}

/**
 * member.remove can be delegated to non-administrators, so a removal must not target the
 * actor or, unless the actor is an administrator, an organization administrator. Unknown
 * member/organization combinations and missing members are left to the RPC's own errors.
 */
export async function authorizeSeatMemberRemoval(
  supabase: SupabaseClient, actorId: string, organizationId: string,
  member: { id: string; type: string; organizationType: string }, request: Request,
): Promise<Response | null> {
  const source = SEAT_MEMBER_SOURCES[`${member.type}:${member.organizationType}`];
  if (!source) return null;
  const { data: profile, error } = await supabase.from(source.table).select('user_id')
    .eq('id', member.id).eq(source.orgColumn, organizationId).maybeSingle();
  if (error) return apiDbError(error, request);
  const targetId = (profile as { user_id?: string | null } | null)?.user_id;
  if (!targetId) return null;
  if (targetId === actorId) return apiError(403, 'FORBIDDEN', 'You cannot remove yourself from the organization', request);
  const target = await activeSeatRole(supabase, targetId, organizationId);
  if (target.error) return apiDbError(target.error, request);
  if (!target.data || !SEAT_ADMIN_ROLES.has(target.data.role)) return null;
  const actor = await activeSeatRole(supabase, actorId, organizationId);
  if (actor.error) return apiDbError(actor.error, request);
  if (!actor.data || !SEAT_ADMIN_ROLES.has(actor.data.role)) {
    return apiError(403, 'FORBIDDEN', 'Only an organization administrator can remove another administrator', request);
  }
  return null;
}

export function seatRpcError(error: { code?: string; message: string }, request: Request): Response {
  if (error.code === '42501') return apiError(403, 'FORBIDDEN', error.message, request);
  if (['22023', '23514', '23505', 'P0002'].includes(error.code ?? '')) {
    return apiError(error.code === 'P0002' ? 404 : 409, 'SEAT_CONFLICT', error.message, request);
  }
  return apiDbError(error, request);
}
