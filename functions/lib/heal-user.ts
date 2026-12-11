/**
 * Heal-user — self-heal app DB (skillpassport 54321) from SSO DB (54331) on cache-miss
 * Full parity: users/learners/organizations/organization_members
 * Sources: role from membership_roles, org from organizations, subscription from SSO, user_metadata for names/program
 * Idempotent, fail-soft (never throws), respects FK order org→users→learners/organization_members.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { createLogger } from './logger';
import { withResilience } from './resilience';
import { isValidUUID } from './validation';

export interface HealEnv {
  SSO_SERVICE?: Record<string, (...args: any[]) => Promise<any>>;
  ENVIRONMENT?: string;
}

const log = createLogger('heal-user');

function pickNames(meta: Record<string, unknown> | null) {
  const m = meta || {};
  // Support full_name / name split (signup trigger parses full_name via SPLIT_PART)
  let first = (m.firstName as string) || (m.first_name as string) || (m.given_name as string) || '';
  let last = (m.lastName as string) || (m.last_name as string) || (m.family_name as string) || '';
  const full = (m.full_name as string) || (m.name as string) || (m.display_name as string) || '';
  if (!first && !last && full) {
    const parts = String(full).trim().split(/\s+/);
    first = parts[0] || '';
    last = parts.slice(1).join(' ') || '';
  }
  const phone =
    (m.phone as string) ||
    (m.contact_number as string) ||
    (m.phone_number as string) ||
    (m.mobile as string) ||
    (m.phoneNumber as string) ||
    null;
  const programId = (m.program_id as string) || (m.programId as string) || null;
  const enrollmentNumber = (m.enrollment_number as string) || (m.enrollmentNumber as string) || null;
  return { first, last, phone, programId, enrollmentNumber };
}

function normalizeEmail(email: string): string {
  return String(email || '').trim().toLowerCase();
}

function mapMembershipRoleToOrgMemberRole(roles: string[]): string {
  if (roles.includes('owner')) return 'owner';
  if (roles.includes('admin') || roles.includes('company_admin') || roles.includes('school_admin') || roles.includes('college_admin') || roles.includes('university_admin')) return 'admin';
  return 'member';
}

export async function ensureAppUserAndLearner(
  supabase: SupabaseClient,
  env: HealEnv,
  authUser: { sub: string; email?: string },
  requestId?: string,
): Promise<{ healed: boolean; reason: string }> {
  const start = Date.now();
  const rawUserId = authUser.sub;
  const rawEmail = authUser.email || '';
  // Defense-in-depth: validate UUID format
  if (!isValidUUID(rawUserId)) {
    log.warn('heal skipped: invalid userId', { userId: rawUserId, requestId });
    return { healed: false, reason: 'invalid_user_id' };
  }
  const userId = rawUserId;
  const email = normalizeEmail(rawEmail);

  try {
    // Gated by heal-user flag (also gated at call sites; this is defense-in-depth)
    const { isHealEnabledSync } = await import('./healConfig');
    if (!isHealEnabledSync(env as Record<string, unknown>, 'heal-user')) {
      log.info('heal_metric', { requestId, metric: 'heal_cache_miss_total', status: 'heal_disabled', flag: 'heal-user', userId } as any);
      return { healed: false, reason: 'flag_disabled' };
    }
    if (!env.SSO_SERVICE) {
      log.warn('heal skipped: SSO_SERVICE not configured', { userId, requestId });
      return { healed: false, reason: 'no_binding' };
    }

    // Fetch SSO source-of-truth with resilience (timeout 5s, retry 2, breaker 5/30s + Flagship DISABLED) — before early-exit so blocked status propagates
    const ssoUser = await withResilience('heal:getUserById', () => env.SSO_SERVICE!.getUserById(userId), { env: env as Record<string, unknown> });
    if (!ssoUser) {
      // Avoid PII in logs — log userId only, email is PII
      log.warn('heal: SSO user not found', { userId, requestId });
      return { healed: false, reason: 'sso_user_not_found' };
    }

    // Blocked user: still sync isActive=false but do not create approved learner — must run even if rows exist
    const isBlocked = !!(ssoUser as any).is_blocked;
    if (isBlocked) {
      const currentEmail = normalizeEmail((ssoUser as any).email || email);
      await supabase.from('users').upsert(
        {
          id: userId,
          email: currentEmail,
          isActive: false,
          metadata: ((ssoUser as any).user_metadata as Record<string, unknown>) || {},
        },
        { onConflict: 'id' },
      );
      log.warn('heal blocked user: isActive set false, learner not created', { userId, requestId });
      log.info('heal_metric', { requestId, metric: 'heal_cache_miss_total', status: 'blocked', userId, durationMs: Date.now() - start } as any);
      return { healed: false, reason: 'user_blocked' };
    }

    // Check existing — after blocked check so active→blocked transition heals
    const { data: existingLearner } = await supabase.from('learners').select('id').eq('user_id', userId).maybeSingle();
    const { data: existingUser } = await supabase.from('users').select('id, metadata').eq('id', userId).maybeSingle();
    const { data: existingMember } = await supabase
      .from('organization_members')
      .select('id')
      .eq('user_id', userId)
      .limit(1)
      .maybeSingle();
    const membershipRes = await withResilience('heal:getUserMemberships', () =>
      env.SSO_SERVICE!.getUserMemberships(userId),
    { env: env as Record<string, unknown> });
    let memberships: { id: string; org_id: string; role: string; status: string }[] =
      (membershipRes as any)?.memberships || [];

    // Reverse backfill: app-side organization_members rows can exist without
    // a matching SSO membership (org invitations accepted before the accept
    // handler ensured SSO membership; the user may still hold an unrelated
    // platform membership). SSO is the source of truth for panel/JWT claims,
    // so recreate missing SSO memberships from the app rows.
    if (existingMember) {
      const ssoOrgIds = new Set(memberships.map((m) => m.org_id));
      const { data: appMembers } = await supabase.from('organization_members')
        .select('organization_id, role')
        .eq('user_id', userId)
        .eq('status', 'active')
        .limit(3);
      const missingAppMembers = ((appMembers ?? []) as Array<{ organization_id: string; role: string }>)
        .filter((m) => !ssoOrgIds.has(m.organization_id));
      if (missingAppMembers.length) {
        const roleMap: Record<string, string> = {
          owner: 'owner', admin: 'admin', school_admin: 'school_admin',
          college_admin: 'college_admin', university_admin: 'university_admin',
          company_admin: 'company_admin', member: 'member',
        };
        let ssoRoles: Array<{ id: string; name: string }> = [];
        try { ssoRoles = (await env.SSO_SERVICE!.listRoles())?.roles || []; } catch {}
        for (const m of missingAppMembers) {
          try {
            const created = await env.SSO_SERVICE!.createMembership({
              user_id: userId, org_id: m.organization_id, status: 'active',
            });
            const ssoRoleName = roleMap[m.role] || 'member';
            const roleRow = ssoRoles.find((r) => r.name === ssoRoleName);
            if (roleRow && created?.id) {
              await env.SSO_SERVICE!.assignMembershipRole({ membership_id: created.id, role_id: roleRow.id });
            }
            memberships.push({ id: created?.id, org_id: m.organization_id, role: ssoRoleName, status: 'active' });
            log.info('heal: SSO membership backfilled from app row', { requestId, userId, orgId: m.organization_id, role: ssoRoleName });
          } catch (backfillError) {
            log.warn('heal: SSO membership backfill failed', { requestId, userId, orgId: m.organization_id, error: (backfillError as Error)?.message });
          }
        }
      }
    }

    // Early-exit only if all core entities exist (subscription state is read live from SSO).
    if (existingLearner && existingUser && existingMember && memberships.length > 0) {
      return { healed: false, reason: 'already_exists' };
    }

    const primary = memberships.find((m) => m.status === 'active') || memberships[0] || null;
    const role = primary?.role || 'learner';
    const orgId = primary?.org_id || null;
    // Collect all orgIds for multi-membership heal (up to 3 to keep bounded)
    const allOrgIds = [...new Set(memberships.map((m) => m.org_id).filter(Boolean))].slice(0, 3);
    const allRoles = [...new Set(memberships.map((m) => m.role).filter(Boolean))];

    let org: { id: string; name: string; slug?: string | null; metadata: Record<string, unknown> | null } | null = null;
    let orgs: typeof org[] = [];
    if (orgId && env.SSO_SERVICE.getOrganizationById) {
      try {
        org = await withResilience('heal:getOrganizationById', () => env.SSO_SERVICE!.getOrganizationById(orgId), { env: env as Record<string, unknown> });
        // Fetch additional orgs for multi-membership
        for (const oid of allOrgIds) {
          if (oid === orgId) {
            orgs.push(org);
            continue;
          }
          try {
            const o = await withResilience('heal:getOrganizationById', () => env.SSO_SERVICE!.getOrganizationById(oid), { env: env as Record<string, unknown> });
            if (o) orgs.push(o);
          } catch {}
        }
        if (orgs.length === 0 && org) orgs = [org];
      } catch {
        // org fetch fail-soft
      }
    } else if (allOrgIds.length > 0 && env.SSO_SERVICE.getOrganizationById) {
      for (const oid of allOrgIds) {
        try {
          const o = await withResilience('heal:getOrganizationById', () => env.SSO_SERVICE!.getOrganizationById(oid), { env: env as Record<string, unknown> });
          if (o) orgs.push(o);
        } catch {}
      }
      org = orgs[0] || null;
    }

    const subRes = await withResilience('heal:syncSubscription', () =>
      (env.SSO_SERVICE!.syncSubscription || env.SSO_SERVICE!.getUserSubscription)(userId),
    { env: env as Record<string, unknown> }).catch(() => ({ subscription: null, plan: null }));
    const subscription = (subRes as any)?.subscription as Record<string, unknown> | null;
    const plan = (subRes as any)?.plan as Record<string, unknown> | null;

    const meta = (ssoUser as any).user_metadata as Record<string, unknown> | null;
    const { first, last, phone, programId, enrollmentNumber } = pickNames(meta);
    const ssoEmail = normalizeEmail((ssoUser as any).email || email);
    const fullName = `${first} ${last}`.trim() || ssoEmail || userId;
    const orgType = (org?.metadata as any)?.organization_type || (org?.metadata as any)?.org_type || null;

    // 1) organizations — always upsert (fix C2 slug bug, add full fields, update existing)
    for (const o of orgs.length > 0 ? orgs : org ? [org] : []) {
      if (!o?.id) continue;
      const oType = (o.metadata as any)?.organization_type || (o.metadata as any)?.org_type || orgType;
      const { data: orgExists } = await supabase.from('organizations').select('id').eq('id', o.id).maybeSingle();
      const orgPayload: any = {
        id: o.id,
        name: o.name || 'Organization',
        organization_type: oType,
        metadata: o.metadata || {},
      };
      // Preserve verification defaults if creating new (is_active true via DDL default)
      let error: any = null;
      if (!orgExists) {
        const res = await supabase.from('organizations').upsert(orgPayload, { onConflict: 'id' });
        error = (res as any).error;
      } else {
        const res = await supabase.from('organizations').update({ name: orgPayload.name, organization_type: orgPayload.organization_type, metadata: orgPayload.metadata }).eq('id', o.id);
        error = (res as any).error;
      }
      if (error) {
        log.warn('heal: organization upsert error', { requestId, error: error.message, orgId: o.id, userId });
      } else {
        log.info('heal: organization upserted', { requestId, orgId: o.id, userId });
      }
    }

    // 2) users — always upsert (fix C3 create-only, email normalize, isActive, metadata allow-list)
    {
      const upsertPayload: any = {
        id: userId,
        email: ssoEmail,
        firstName: first || null,
        lastName: last || null,
        phone,
        organizationId: orgId,
        isActive: true,
        metadata: {
          ...(meta || {}),
          ...(typeof existingUser?.metadata?.subscription_selection_required === 'boolean'
            ? { subscription_selection_required: existingUser.metadata.subscription_selection_required } : {}),
        },
        updatedAt: new Date().toISOString(),
      };
      // Only include optional fields that exist in schema to avoid PGRST204
      const { error: userErr } = await supabase.from('users').upsert(upsertPayload, { onConflict: 'id' });
      if (userErr) {
        log.warn('heal: users upsert error', { requestId, error: userErr.message, userId });
      } else {
        log.info('heal: users upserted', { requestId, userId, role });
      }
    }

    // 3) organization_members — capped to 3 orgs (M3), per-org role (M4)
    for (const m of memberships.slice(0, 3)) {
      if (!m.org_id) continue;
      const memberRole = mapMembershipRoleToOrgMemberRole([m.role]);
      const { error: memberErr } = await supabase.from('organization_members').upsert(
        {
          user_id: userId,
          organization_id: m.org_id,
          role: memberRole,
          status: m.status || 'active',
        },
        { onConflict: 'user_id,organization_id' },
      );
      if (memberErr) {
        log.warn('heal: organization_members upsert error', { requestId, error: memberErr.message, userId, orgId: m.org_id });
      } else {
        log.info('heal: organization_members upserted', { requestId, userId, orgId: m.org_id, role: memberRole });
      }

      // user_roles_shadow (L5): keep the per-org SSO role slice in sync.
      if (m.role) {
        const { error: shadowDeleteError } = await supabase.from('user_roles_shadow')
          .delete().eq('user_id', userId).eq('organization_id', m.org_id);
        if (!shadowDeleteError) {
          const { error: shadowError } = await supabase.from('user_roles_shadow').insert({
            user_id: userId, organization_id: m.org_id, role_name: m.role,
          });
          if (shadowError) log.warn('heal: user_roles_shadow insert error', { requestId, error: shadowError.message, userId, orgId: m.org_id });
        }
      }
    }

    // 4) learners — only create for explicitly allowed learner roles
    {
      /**
       * LEARNER_ALLOWED_ROLES - Roles that are permitted to have learner records.
       * 
       * Only roles in this explicit list will get learner records created.
       * This ensures that any new staff roles added to the system will NOT 
       * automatically create learner records, preventing the recurrence of 
       * staff appearing in learner lists.
       * 
       * - 'learner': Actual students
       * - 'educator': Generic educator role (for professional development)
       * 
       * NOTE: 'college_educator' and 'school_educator' are NOT in this list
       * as they are staff roles and should not have learner records.
       */
      const LEARNER_ALLOWED_ROLES = [
        'learner',
        'educator',
      ];
      
      // Check if user has ONLY learner-allowed roles
      // If user has ANY role not in the allowed list (e.g., admin, college_educator, unknown_role), skip learner creation
      const hasOnlyLearnerRoles = Array.isArray(allRoles) && allRoles.length > 0 && 
        allRoles.every(r => LEARNER_ALLOWED_ROLES.includes(r));
      
      // Only create learner record if user has ONLY learner-allowed roles
      if (hasOnlyLearnerRoles) {
        const approvalStatus = primary?.status === 'active' ? 'approved' : primary?.status === 'inactive' ? 'pending' : 'approved';
        // Validate program_id as UUID before FK upsert (M5)
        const validProgramId = programId && isValidUUID(programId) ? programId : null;
        const learnerPayload: any = {
          user_id: userId,
          email: ssoEmail,
          name: fullName,
          approval_status: approvalStatus,
          enrollmentNumber: enrollmentNumber || null,
          contact_number: phone,
          // Only set program_id if valid UUID to avoid 23503
          ...(validProgramId ? { program_id: validProgramId } : {}),
          // org-type → FK mapping (university → universityId, not university_college_id FK mismatch M2)
          ...(orgType === 'school' ? { school_id: orgId } : {}),
          ...(orgType === 'college' ? { college_id: orgId } : {}),
          ...((orgType === 'university' || orgType === 'university_college') ? { universityId: orgId } : {}),
        };
        // Remove null/undefined keys to avoid overwriting with null on update
        Object.keys(learnerPayload).forEach((k) => learnerPayload[k] == null && delete learnerPayload[k]);
        const { error: learnerErr } = await supabase.from('learners').upsert(learnerPayload, { onConflict: 'user_id' });
        if (learnerErr) {
          log.warn('heal: learners upsert error', { requestId, error: learnerErr.message, userId });
        } else {
          log.info('heal: learners upserted', { requestId, userId, orgType, programId, roles: allRoles });
        }
      } else {
        log.info('heal: skipped learners upsert (non-learner role)', { requestId, userId, roles: allRoles });
      }
    }

    // Subscription state is read live from SSO; no shadow subscription copy is maintained.
    if (subscription) {
      log.info('heal: SSO subscription observed', { requestId, userId, plan_code: (subscription as any).plan_code });
    }

    const durationMs = Date.now() - start;
    log.info('heal_metric', { requestId, metric: 'heal_cache_miss_total', status: 'success', userId, role, orgType, durationMs } as any);
    log.info('heal succeeded', { requestId, userId, role, orgId, hasSubscription: !!subscription, durationMs });

    return { healed: true, reason: 'healed' };
  } catch (e) {
    const durationMs = Date.now() - start;
    const msg = e instanceof Error ? e.message : String(e);
    log.warn('heal failed (fail-soft)', { userId, requestId, error: msg, durationMs });
    log.info('heal_metric', { requestId, metric: 'heal_cache_miss_total', status: 'failure', userId, durationMs } as any);
    return { healed: false, reason: msg };
  }
}
