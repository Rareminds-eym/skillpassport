import type { SupabaseClient } from '@supabase/supabase-js';

export interface OrgContext {
    org_id: string;
    org_name: string;
    org_slug: string;
    membership_status: 'active' | 'inactive' | 'suspended' | 'expired';
    sso_role_name: 'owner' | 'admin' | 'member';
    recruitment_role: 'company_admin' | 'recruiter' | 'viewer' | null;
    recruitment_enabled: boolean;
}

export async function getUserOrgContexts(
    supabase: SupabaseClient,
    userId: string,
): Promise<OrgContext[]> {
    const { data, error } = await supabase.rpc('get_user_org_context', {
        p_user_id: userId,
    });

    if (error) {
        console.error('Failed to get user org contexts:', error);
        return [];
    }

    return (data || []) as OrgContext[];
}

export async function getPrimaryOrgContext(
    supabase: SupabaseClient,
    userId: string,
): Promise<OrgContext | null> {
    const contexts = await getUserOrgContexts(supabase, userId);

    if (contexts.length === 0) {
        return null;
    }

    const activeContext = contexts.find(
        (ctx) => ctx.membership_status === 'active' && ctx.recruitment_enabled && ctx.recruitment_role
    );

    return activeContext || contexts[0];
}

export async function isOrgMember(
    supabase: SupabaseClient,
    userId: string,
    orgId: string,
): Promise<boolean> {
    const { data, error } = await supabase.rpc('is_org_member', {
        p_user_id: userId,
        p_org_id: orgId,
    });

    if (error) {
        console.error('Failed to check org membership:', error);
        return false;
    }

    return data === true;
}

/**
 * Membership + catalog-permission check (permission-based access plan).
 * Replaces the legacy has_recruitment_permission RPC path: membership is
 * verified for the target org, the permission claim must come from the
 * caller's active-org token (org match required, fail-closed).
 */
export async function verifyOrgPermission(
    supabase: SupabaseClient,
    user: { id?: string | null; sub?: string | null; org_id?: string | null; permissions?: unknown },
    orgId: string,
    permission: string,
): Promise<{ allowed: boolean; error?: Response }> {
    const membership = await verifyOrgAccess(supabase, (user.id ?? user.sub) as string, orgId);
    if (!membership.allowed) return membership;
    const permissions = (user as { permissions?: unknown }).permissions;
    const held = Array.isArray(permissions) && permissions.includes(permission);
    if (!user.org_id || user.org_id !== orgId || !held) {
        return {
            allowed: false,
            error: Response.json(
                { error: `Access denied: Missing required permission '${permission}'` },
                { status: 403 }
            ),
        };
    }
    return { allowed: true };
}

export async function verifyOrgAccess(
    supabase: SupabaseClient,
    userId: string,
    orgId: string,
): Promise<{ allowed: boolean; error?: Response }> {
    const isMember = await isOrgMember(supabase, userId, orgId);

    if (!isMember) {
        return {
            allowed: false,
            error: Response.json(
                { error: 'Access denied: Not a member of this organization' },
                { status: 403 }
            ),
        };
    }

    return { allowed: true };
}

