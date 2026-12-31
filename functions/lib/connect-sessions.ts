import { getServiceClient } from './supabase';
import { notifyBroadcast } from './realtime';
import { closeLiveKitRoom } from './connect-livekit';
import {
  evaluateTargetPolicy,
  isAdminPolicyActor,
  mapRoleToPolicyActor,
  SP2_ROLES,
  type PolicyActor,
} from './connect-policy';
import type { PagesEnv } from './types';
import { platformOrgId } from './platform-org';

export interface AuthUserLike {
  id: string;
  email?: string;
  role?: string;
  roles?: readonly string[];
  organizationId?: string | null;
  organization_id?: string | null;
  /** Verified token organization. */
  org_id?: string | null;
}

/** Platform staff are sp2 only in the platform organization; elsewhere their other roles decide. */
export function getActorFromUser(user: AuthUserLike, env: { PLATFORM_ORG_ID?: unknown }): PolicyActor {
  const roles = user.roles?.length ? user.roles : user.role ? [user.role] : [];
  const actor = mapRoleToPolicyActor(roles);
  if (actor !== 'sp2') return actor;
  const platform = platformOrgId(env);
  if (platform && user.org_id?.toLowerCase() === platform) return 'sp2';
  return mapRoleToPolicyActor(roles.filter((role) => !SP2_ROLES.includes(String(role).toLowerCase())));
}

export interface AudienceTargetInput {
  targetOrgId: string;
  targetType?: PolicyActor;
  groupType: string;
  groupKey: string;
}

export interface CreateSessionInput {
  mode: 'classroom' | 'webinar';
  title: string;
  description?: string;
  scheduledStart: string;
  scheduledEnd: string;
  timeZone?: string;
  maxParticipants?: number;
  audiences?: AudienceTargetInput[];
  participantUserIds?: string[];
}

async function resolveUserOrgId(env: PagesEnv, user: AuthUserLike): Promise<string | null> {
  const claimOrg =
    user.organizationId ??
    user.organization_id ??
    (user as { org_id?: string }).org_id ??
    null;
  if (claimOrg) return claimOrg;

  const supabase = getServiceClient(env);
  const { data } = await supabase
    .from('users')
    .select('organizationId')
    .eq('id', user.id)
    .maybeSingle();

  return (data?.organizationId as string | null) ?? null;
}

async function getAffiliatedCollegeIds(env: PagesEnv, universityOrgId: string | null): Promise<string[]> {
  if (!universityOrgId) return [];
  const supabase = getServiceClient(env);
  const { data } = await supabase
    .from('organizations')
    .select('id')
    .eq('parent_organization_id', universityOrgId);

  return (data || []).map((row: { id: string }) => row.id);
}

async function ensureApprovedPolicy(
  env: PagesEnv,
  ownerOrgId: string,
  mode: 'classroom' | 'webinar',
  actorUserId: string,
): Promise<string> {
  const supabase = getServiceClient(env);
  const connectDb = supabase.schema('connect');

  const { data: existing } = await connectDb
    .from('connect_policy_versions')
    .select('id')
    .eq('owner_org_id', ownerOrgId)
    .eq('mode', mode)
    .eq('status', 'approved')
    .maybeSingle();

  if (existing?.id) return existing.id as string;

  const now = new Date().toISOString();
  const { data: created, error } = await connectDb
    .from('connect_policy_versions')
    .insert({
      owner_org_id: ownerOrgId,
      mode,
      version: 1,
      status: 'approved',
      max_participants: mode === 'webinar' ? 500 : 100,
      max_duration_seconds: 14400,
      recording_enabled: false,
      chat_enabled: true,
      screen_share_enabled: true,
      approved_by: actorUserId,
      approved_at: now,
      created_by: actorUserId,
    })
    .select('id')
    .single();

  if (error || !created?.id) {
    throw new Error(`POLICY_CREATE_FAILED: ${error?.message || 'unknown'}`);
  }
  return created.id as string;
}

async function getEducatorSessionPermission(
  env: PagesEnv,
  user: AuthUserLike,
  orgId: string,
): Promise<boolean> {
  const supabase = getServiceClient(env);

  // 1. Check School Educator role (Class Teacher vs Subject Teacher) against School Admin's Roles & Permissions
  const { data: schEdu } = await supabase
    .from('school_educators')
    .select('id, role')
    .eq('user_id', user.id)
    .maybeSingle();

  if (schEdu) {
    const roleRaw = String(schEdu.role || '').toLowerCase();
    const roleLabel = roleRaw === 'subject_teacher' ? 'Subject Teacher' : 'Class Teacher';

    const { data: orgRow } = await supabase
      .from('organizations')
      .select('admin_id')
      .eq('id', orgId)
      .maybeSingle();

    if (orgRow?.admin_id) {
      const { data: adminSetting } = await supabase
        .from('user_settings')
        .select('privacy_settings')
        .eq('user_id', orgRow.admin_id)
        .maybeSingle();

      const rp = (adminSetting?.privacy_settings as { rolePermissions?: Record<string, string[]> } | null)
        ?.rolePermissions;
      if (rp && Array.isArray(rp[roleLabel])) {
        return rp[roleLabel].includes('online_sessions_create');
      }
    }
  }

  // 2. Fallback / College Educator: check connect_mode_flags for the organization
  const { data: flag } = await supabase
    .schema('connect')
    .from('connect_mode_flags')
    .select('enabled')
    .eq('org_id', orgId)
    .eq('mode', 'classroom')
    .maybeSingle();

  return Boolean(flag?.enabled);
}

/**
 * Checks whether an educator/org is allowed to create sessions.
 * When disabled for an educator's role, blocks BOTH classroom and webinar creation.
 */
async function assertCanCreateMode(
  env: PagesEnv,
  user: AuthUserLike,
  actor: PolicyActor,
  orgId: string,
): Promise<void> {
  if (actor === 'LRN') {
    throw new Error('FORBIDDEN_LEARNER_CREATE');
  }
  if (actor === 'sp2') return;

  if (actor === 'EDU') {
    const allowed = await getEducatorSessionPermission(env, user, orgId);
    if (!allowed) {
      throw new Error('CLASSROOM_ACCESS_DISABLED');
    }
  }
}

export async function createConnectSession(
  env: PagesEnv,
  user: AuthUserLike,
  input: CreateSessionInput,
) {
  const actor = getActorFromUser(user, env);
  const orgId = await resolveUserOrgId(env, user);

  if (!orgId) {
    throw new Error('MISSING_ORGANIZATION');
  }
  if (!input.title?.trim()) {
    throw new Error('INVALID_TITLE');
  }
  const startMs = new Date(input.scheduledStart).getTime();
  const endMs = new Date(input.scheduledEnd).getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < Date.now() - 60000 || endMs <= startMs) {
    throw new Error('INVALID_SCHEDULE_WINDOW');
  }

  await assertCanCreateMode(env, user, actor, orgId);

  // Prevent overlapping scheduled/live sessions by the same host (does not block after ended/cancelled)
  const { data: overlapping } = await getServiceClient(env)
    .schema('connect')
    .from('connect_sessions')
    .select('id, title')
    .eq('created_by', user.id)
    .in('state', ['scheduled', 'starting', 'live'])
    .lt('scheduled_start', new Date(endMs).toISOString())
    .gt('scheduled_end', new Date(startMs).toISOString())
    .limit(1)
    .maybeSingle();

  if (overlapping) {
    throw new Error(`OVERLAPPING_SESSION:${overlapping.title || 'another session'}`);
  }

  const policyVersionId = await ensureApprovedPolicy(env, orgId, input.mode, user.id);
  const supabase = getServiceClient(env);
  if (actor === 'EDU' && input.mode === 'classroom' && input.audiences?.length) {
    const { data: edu } = await supabase
      .from('school_educators')
      .select('id')
      .eq('user_id', user.id)
      .maybeSingle();
    if (edu?.id) {
      const { data: assigned } = await supabase
        .from('school_educator_class_assignments')
        .select('class_id')
        .eq('educator_id', edu.id);
      const assignedIds = new Set((assigned || []).map((a: { class_id: string }) => a.class_id));
      for (const aud of input.audiences) {
        if (aud.groupType === 'school_class' && !assignedIds.has(aud.groupKey)) {
          throw new Error('FORBIDDEN');
        }
      }
    }
  }

  // Lock School/College Admins & Educators to their own organization (only SP2/UNI/REC can target external orgs)
  if ((actor === 'SCH' || actor === 'COL' || actor === 'EDU') && input.audiences?.length) {
    if (input.audiences.some((aud) => aud.targetOrgId && aud.targetOrgId !== orgId)) {
      throw new Error('FORBIDDEN');
    }
  }

  const affiliatedOrgIds = actor === 'UNI' ? await getAffiliatedCollegeIds(env, orgId) : [];

  const connectDb = supabase.schema('connect');

  const { data: session, error: sessionErr } = await connectDb
    .from('connect_sessions')
    .insert({
      policy_version_id: policyVersionId,
      sponsor_scope: actor === 'sp2' ? 'platform' : 'organization',
      sponsor_ref: orgId,
      title: input.title.trim(),
      description: input.description?.trim() || null,
      scheduled_start: input.scheduledStart,
      scheduled_end: input.scheduledEnd,
      time_zone: input.timeZone || 'Asia/Kolkata',
      state: 'scheduled',
      audience_version: 1,
      created_by: user.id,
    })
    .select('*')
    .single();

  if (sessionErr || !session) {
    throw new Error(`SESSION_CREATE_FAILED: ${sessionErr?.message || 'unknown'}`);
  }

  const now = new Date().toISOString();
  const audiences = input.audiences?.length
    ? input.audiences
    : [{ targetOrgId: orgId, targetType: actor, groupType: 'org', groupKey: orgId }];

  let insertedAudiences: Array<{
    target_org_id: string;
    group_type: string;
    group_key: string;
    approval_status: string;
  }> = [];

  try {
    // Add creator as host (Admins/Webinars) or teacher (Educator Classroom Meet)
    const hostRole = actor === 'EDU' && input.mode === 'classroom' ? 'teacher' : 'host';
    const { error: hostErr } = await connectDb.from('connect_session_participants').insert({
      session_id: session.id,
      user_id: user.id,
      member_org_id: orgId,
      role: hostRole,
      grant_state: 'admitted',
      created_by: user.id,
      admitted_by: user.id,
      admitted_at: now,
    });
    if (hostErr) {
      throw new Error(`HOST_PARTICIPANT_FAILED: ${hostErr.message}`);
    }

    // Verify any scoped groupKey (school_class / department / program_section) actually belongs to targetOrgId
    for (const aud of audiences) {
      if (aud.groupType === 'school_class') {
        if (!aud.groupKey) throw new Error('FORBIDDEN');
        const { data: cls } = await supabase
          .from('school_classes')
          .select('id')
          .eq('id', aud.groupKey)
          .eq('school_id', aud.targetOrgId)
          .maybeSingle();
        if (!cls) throw new Error('FORBIDDEN');
      } else if (aud.groupType === 'department') {
        if (!aud.groupKey) throw new Error('FORBIDDEN');
        const { data: dept } = await supabase
          .from('departments')
          .select('id')
          .eq('id', aud.groupKey)
          .eq('college_id', aud.targetOrgId)
          .maybeSingle();
        if (!dept) throw new Error('FORBIDDEN');
      } else if (aud.groupType === 'program_section') {
        if (!aud.groupKey) throw new Error('FORBIDDEN');
        const { data: sec } = await supabase
          .from('program_sections')
          .select('id, department_id')
          .eq('id', aud.groupKey)
          .maybeSingle();
        if (!sec?.department_id) throw new Error('FORBIDDEN');
        const { data: dept } = await supabase
          .from('departments')
          .select('id')
          .eq('id', sec.department_id)
          .eq('college_id', aud.targetOrgId)
          .maybeSingle();
        if (!dept) throw new Error('FORBIDDEN');
      }
    }

    const hasCustomUsers = Boolean(input.participantUserIds?.length);
    const audienceRows = audiences.map((aud) => {
      const effectiveTarget =
        input.mode === 'classroom' &&
        aud.targetOrgId === orgId &&
        (aud.groupType === 'school_class' || aud.groupType === 'program_section' || aud.groupType === 'department')
          ? 'LRN'
          : aud.targetType || 'COL';
      const decision = evaluateTargetPolicy({
        actor,
        actorOrgId: orgId,
        target: effectiveTarget,
        targetOrgId: aud.targetOrgId,
        affiliatedOrgIds,
      });
      const isDirect = decision === 'S';
      return {
        session_id: session.id,
        target_org_id: aud.targetOrgId,
        group_type: hasCustomUsers && aud.groupType === 'org' ? 'invite_only' : aud.groupType,
        group_key: aud.groupKey,
        snapshot_version: 1,
        approval_status: isDirect ? 'approved' : 'pending',
        requested_by: user.id,
        requested_at: now,
        decided_by: isDirect ? user.id : null,
        decided_at: isDirect ? now : null,
        created_by: user.id,
      };
    });

    const { data: audData, error: audErr } = await connectDb
      .from('connect_session_audiences')
      .insert(audienceRows)
      .select('*');

    if (audErr) {
      throw new Error(`AUDIENCE_CREATE_FAILED: ${audErr.message}`);
    }
    insertedAudiences = (audData || []) as typeof insertedAudiences;

    // Unified Invitation Flow: auto-create participant + pending invitation rows
    // for Custom Users OR Entire Group (approved non-global audiences)
    let inviteTargetIds: string[] = [];
    if (input.participantUserIds?.length) {
      const candidateIds = Array.from(new Set(input.participantUserIds.filter((uid) => uid && uid !== user.id)));
      if (actor !== 'sp2' && candidateIds.length > 0) {
        const allowedOrgIds = new Set<string>([orgId, ...(actor === 'UNI' ? affiliatedOrgIds : [])]);
        const { data: targetUsers, error: targetUsersErr } = await supabase
          .from('users')
          .select('id, organizationId')
          .in('id', candidateIds);
        if (targetUsersErr) {
          throw new Error(`PARTICIPANT_LOOKUP_FAILED: ${targetUsersErr.message}`);
        }
        const userOrgMap = new Map(
          (targetUsers || []).map((u: { id: string; organizationId?: string | null }) => [u.id, u.organizationId ?? null]),
        );
        for (const uid of candidateIds) {
          const targetOrg = userOrgMap.get(uid);
          if (!targetOrg || !allowedOrgIds.has(targetOrg)) {
            throw new Error('FORBIDDEN');
          }
        }
      }
      inviteTargetIds = candidateIds;
    } else {
      const seenUsers = new Set<string>([user.id]);

      for (const aud of (insertedAudiences || []) as Array<{
        target_org_id: string;
        group_type: string;
        group_key: string;
        approval_status: string;
      }>) {
        if (aud.approval_status !== 'approved') continue;
        if (aud.target_org_id === platformOrgId(env)) continue;

        if (aud.group_type === 'school_class' && aud.group_key) {
          const { data: lrns } = await supabase
            .from('learners')
            .select('user_id')
            .eq('is_deleted', false)
            .eq('school_class_id', aud.group_key)
            .limit(300);
          for (const row of lrns || []) {
            const uid = row.user_id as string | null;
            if (uid && !seenUsers.has(uid)) {
              seenUsers.add(uid);
              inviteTargetIds.push(uid);
            }
          }
        } else if (aud.group_type === 'program_section' && aud.group_key) {
          const { data: sec } = await supabase
            .from('program_sections')
            .select('program_id')
            .eq('id', aud.group_key)
            .maybeSingle();
          let lrnQuery = supabase
            .from('learners')
            .select('user_id')
            .eq('is_deleted', false)
            .limit(300);
          if (sec?.program_id) {
            lrnQuery = lrnQuery.or(
              `program_section_id.eq.${aud.group_key},and(program_section_id.is.null,program_id.eq.${sec.program_id})`,
            );
          } else {
            lrnQuery = lrnQuery.eq('program_section_id', aud.group_key);
          }
          const { data: lrns } = await lrnQuery;
          for (const row of lrns || []) {
            const uid = row.user_id as string | null;
            if (uid && !seenUsers.has(uid)) {
              seenUsers.add(uid);
              inviteTargetIds.push(uid);
            }
          }
        } else if (aud.group_type === 'department' && aud.group_key) {
          const [{ data: deptSecs }, { data: deptProgs }] = await Promise.all([
            supabase.from('program_sections').select('id').eq('department_id', aud.group_key),
            supabase.from('programs').select('id').eq('department_id', aud.group_key),
          ]);
          const secIds = (deptSecs || []).map((s: { id: string }) => s.id);
          const progIds = (deptProgs || []).map((p: { id: string }) => p.id);
          const filters: string[] = [];
          if (secIds.length > 0) filters.push(`program_section_id.in.(${secIds.join(',')})`);
          if (progIds.length > 0) filters.push(`and(program_section_id.is.null,program_id.in.(${progIds.join(',')}))`);
          if (filters.length > 0) {
            const { data: lrns } = await supabase
              .from('learners')
              .select('user_id')
              .eq('is_deleted', false)
              .or(filters.join(','))
              .limit(500);
            for (const row of lrns || []) {
              const uid = row.user_id as string | null;
              if (uid && !seenUsers.has(uid)) {
                seenUsers.add(uid);
                inviteTargetIds.push(uid);
              }
            }
          }
        } else if (aud.group_type === 'org') {
          // Entire Group (org-wide): invite all learners, educators/lecturers, and admins in the org
          const [{ data: lrns }, { data: schEds }, { data: colEds }, { data: orgUsers }] = await Promise.all([
            supabase
              .from('learners')
              .select('user_id')
              .eq('is_deleted', false)
              .or(`school_id.eq.${aud.target_org_id},college_id.eq.${aud.target_org_id}`)
              .limit(300),
            supabase
              .from('school_educators')
              .select('user_id')
              .eq('school_id', aud.target_org_id)
              .limit(200),
            supabase
              .from('college_lecturers')
              .select('user_id')
              .eq('collegeId', aud.target_org_id)
              .limit(200),
            supabase
              .from('users')
              .select('id')
              .eq('organizationId', aud.target_org_id)
              .limit(200),
          ]);

          for (const row of [...(lrns || []), ...(schEds || []), ...(colEds || [])]) {
            const uid = row.user_id as string | null;
            if (uid && !seenUsers.has(uid)) {
              seenUsers.add(uid);
              inviteTargetIds.push(uid);
            }
          }
          for (const row of orgUsers || []) {
            const uid = row.id as string | null;
            if (uid && !seenUsers.has(uid)) {
              seenUsers.add(uid);
              inviteTargetIds.push(uid);
            }
          }
        }
      }
    }

    if (inviteTargetIds.length > 0) {
      const participantRole = input.mode === 'classroom' ? 'learner' : 'attendee';
      const extraRows = inviteTargetIds.map((uid) => ({
        session_id: session.id,
        user_id: uid,
        member_org_id: orgId,
        role: participantRole,
        grant_state: 'assigned',
        created_by: user.id,
      }));
      const { data: insertedParts, error: extraPartErr } = await connectDb
        .from('connect_session_participants')
        .insert(extraRows)
        .select('id');

      if (extraPartErr) {
        throw new Error(`PARTICIPANT_CREATE_FAILED: ${extraPartErr.message}`);
      }

      if (insertedParts?.length) {
        const inviteExpiry =
          new Date(session.scheduled_end) > new Date()
            ? session.scheduled_end
            : new Date(Date.now() + 24 * 3600 * 1000).toISOString();
        const invRows = insertedParts.map((p: { id: string }) => ({
          participant_id: p.id,
          admission_kind: 'invitation',
          status: 'pending',
          expires_at: inviteExpiry,
          invited_by: user.id,
        }));
        const { error: invErr } = await connectDb.from('connect_invitations').insert(invRows);
        if (invErr) {
          throw new Error(`INVITATION_CREATE_FAILED: ${invErr.message}`);
        }
      }
    }
  } catch (err) {
    // Roll back child rows first because FKs on connect_sessions use ON DELETE RESTRICT
    try {
      const { data: partRows } = await connectDb
        .from('connect_session_participants')
        .select('id')
        .eq('session_id', session.id);
      const partIds = (partRows || []).map((p: { id: string }) => p.id);
      if (partIds.length > 0) {
        await connectDb.from('connect_invitations').delete().in('participant_id', partIds);
      }
      await connectDb.from('connect_session_participants').delete().eq('session_id', session.id);
      await connectDb.from('connect_session_audiences').delete().eq('session_id', session.id);
      await connectDb.from('connect_sessions').delete().eq('id', session.id);
    } catch {
      // Preserve the original failure even if cleanup fails
    }
    throw err;
  }

  // Record transactional outbox + push generic notification via realtime-worker queue
  await connectDb.from('connect_outbox').insert({
    event_key: `session.created:${session.id}:v1`,
    aggregate_type: 'connect_session',
    aggregate_id: session.id,
    aggregate_version: 1,
    event_type: 'session.created',
    payload: {
      sessionId: session.id,
      mode: input.mode,
      title: session.title,
      targetOrgIds: audiences.map((a) => a.targetOrgId),
    },
    state: 'delivered',
    delivered_at: now,
  });

  await notifyBroadcast(
    env,
    'connect:notifications',
    'session_created',
    {
      sessionId: session.id,
      mode: input.mode,
      title: session.title,
      scheduledStart: session.scheduled_start,
      targetOrgIds: audiences.map((a) => a.targetOrgId),
      pendingApprovalOrgIds: (insertedAudiences || [])
        .filter((a: { approval_status: string }) => a.approval_status === 'pending')
        .map((a: { target_org_id: string }) => a.target_org_id),
    },
    user.id,
  );

  return { session, audiences: insertedAudiences || [] };
}

export async function listConnectSessions(env: PagesEnv, user: AuthUserLike) {
  const actor = getActorFromUser(user, env);
  const orgId = await resolveUserOrgId(env, user);
  const supabase = getServiceClient(env);
  const connectDb = supabase.schema('connect');

  if (actor === 'sp2') {
    const { data, error } = await connectDb
      .from('connect_sessions')
      .select('*, connect_policy_versions(mode, owner_org_id), connect_session_audiences(*)')
      .order('scheduled_start', { ascending: false })
      .limit(100);
    if (error) throw new Error(error.message);
    return data || [];
  }

  // Find sessions where user is a participant OR belongs to an approved org audience
  const { data: partRows } = await connectDb
    .from('connect_session_participants')
    .select('id, session_id, grant_state')
    .eq('user_id', user.id);

  const partIds = (partRows || []).map((r: { id: string }) => r.id);
  const blockedSessionIds = new Set<string>();
  if (partIds.length > 0) {
    const { data: myInvs } = await connectDb
      .from('connect_invitations')
      .select('participant_id, status')
      .in('participant_id', partIds);
    const partToSession = new Map(
      (partRows || []).map((r: { id: string; session_id: string }) => [r.id, r.session_id]),
    );
    const acceptedPartIds = new Set(
      (myInvs || [])
        .filter((inv: { status: string }) => inv.status === 'accepted')
        .map((inv: { participant_id: string }) => inv.participant_id),
    );
    for (const inv of myInvs || []) {
      const sid = partToSession.get(inv.participant_id);
      if (sid && inv.status !== 'accepted' && !acceptedPartIds.has(inv.participant_id)) {
        blockedSessionIds.add(sid);
      }
    }
  }

  const participantSessionIds = new Set<string>(
    (partRows || [])
      .filter(
        (r: { session_id: string; grant_state: string }) =>
          (r.grant_state === 'assigned' || r.grant_state === 'admitted') && !blockedSessionIds.has(r.session_id),
      )
      .map((r: { session_id: string }) => r.session_id),
  );
  const sessionIds = new Set<string>(participantSessionIds);

  const platformOrg = platformOrgId(env);
  const audienceOrgIds = [...new Set([orgId, platformOrg].filter((id): id is string => !!id))];

  const { data: audRows } = await connectDb
    .from('connect_session_audiences')
    .select('session_id, target_org_id, group_type, group_key')
    .in('target_org_id', audienceOrgIds)
    .eq('approval_status', 'approved');

  let learnerClassId: string | null = null;
  let learnerSectionId: string | null = null;
  let learnerProgramId: string | null = null;
  let learnerDeptId: string | null = null;
  let learnerProgramSections = new Set<string>();
  if (actor === 'LRN') {
    const { data: lrn } = await supabase
      .from('learners')
      .select('school_class_id, program_section_id, program_id')
      .eq('user_id', user.id)
      .eq('is_deleted', false)
      .maybeSingle();
    learnerClassId = lrn?.school_class_id || null;
    learnerSectionId = lrn?.program_section_id || null;
    learnerProgramId = lrn?.program_id || null;
    if (learnerSectionId) {
      const { data: sec } = await supabase
        .from('program_sections')
        .select('department_id')
        .eq('id', learnerSectionId)
        .maybeSingle();
      learnerDeptId = sec?.department_id || null;
    } else if (learnerProgramId) {
      const [{ data: prog }, { data: pSecs }] = await Promise.all([
        supabase.from('programs').select('department_id').eq('id', learnerProgramId).maybeSingle(),
        supabase.from('program_sections').select('id').eq('program_id', learnerProgramId),
      ]);
      learnerDeptId = prog?.department_id || null;
      learnerProgramSections = new Set((pSecs || []).map((s: { id: string }) => s.id));
    }
  }

  for (const row of (audRows || []) as Array<{
    session_id: string;
    target_org_id: string;
    group_type: string;
    group_key: string;
  }>) {
    if (row.group_type === 'invite_only' && !isAdminPolicyActor(actor)) {
      continue;
    }
    if (actor === 'LRN' && row.target_org_id !== platformOrg) {
      const matchesGroup =
        row.group_type === 'org' ||
        (row.group_type === 'school_class' && learnerClassId && row.group_key === learnerClassId) ||
        (row.group_type === 'program_section' &&
          ((learnerSectionId && row.group_key === learnerSectionId) ||
            (!learnerSectionId && learnerProgramSections.has(row.group_key)))) ||
        (row.group_type === 'department' && learnerDeptId && row.group_key === learnerDeptId);
      if (!matchesGroup) continue;
    }
    if (blockedSessionIds.has(row.session_id)) continue;
    sessionIds.add(row.session_id);
  }

  if (sessionIds.size === 0) return [];

  const { data, error } = await connectDb
    .from('connect_sessions')
    .select('*, connect_policy_versions(mode, owner_org_id), connect_session_audiences(*)')
    .in('id', Array.from(sessionIds))
    .order('scheduled_start', { ascending: false });

  if (error) throw new Error(error.message);
  return (data || []).filter((sess: {
    id: string;
    created_by: string;
    connect_policy_versions?: { mode?: string } | Array<{ mode?: string }> | null;
  }) => {
    const pol = Array.isArray(sess.connect_policy_versions)
      ? sess.connect_policy_versions[0]
      : sess.connect_policy_versions;
    if (pol?.mode === 'classroom' && actor !== 'LRN') {
      return sess.created_by === user.id || participantSessionIds.has(sess.id);
    }
    return true;
  });
}

export async function getAcademicOptions(
  env: PagesEnv,
  user: AuthUserLike,
  requestedOrgId?: string | null,
) {
  const actor = getActorFromUser(user, env);
  const ownOrgId = await resolveUserOrgId(env, user);
  const supabase = getServiceClient(env);

  const targetOrgId =
    actor === 'sp2' || actor === 'UNI'
      ? requestedOrgId || ownOrgId
      : ownOrgId;

  if (!targetOrgId) {
    return {
      actor,
      ownOrgId: null,
      ownOrgName: null,
      ownOrgType: null,
      schoolClasses: [],
      departments: [],
      programs: [],
      programSections: [],
      affiliatedColleges: [],
    };
  }

  // Non-SP2/Non-UNI users can only inspect their own org's academic groups
  if (actor !== 'sp2' && actor !== 'UNI' && requestedOrgId && requestedOrgId !== ownOrgId) {
    throw new Error('FORBIDDEN');
  }

  const { data: ownOrg } = await supabase
    .from('organizations')
    .select('id, name, organization_type')
    .eq('id', ownOrgId || targetOrgId)
    .maybeSingle();

  let schoolClasses: Array<Record<string, unknown>> = [];
  let departments: Array<Record<string, unknown>> = [];
  let programs: Array<Record<string, unknown>> = [];
  let programSections: Array<Record<string, unknown>> = [];
  let affiliatedColleges: Array<Record<string, unknown>> = [];

  if (actor === 'UNI' && ownOrgId) {
    const { data: cols } = await supabase
      .from('university_colleges')
      .select('id, college_id, name, code')
      .eq('university_id', ownOrgId)
      .order('name', { ascending: true });
    affiliatedColleges = cols || [];

    if (requestedOrgId && requestedOrgId !== ownOrgId) {
      const affiliatedIds = await getAffiliatedCollegeIds(env, ownOrgId);
      const isAffiliated =
        affiliatedIds.includes(requestedOrgId) ||
        affiliatedColleges.some(
          (c) => String(c.college_id || '') === requestedOrgId || String(c.id || '') === requestedOrgId,
        );
      if (!isAffiliated) {
        throw new Error('FORBIDDEN');
      }
    }
  }

  // School classes (filter by assigned classes for school educators)
  let skipSchoolClasses = false;
  let classQuery = supabase
    .from('school_classes')
    .select('id, name, grade, section, academic_year')
    .eq('school_id', targetOrgId)
    .order('grade', { ascending: true });

  if (actor === 'EDU') {
    const { data: edu } = await supabase
      .from('school_educators')
      .select('id')
      .eq('user_id', user.id)
      .maybeSingle();
    if (edu?.id) {
      const { data: assigned } = await supabase
        .from('school_educator_class_assignments')
        .select('class_id')
        .eq('educator_id', edu.id);
      const classIds = (assigned || []).map((a: { class_id: string }) => a.class_id);
      if (classIds.length > 0) {
        classQuery = classQuery.in('id', classIds);
      } else {
        skipSchoolClasses = true;
      }
    }
  }
  if (!skipSchoolClasses) {
    const { data: scData } = await classQuery;
    schoolClasses = scData || [];
  }

  // College departments -> programs -> program_sections
  const { data: deptData } = await supabase
    .from('departments')
    .select('id, name, code')
    .eq('college_id', targetOrgId)
    .order('name', { ascending: true });
  departments = deptData || [];

  const deptIds = departments.map((d) => String(d.id));
  if (deptIds.length > 0) {
    const { data: progData } = await supabase
      .from('programs')
      .select('id, department_id, name, code, degree_level')
      .in('department_id', deptIds)
      .order('name', { ascending: true });
    programs = progData || [];

    const { data: secData } = await supabase
      .from('program_sections')
      .select('id, department_id, program_id, semester, section, academic_year')
      .in('department_id', deptIds)
      .order('semester', { ascending: true });
    programSections = secData || [];
  }

  return {
    actor,
    ownOrgId,
    ownOrgName: ownOrg?.name || null,
    ownOrgType: ownOrg?.organization_type || null,
    schoolClasses,
    departments,
    programs,
    programSections,
    affiliatedColleges,
  };
}

export async function getConnectSessionDetail(env: PagesEnv, user: AuthUserLike, sessionId: string) {
  const sessions = await listConnectSessions(env, user);
  return sessions.find((s: { id: string }) => s.id === sessionId) || null;
}

export async function cancelConnectSession(
  env: PagesEnv,
  user: AuthUserLike,
  sessionId: string,
  reason?: string,
) {
  const supabase = getServiceClient(env);
  const connectDb = supabase.schema('connect');
  const actor = getActorFromUser(user, env);

  const { data: session } = await connectDb
    .from('connect_sessions')
    .select('id, state, created_by, title, provider_room_name')
    .eq('id', sessionId)
    .maybeSingle();

  if (!session) throw new Error('NOT_FOUND');
  if (session.created_by !== user.id && actor !== 'sp2') {
    throw new Error('FORBIDDEN');
  }
  if (session.state === 'ended' || session.state === 'cancelled') {
    throw new Error('INVALID_STATE_TRANSITION');
  }

  const now = new Date().toISOString();
  if (session.state === 'live' || session.state === 'starting') {
    const { data: parts, error: partsErr } = await connectDb
      .from('connect_session_participants')
      .select('id')
      .eq('session_id', sessionId);
    if (partsErr) throw new Error(partsErr.message);

    const partIds = (parts || []).map((p: { id: string }) => p.id);
    const CHUNK = 100;
    for (let i = 0; i < partIds.length; i += CHUNK) {
      const partChunk = partIds.slice(i, i + CHUNK);
      const { data: grants, error: grantsErr } = await connectDb
        .from('connect_media_grants')
        .select('id')
        .in('participant_id', partChunk);
      if (grantsErr) throw new Error(grantsErr.message);

      const grantIds = (grants || []).map((g: { id: string }) => g.id);
      for (let j = 0; j < grantIds.length; j += CHUNK) {
        const { error: intErr } = await connectDb
          .from('connect_attendance_intervals')
          .update({ left_at: now })
          .in('media_grant_id', grantIds.slice(j, j + CHUNK))
          .is('left_at', null);
        if (intErr) throw new Error(intErr.message);
      }
      const { error: revokeErr } = await connectDb
        .from('connect_media_grants')
        .update({ state: 'revoked', revoked_at: now })
        .in('participant_id', partChunk)
        .eq('state', 'issued');
      if (revokeErr) throw new Error(revokeErr.message);
    }
  }

  const { data: updated, error } = await connectDb
    .from('connect_sessions')
    .update({
      state: 'cancelled',
      cancelled_by: user.id,
      cancelled_at: now,
      cancellation_reason: reason || null,
      ...(session.state === 'live' || session.state === 'starting'
        ? { provider_state: 'closed', provider_closed_at: now }
        : {}),
      updated_by: user.id,
    })
    .eq('id', sessionId)
    .in('state', ['scheduled', 'starting', 'live'])
    .select('*')
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!updated) throw new Error('INVALID_STATE_TRANSITION');

  if ((session.state === 'live' || session.state === 'starting') && session.provider_room_name) {
    try {
      await closeLiveKitRoom(env, session.provider_room_name as string);
    } catch (err) {
      console.warn('[Connect] closeLiveKitRoom warning on cancel:', err);
    }
  }

  await notifyBroadcast(
    env,
    `connect:session:${sessionId}`,
    'session_cancelled',
    { sessionId, title: session.title },
    user.id,
  );

  return updated;
}

export async function listPendingApprovals(env: PagesEnv, user: AuthUserLike) {
  const actor = getActorFromUser(user, env);
  if (!isAdminPolicyActor(actor)) throw new Error('FORBIDDEN');

  const orgId = await resolveUserOrgId(env, user);
  const connectDb = getServiceClient(env).schema('connect');

  let query = connectDb
    .from('connect_session_audiences')
    .select('*, connect_sessions(id, title, scheduled_start, scheduled_end, state, connect_policy_versions(mode))')
    .eq('approval_status', 'pending')
    .order('requested_at', { ascending: false });

  if (actor !== 'sp2') {
    if (!orgId) throw new Error('FORBIDDEN');
    query = query.eq('target_org_id', orgId);
  }

  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data || []).filter((row: Record<string, unknown>) => {
    const sess = Array.isArray(row.connect_sessions)
      ? (row.connect_sessions[0] as Record<string, unknown> | undefined)
      : (row.connect_sessions as Record<string, unknown> | undefined);
    const pol = sess?.connect_policy_versions as { mode?: string } | Array<{ mode?: string }> | undefined;
    const mode = Array.isArray(pol) ? pol[0]?.mode : pol?.mode;
    return mode !== 'classroom';
  });
}

export async function decideAudienceApproval(
  env: PagesEnv,
  user: AuthUserLike,
  audienceId: string,
  decision: 'approved' | 'rejected',
  reason?: string,
) {
  const actor = getActorFromUser(user, env);
  if (!isAdminPolicyActor(actor)) throw new Error('FORBIDDEN');

  const orgId = await resolveUserOrgId(env, user);
  const connectDb = getServiceClient(env).schema('connect');

  const { data: aud } = await connectDb
    .from('connect_session_audiences')
    .select('*')
    .eq('id', audienceId)
    .maybeSingle();

  if (!aud) throw new Error('NOT_FOUND');
  if (actor !== 'sp2' && (!orgId || aud.target_org_id !== orgId)) throw new Error('FORBIDDEN');
  if (aud.approval_status !== 'pending') throw new Error('ALREADY_DECIDED');

  const { data: updated, error } = await connectDb
    .from('connect_session_audiences')
    .update({
      approval_status: decision,
      decided_by: user.id,
      decided_at: new Date().toISOString(),
      decision_reason: reason || null,
    })
    .eq('id', audienceId)
    .select('*')
    .single();

  if (error) throw new Error(error.message);

  await notifyBroadcast(
    env,
    'connect:notifications',
    'audience_approval_decided',
    {
      audienceId,
      sessionId: aud.session_id,
      targetOrgId: aud.target_org_id,
      decision,
    },
    user.id,
  );

  return updated;
}

export async function getModePolicies(env: PagesEnv, user: AuthUserLike, orgIdParam?: string | null) {
  const actor = getActorFromUser(user, env);
  const userOrgId = await resolveUserOrgId(env, user);
  const targetOrgId = actor === 'sp2' && orgIdParam ? orgIdParam : userOrgId;
  if (!targetOrgId) throw new Error('MISSING_ORGANIZATION');

  if (actor === 'EDU') {
    const allowed = await getEducatorSessionPermission(env, user, targetOrgId);
    return [{ id: 'edu-role-policy', org_id: targetOrgId, mode: 'classroom', enabled: allowed }];
  }

  const { data, error } = await getServiceClient(env)
    .schema('connect')
    .from('connect_mode_flags')
    .select('*')
    .eq('org_id', targetOrgId);

  if (error) throw new Error(error.message);
  return data || [];
}

export async function updateModePolicyFlag(
  env: PagesEnv,
  user: AuthUserLike,
  input: { orgId?: string; mode: 'classroom' | 'webinar'; enabled: boolean },
) {
  const actor = getActorFromUser(user, env);
  if (!isAdminPolicyActor(actor)) throw new Error('FORBIDDEN');

  const userOrgId = await resolveUserOrgId(env, user);
  const targetOrgId = actor === 'sp2' && input.orgId ? input.orgId : userOrgId;
  if (!targetOrgId) throw new Error('MISSING_ORGANIZATION');

  const connectDb = getServiceClient(env).schema('connect');
  const { data, error } = await connectDb
    .from('connect_mode_flags')
    .upsert(
      {
        org_id: targetOrgId,
        mode: input.mode,
        enabled: input.enabled,
        updated_by: user.id,
      },
      { onConflict: 'org_id,mode' },
    )
    .select('*')
    .single();

  if (error) throw new Error(error.message);

  await notifyBroadcast(
    env,
    'connect:notifications',
    'mode_flag_updated',
    { orgId: targetOrgId, mode: input.mode, enabled: input.enabled },
    user.id,
  );

  return data;
}


export async function listEligibleUsers(
  env: PagesEnv,
  user: AuthUserLike,
  params: {
    orgId?: string | null;
    participantType?: 'learners' | 'educators' | 'both';
    groupType?: string | null;
    groupKey?: string | null;
    q?: string | null;
  },
) {
  const actor = getActorFromUser(user, env);
  if (actor === 'LRN') throw new Error('FORBIDDEN');
  const userOrgId = await resolveUserOrgId(env, user);
  const targetOrgId = actor === 'sp2' && params.orgId ? params.orgId : userOrgId;
  if (!targetOrgId) return [];

  const supabase = getServiceClient(env);
  const pType = params.participantType || 'learners';
  const results: Array<{ user_id: string; name: string; email: string; role: string }> = [];
  const seen = new Set<string>([user.id]);

  if (pType === 'learners' || pType === 'both') {
    let skipLearners = false;
    let lrnQuery = supabase
      .from('learners')
      .select('user_id, name, email, school_id, college_id, school_class_id, program_section_id')
      .eq('is_deleted', false)
      .or(`school_id.eq.${targetOrgId},college_id.eq.${targetOrgId}`)
      .limit(200);

    if (params.groupType === 'school_class' && params.groupKey) {
      lrnQuery = lrnQuery.eq('school_class_id', params.groupKey);
    } else if (params.groupType === 'program_section' && params.groupKey) {
      lrnQuery = lrnQuery.eq('program_section_id', params.groupKey);
    } else if (actor === 'EDU') {
      const { data: edu } = await supabase
        .from('school_educators')
        .select('id')
        .eq('user_id', user.id)
        .maybeSingle();
      if (edu?.id) {
        const { data: assigned } = await supabase
          .from('school_educator_class_assignments')
          .select('class_id')
          .eq('educator_id', edu.id);
        const classIds = (assigned || []).map((a: { class_id: string }) => a.class_id);
        if (classIds.length > 0) {
          lrnQuery = lrnQuery.in('school_class_id', classIds);
        } else {
          skipLearners = true;
        }
      }
    }

    const { data: lrns } = skipLearners ? { data: [] } : await lrnQuery;
    for (const row of lrns || []) {
      const uid = row.user_id as string | null;
      if (!uid || seen.has(uid)) continue;
      seen.add(uid);
      results.push({
        user_id: uid,
        name: (row.name as string) || '',
        email: (row.email as string) || '',
        role: 'learner',
      });
    }
  }

  if (pType === 'educators' || pType === 'both') {
    const [{ data: schEds }, { data: colEds }] = await Promise.all([
      supabase
        .from('school_educators')
        .select('user_id, first_name, last_name, email')
        .eq('school_id', targetOrgId)
        .limit(200),
      supabase
        .from('college_lecturers')
        .select('user_id, first_name, last_name, email')
        .eq('collegeId', targetOrgId)
        .limit(200),
    ]);

    for (const row of [...(schEds || []), ...(colEds || [])]) {
      const uid = row.user_id as string | null;
      if (!uid || seen.has(uid)) continue;
      seen.add(uid);
      const fullName = [row.first_name, row.last_name].filter(Boolean).join(' ').trim();
      results.push({
        user_id: uid,
        name: fullName,
        email: (row.email as string) || '',
        role: 'educator',
      });
    }
  }

  const q = params.q?.trim().toLowerCase();
  if (!q) return results;
  return results.filter(
    (u) => u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q),
  );
}

async function assertCanManageSessionInvitations(
  env: PagesEnv,
  user: AuthUserLike,
  actor: PolicyActor,
  session: { created_by?: string | null; sponsor_ref?: string | null },
) {
  if (actor === 'sp2' || session.created_by === user.id) return;
  if (isAdminPolicyActor(actor)) {
    const callerOrgId = await resolveUserOrgId(env, user);
    if (callerOrgId && session.sponsor_ref === callerOrgId) return;
  }
  throw new Error('FORBIDDEN');
}

export async function sendSessionInvitations(
  env: PagesEnv,
  user: AuthUserLike,
  sessionId: string,
  input: { userIds: string[]; expiresAt: string },
) {
  const actor = getActorFromUser(user, env);
  if (actor === 'LRN') throw new Error('FORBIDDEN');

  const connectDb = getServiceClient(env).schema('connect');
  const { data: session } = await connectDb
    .from('connect_sessions')
    .select('id, sponsor_ref, created_by, connect_policy_versions(mode)')
    .eq('id', sessionId)
    .maybeSingle();

  if (!session) throw new Error('NOT_FOUND');
  await assertCanManageSessionInvitations(env, user, actor, session);

  const expiresMs = new Date(input.expiresAt).getTime();
  if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
    throw new Error('INVALID_SCHEDULE_WINDOW');
  }
  const expiresAtIso = new Date(expiresMs).toISOString();

  const mode = (session.connect_policy_versions as { mode?: string } | null)?.mode || 'classroom';
  const defaultRole = mode === 'classroom' ? 'learner' : 'attendee';
  const cleanIds = Array.from(new Set((input.userIds || []).filter((id) => id && id !== user.id)));
  if (!cleanIds.length) return [];

  const { data: targetUsers, error: targetUsersErr } = await getServiceClient(env)
    .from('users')
    .select('id, organizationId')
    .in('id', cleanIds);
  if (targetUsersErr) {
    throw new Error(targetUsersErr.message);
  }
  const orgByUser = new Map(
    (targetUsers || []).map((u: { id: string; organizationId?: string | null }) => [u.id, u.organizationId ?? null]),
  );

  if (actor !== 'sp2') {
    const callerOrgId = await resolveUserOrgId(env, user);
    if (!callerOrgId) throw new Error('FORBIDDEN');
    const affiliatedOrgIds = actor === 'UNI' ? await getAffiliatedCollegeIds(env, callerOrgId) : [];
    const allowedOrgIds = new Set<string>(
      [session.sponsor_ref as string | null, callerOrgId, ...affiliatedOrgIds].filter(
        (id): id is string => Boolean(id),
      ),
    );
    for (const uid of cleanIds) {
      const targetOrg = orgByUser.get(uid);
      if (!targetOrg || !allowedOrgIds.has(targetOrg)) {
        throw new Error('FORBIDDEN');
      }
    }
  }

  const createdInvites: Record<string, unknown>[] = [];
  for (const uid of cleanIds) {
    let { data: part } = await connectDb
      .from('connect_session_participants')
      .select('id, grant_state')
      .eq('session_id', sessionId)
      .eq('user_id', uid)
      .maybeSingle();

    if (!part) {
      const { data: insertedPart, error: partErr } = await connectDb
        .from('connect_session_participants')
        .insert({
          session_id: sessionId,
          user_id: uid,
          member_org_id: orgByUser.get(uid) ?? session.sponsor_ref,
          role: defaultRole,
          grant_state: 'assigned',
          created_by: user.id,
        })
        .select('id, grant_state')
        .single();
      if (partErr || !insertedPart) {
        throw new Error(partErr?.message || 'PARTICIPANT_CREATE_FAILED');
      }
      part = insertedPart;
    } else if (part.grant_state === 'removed' || part.grant_state === 'revoked') {
      const { error: resetErr } = await connectDb
        .from('connect_session_participants')
        .update({ grant_state: 'assigned' })
        .eq('id', part.id);
      if (resetErr) {
        throw new Error(resetErr.message);
      }
    }

    const { data: existingInv } = await connectDb
      .from('connect_invitations')
      .select('*')
      .eq('participant_id', part.id)
      .in('status', ['pending', 'accepted'])
      .maybeSingle();

    if (existingInv) {
      createdInvites.push(existingInv);
      continue;
    }

    const { data: inv, error: invErr } = await connectDb
      .from('connect_invitations')
      .insert({
        participant_id: part.id,
        admission_kind: 'invitation',
        status: 'pending',
        expires_at: expiresAtIso,
        invited_by: user.id,
      })
      .select('*')
      .single();

    if (invErr || !inv) {
      throw new Error(invErr?.message || 'INVITATION_CREATE_FAILED');
    }
    createdInvites.push(inv);
  }

  await notifyBroadcast(
    env,
    'connect:notifications',
    'invitation_sent',
    { sessionId, userIds: cleanIds },
    user.id,
  );

  return createdInvites;
}

export async function listMyInvitations(env: PagesEnv, user: AuthUserLike) {
  const connectDb = getServiceClient(env).schema('connect');
  const { data: parts } = await connectDb
    .from('connect_session_participants')
    .select('id, session_id, connect_sessions(id, title, scheduled_start, scheduled_end, state, connect_policy_versions(mode))')
    .eq('user_id', user.id);

  const partIds = (parts || []).map((p: { id: string }) => p.id);
  if (!partIds.length) return [];

  const { data: invites, error } = await connectDb
    .from('connect_invitations')
    .select('*')
    .in('participant_id', partIds)
    .eq('status', 'pending')
    .gt('expires_at', new Date().toISOString())
    .order('created_at', { ascending: false });

  if (error) throw new Error(error.message);

  const partMap = new Map((parts || []).map((p) => [p.id, p]));
  return (invites || []).map((inv: { participant_id: string }) => {
    const part = partMap.get(inv.participant_id);
    const sessionObj = Array.isArray(part?.connect_sessions)
      ? part?.connect_sessions[0] || null
      : part?.connect_sessions || null;
    return {
      ...inv,
      session_id: part?.session_id,
      connect_sessions: sessionObj,
    };
  });
}

export async function listSessionInvitations(env: PagesEnv, user: AuthUserLike, sessionId: string) {
  const actor = getActorFromUser(user, env);
  const connectDb = getServiceClient(env).schema('connect');

  const { data: session } = await connectDb
    .from('connect_sessions')
    .select('id, sponsor_ref, created_by')
    .eq('id', sessionId)
    .maybeSingle();
  if (!session) throw new Error('NOT_FOUND');
  await assertCanManageSessionInvitations(env, user, actor, session);

  const { data: parts } = await connectDb
    .from('connect_session_participants')
    .select('id, user_id')
    .eq('session_id', sessionId);
  const partIds = (parts || []).map((p: { id: string }) => p.id);
  if (!partIds.length) return [];

  const { data: invites, error } = await connectDb
    .from('connect_invitations')
    .select('*')
    .in('participant_id', partIds)
    .order('created_at', { ascending: false });

  if (error) throw new Error(error.message);
  const partUserMap = new Map((parts || []).map((p: { id: string; user_id: string }) => [p.id, p.user_id]));
  return (invites || []).map((inv: { participant_id: string }) => ({
    ...inv,
    user_id: partUserMap.get(inv.participant_id) || null,
  }));
}

export async function decideSessionInvitation(
  env: PagesEnv,
  user: AuthUserLike,
  sessionId: string,
  inviteId: string,
  input: { action: 'accept' | 'decline' | 'revoke'; expectedVersion?: number },
) {
  const actor = getActorFromUser(user, env);
  const connectDb = getServiceClient(env).schema('connect');

  const { data: inv } = await connectDb
    .from('connect_invitations')
    .select('*')
    .eq('id', inviteId)
    .maybeSingle();

  if (!inv) throw new Error('NOT_FOUND');

  const { data: part } = await connectDb
    .from('connect_session_participants')
    .select('id, session_id, user_id')
    .eq('id', inv.participant_id)
    .eq('session_id', sessionId)
    .maybeSingle();

  if (!part) throw new Error('NOT_FOUND');
  if (inv.status !== 'pending') throw new Error('ALREADY_DECIDED');
  if (new Date(inv.expires_at) <= new Date()) throw new Error('INVITATION_EXPIRED');
  if (input.expectedVersion !== undefined && inv.version !== input.expectedVersion) {
    throw new Error('ALREADY_DECIDED');
  }

  if (input.action === 'revoke') {
    const { data: session } = await connectDb
      .from('connect_sessions')
      .select('created_by, sponsor_ref')
      .eq('id', sessionId)
      .maybeSingle();
    if (!session) throw new Error('NOT_FOUND');
    await assertCanManageSessionInvitations(env, user, actor, session);
  } else if (part.user_id !== user.id) {
    throw new Error('FORBIDDEN');
  }

  const now = new Date().toISOString();
  const nextStatus =
    input.action === 'accept' ? 'accepted' : input.action === 'decline' ? 'rejected' : 'revoked';
  const nextGrantState =
    input.action === 'accept' ? 'admitted' : input.action === 'decline' ? 'removed' : 'revoked';

  const currentVersion = inv.version ?? 1;
  const updatePayload: Record<string, unknown> = {
    status: nextStatus,
    version: currentVersion + 1,
    decided_by: user.id,
    decided_at: now,
  };
  if (input.action === 'accept') updatePayload.accepted_at = now;
  if (input.action === 'revoke') {
    updatePayload.revoked_by = user.id;
    updatePayload.revoked_at = now;
  }

  const { data: updated, error } = await connectDb
    .from('connect_invitations')
    .update(updatePayload)
    .eq('id', inviteId)
    .eq('status', 'pending')
    .eq('version', currentVersion)
    .select('*')
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!updated) throw new Error('ALREADY_DECIDED');

  const partUpdate: Record<string, unknown> = {
    grant_state: nextGrantState,
  };
  if (input.action === 'accept') {
    partUpdate.admitted_by = user.id;
    partUpdate.admitted_at = now;
  } else if (input.action === 'revoke') {
    partUpdate.revoked_by = user.id;
    partUpdate.revoked_at = now;
  }

  const { error: partUpdateErr } = await connectDb
    .from('connect_session_participants')
    .update(partUpdate)
    .eq('id', part.id);
  if (partUpdateErr) throw new Error(partUpdateErr.message);

  await notifyBroadcast(
    env,
    'connect:notifications',
    'invitation_decided',
    { sessionId, inviteId, status: nextStatus },
    user.id,
  );

  return updated;
}
