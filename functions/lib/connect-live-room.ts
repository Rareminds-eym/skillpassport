import { getServiceClient } from './supabase';
import { notifyBroadcast } from './realtime';
import {
  closeLiveKitRoom,
  createLiveKitRoom,
  mintLiveKitToken,
  updateLiveKitParticipantPermissions,
  verifyLiveKitWebhook,
  type ConnectTrackSource,
} from './connect-livekit';
import { isAdminPolicyActor } from './connect-policy';
import { getActorFromUser, type AuthUserLike } from './connect-sessions';
import { platformOrgId } from './platform-org';
import type { PagesEnv } from './types';

const PROVIDER_PROJECT = 'livekit-cloud';

interface RoomHostTokenPayload {
  userId: string;
  email?: string;
  roles: string[];
  sessionId: string;
  exp: number;
}

async function hmacSign(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function getConnectRoomTokenSecret(env: PagesEnv): string | undefined {
  if (env.LTE_INTERNAL_SECRET?.trim()) {
    return `connect-room-token:${env.LTE_INTERNAL_SECRET.trim()}`;
  }
  if (env.LIVEKIT_API_SECRET?.trim()) {
    return `connect-room-token:${env.LIVEKIT_API_SECRET.trim()}`;
  }
  return undefined;
}

function timingSafeEqualBase64(a: string, b: string): boolean {
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

export async function signConnectRoomToken(secret: string, payload: Omit<RoomHostTokenPayload, 'exp'>): Promise<string> {
  const full: RoomHostTokenPayload = { ...payload, exp: Date.now() + 3 * 60 * 60 * 1000 };
  const bytes = new TextEncoder().encode(JSON.stringify(full));
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  const body = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const sig = await hmacSign(secret, body);
  return `${body}.${sig}`;
}

export async function verifyConnectRoomToken(
  secret: string,
  token: string,
  expectedSessionId?: string,
): Promise<RoomHostTokenPayload | null> {
  try {
    if (!expectedSessionId) return null;
    const [body, sig] = token.split('.');
    if (!body || !sig || !secret) return null;
    const expectedSig = await hmacSign(secret, body);
    if (!timingSafeEqualBase64(sig, expectedSig)) return null;
    const padded = body.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((body.length + 3) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as RoomHostTokenPayload;
    if (!parsed.userId || !parsed.exp || Date.now() > parsed.exp) return null;
    if (parsed.sessionId !== expectedSessionId) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function resolveUserOrgId(env: PagesEnv, user: AuthUserLike): Promise<string | null> {
  const claimOrg = user.organizationId ?? user.organization_id ?? null;
  if (claimOrg) return claimOrg;
  const { data } = await getServiceClient(env)
    .from('users')
    .select('organizationId')
    .eq('id', user.id)
    .maybeSingle();
  return (data?.organizationId as string | null) ?? null;
}

export async function startConnectSession(
  env: PagesEnv,
  user: AuthUserLike,
  sessionId: string,
) {
  const connectDb = getServiceClient(env).schema('connect');
  const actor = getActorFromUser(user, env);

  const { data: session } = await connectDb
    .from('connect_sessions')
    .select('*, connect_policy_versions(max_participants)')
    .eq('id', sessionId)
    .maybeSingle();

  if (!session) throw new Error('NOT_FOUND');
  if (session.state === 'ended' || session.state === 'cancelled') {
    throw new Error('INVALID_STATE_TRANSITION');
  }

  // Only creator/host/teacher or SP2 admin can start
  const { data: participant } = await connectDb
    .from('connect_session_participants')
    .select('id, role, grant_state')
    .eq('session_id', sessionId)
    .eq('user_id', user.id)
    .maybeSingle();

  const isHost =
    session.created_by === user.id ||
    actor === 'sp2' ||
    (participant && (participant.role === 'host' || participant.role === 'teacher'));

  if (!isHost) throw new Error('FORBIDDEN');

  if (session.state === 'live' && session.provider_room_name) {
    return session;
  }

  // Enforce single active live session per user across all roles (ignore stale 'starting' sessions > 60s old)
  const staleCutoff = new Date(Date.now() - 60_000).toISOString();
  const { data: activeOwn } = await connectDb
    .from('connect_sessions')
    .select('id, title')
    .eq('created_by', user.id)
    .or(`state.eq.live,and(state.eq.starting,updated_at.gt.${staleCutoff})`)
    .neq('id', sessionId)
    .limit(1)
    .maybeSingle();

  if (activeOwn) {
    throw new Error('ACTIVE_SESSION_EXISTS');
  }

  const claimNow = new Date().toISOString();
  let { data: claimed, error: claimErr } = await connectDb
    .from('connect_sessions')
    .update({
      state: 'starting',
      updated_at: claimNow,
      updated_by: user.id,
    })
    .eq('id', sessionId)
    .eq('state', 'scheduled')
    .select('*')
    .maybeSingle();

  if (claimErr) throw new Error(claimErr.message);

  // Recover a stranded 'starting' session if its lease (>60s) has expired
  if (!claimed && session.state === 'starting') {
    const { data: reclaimed, error: reclaimErr } = await connectDb
      .from('connect_sessions')
      .update({
        state: 'starting',
        updated_at: claimNow,
        updated_by: user.id,
      })
      .eq('id', sessionId)
      .eq('state', 'starting')
      .lte('updated_at', staleCutoff)
      .select('*')
      .maybeSingle();
    if (reclaimErr) throw new Error(reclaimErr.message);
    claimed = reclaimed;
  }

  if (!claimed) {
    const { data: latest } = await connectDb
      .from('connect_sessions')
      .select('*')
      .eq('id', sessionId)
      .maybeSingle();
    if (latest?.state === 'live' && latest.provider_room_name) {
      return latest;
    }
    throw new Error('INVALID_STATE_TRANSITION');
  }

  const roomName = claimed.provider_room_name || `connect-${sessionId}`;
  const maxParticipants =
    (session.connect_policy_versions as { max_participants?: number } | null)?.max_participants ?? 100;

  let room: { sid?: string; name?: string };
  try {
    room = await createLiveKitRoom(env, {
      roomName,
      maxParticipants,
    });
  } catch (err) {
    await connectDb
      .from('connect_sessions')
      .update({ state: 'scheduled', updated_by: user.id })
      .eq('id', sessionId)
      .eq('state', 'starting');
    throw err;
  }

  const now = new Date().toISOString();
  const { data: updated, error } = await connectDb
    .from('connect_sessions')
    .update({
      state: 'live',
      actual_start: claimed.actual_start || now,
      provider_project: PROVIDER_PROJECT,
      provider_room_name: roomName,
      provider_room_sid: room.sid || roomName,
      provider_state: 'active',
      provider_created_at: claimed.provider_created_at || now,
      updated_by: user.id,
    })
    .eq('id', sessionId)
    .eq('state', 'starting')
    .select('*')
    .maybeSingle();

  if (error || !updated) {
    try {
      await closeLiveKitRoom(env, roomName);
    } catch (closeErr) {
      console.warn('[Connect] Failed to clean up LiveKit room after DB update failure:', closeErr);
    }
    await connectDb
      .from('connect_sessions')
      .update({ state: 'scheduled', updated_by: user.id })
      .eq('id', sessionId)
      .eq('state', 'starting');
    throw new Error(error?.message || 'INVALID_STATE_TRANSITION');
  }

  await notifyBroadcast(
    env,
    'connect:notifications',
    'session_started',
    { sessionId, title: updated.title, roomName },
    user.id,
  );

  return updated;
}

async function resolveUserDisplayProfiles(
  env: PagesEnv,
  userIds: string[],
): Promise<Map<string, { name: string; email?: string }>> {
  const map = new Map<string, { name: string; email?: string }>();
  const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
  if (!uniqueIds.length) return map;

  const sb = getServiceClient(env);
  const [{ data: usersData }, { data: schEds }, { data: colEds }, { data: lrns }] = await Promise.all([
    sb.from('users').select('id, firstName, lastName, email').in('id', uniqueIds),
    sb.from('school_educators').select('user_id, first_name, last_name, email').in('user_id', uniqueIds),
    sb.from('college_lecturers').select('user_id, first_name, last_name, email').in('user_id', uniqueIds),
    sb.from('learners').select('user_id, name, email').in('user_id', uniqueIds).eq('is_deleted', false),
  ]);

  const fallbackName = new Map<string, { name?: string; email?: string }>();
  for (const row of [...(schEds || []), ...(colEds || [])] as Array<{
    user_id?: string | null;
    first_name?: string | null;
    last_name?: string | null;
    email?: string | null;
  }>) {
    if (!row.user_id) continue;
    const full = [row.first_name, row.last_name].filter(Boolean).join(' ').trim();
    if (full || row.email) {
      fallbackName.set(row.user_id, { name: full || undefined, email: row.email || undefined });
    }
  }
  for (const row of (lrns || []) as Array<{ user_id?: string | null; name?: string | null; email?: string | null }>) {
    if (!row.user_id) continue;
    if (!fallbackName.has(row.user_id) && (row.name || row.email)) {
      fallbackName.set(row.user_id, { name: row.name || undefined, email: row.email || undefined });
    }
  }

  for (const u of (usersData || []) as Array<{
    id: string;
    firstName?: string | null;
    lastName?: string | null;
    email?: string | null;
  }>) {
    const full = [u.firstName, u.lastName].filter(Boolean).join(' ').trim();
    const fb = fallbackName.get(u.id);
    const resolvedName = full || fb?.name || u.email || fb?.email || u.id;
    map.set(u.id, { name: resolvedName, email: u.email || fb?.email || undefined });
  }

  for (const uid of uniqueIds) {
    if (!map.has(uid)) {
      const fb = fallbackName.get(uid);
      map.set(uid, { name: fb?.name || fb?.email || uid, email: fb?.email });
    }
  }
  return map;
}

export async function joinConnectSession(
  env: PagesEnv,
  user: AuthUserLike,
  sessionId: string,
) {
  const connectDb = getServiceClient(env).schema('connect');
  const actor = getActorFromUser(user, env);
  const orgId = await resolveUserOrgId(env, user);

  const { data: session } = await connectDb
    .from('connect_sessions')
    .select('*, connect_policy_versions(mode)')
    .eq('id', sessionId)
    .maybeSingle();

  if (!session) throw new Error('NOT_FOUND');
  if (session.state !== 'live' || !session.provider_room_name) {
    throw new Error('SESSION_NOT_LIVE');
  }

  let { data: participant } = await connectDb
    .from('connect_session_participants')
    .select('*')
    .eq('session_id', sessionId)
    .eq('user_id', user.id)
    .maybeSingle();

  if (
    participant &&
    (participant.grant_state === 'removed' || participant.grant_state === 'revoked')
  ) {
    throw new Error('FORBIDDEN');
  }

  if (participant && participant.grant_state === 'assigned') {
    const { data: pendingInv } = await connectDb
      .from('connect_invitations')
      .select('status')
      .eq('participant_id', participant.id)
      .in('status', ['pending', 'rejected', 'revoked', 'expired'])
      .limit(1)
      .maybeSingle();
    if (pendingInv) {
      throw new Error('FORBIDDEN');
    }
  }

  // If not yet in participants, verify user belongs to an approved org audience
  if (!participant) {
    if (!orgId && actor !== 'sp2') throw new Error('FORBIDDEN');

    const sessionMode = (session.connect_policy_versions as { mode?: string } | null)?.mode || 'webinar';
    if (sessionMode === 'classroom' && actor !== 'LRN' && actor !== 'sp2' && session.created_by !== user.id) {
      throw new Error('FORBIDDEN');
    }

    const platformOrg = platformOrgId(env);
    const audienceOrgIds = [...new Set([orgId, platformOrg].filter((id): id is string => !!id))];

    const { data: approvedAud } = await connectDb
      .from('connect_session_audiences')
      .select('id, target_org_id, group_type, group_key')
      .eq('session_id', sessionId)
      .in('target_org_id', audienceOrgIds)
      .eq('approval_status', 'approved');

    let allowed = (approvedAud || []).some(
      (row: { group_type: string }) => row.group_type !== 'invite_only',
    );
    if (allowed && actor === 'LRN') {
      const sb = getServiceClient(env);
      const { data: lrn } = await sb
        .from('learners')
        .select('school_class_id, program_section_id, program_id')
        .eq('user_id', user.id)
        .eq('is_deleted', false)
        .maybeSingle();
      let learnerDeptId: string | null = null;
      let learnerProgramSections = new Set<string>();
      if (lrn?.program_section_id) {
        const { data: sec } = await sb
          .from('program_sections')
          .select('department_id')
          .eq('id', lrn.program_section_id)
          .maybeSingle();
        learnerDeptId = sec?.department_id || null;
      } else if (lrn?.program_id) {
        const [{ data: prog }, { data: pSecs }] = await Promise.all([
          sb.from('programs').select('department_id').eq('id', lrn.program_id).maybeSingle(),
          sb.from('program_sections').select('id').eq('program_id', lrn.program_id),
        ]);
        learnerDeptId = prog?.department_id || null;
        learnerProgramSections = new Set((pSecs || []).map((s: { id: string }) => s.id));
      }
      allowed = (approvedAud || []).some(
        (row: { target_org_id: string; group_type: string; group_key: string }) =>
          row.target_org_id === platformOrg ||
          row.group_type === 'org' ||
          (row.group_type === 'school_class' && lrn?.school_class_id && row.group_key === lrn.school_class_id) ||
          (row.group_type === 'program_section' &&
            ((lrn?.program_section_id && row.group_key === lrn.program_section_id) ||
              (!lrn?.program_section_id && learnerProgramSections.has(row.group_key)))) ||
          (row.group_type === 'department' && learnerDeptId && row.group_key === learnerDeptId),
      );
    }

    if (!allowed && actor !== 'sp2') {
      throw new Error('FORBIDDEN');
    }

    const mode = (session.connect_policy_versions as { mode?: string } | null)?.mode || 'webinar';
    // Handover rule: School/college/university admins are not automatically classroom hosts,
    // and in cross-org/platform webinars only the sponsoring org's admins auto-receive co_host.
    const isWebinarHostAdmin =
      actor === 'sp2' ||
      (isAdminPolicyActor(actor) && mode === 'webinar' && Boolean(orgId && orgId === session.sponsor_ref));
    const defaultRole = isWebinarHostAdmin ? 'co_host' : mode === 'classroom' ? 'learner' : 'attendee';
    const now = new Date().toISOString();

    const { data: insertedPart, error: partErr } = await connectDb
      .from('connect_session_participants')
      .insert({
        session_id: sessionId,
        user_id: user.id,
        member_org_id: orgId || session.sponsor_ref,
        role: defaultRole,
        grant_state: 'admitted',
        admitted_by: user.id,
        admitted_at: now,
      })
      .select('*')
      .single();

    if (partErr || !insertedPart) {
      throw new Error(partErr?.message || 'PARTICIPANT_ADMISSION_FAILED');
    }
    participant = insertedPart;
  } else {
    const mode = (session.connect_policy_versions as { mode?: string } | null)?.mode || 'webinar';
    const isWebinarHostAdmin =
      actor === 'sp2' ||
      (isAdminPolicyActor(actor) && mode === 'webinar' && Boolean(orgId && orgId === session.sponsor_ref));
    const needsAdminUpgrade = isWebinarHostAdmin && (participant.role === 'learner' || participant.role === 'attendee');
    if (participant.grant_state === 'assigned' || needsAdminUpgrade) {
      const { data: admittedPart } = await connectDb
        .from('connect_session_participants')
        .update({
          ...(participant.grant_state === 'assigned'
            ? { grant_state: 'admitted', admitted_by: user.id, admitted_at: new Date().toISOString() }
            : {}),
          ...(needsAdminUpgrade ? { role: 'co_host' } : {}),
        })
        .eq('id', participant.id)
        .select('*')
        .single();
      if (admittedPart) participant = admittedPart;
    }
  }

  const isHost =
    participant.role === 'host' ||
    participant.role === 'teacher' ||
    participant.role === 'co_host' ||
    participant.role === 'presenter';

  // Check any active media stage grants for non-host participants and enforce expiry
  let activeSources: ConnectTrackSource[] = [];
  let ttlSeconds = 7200;
  if (!isHost) {
    const nowIso = new Date().toISOString();
    await connectDb
      .from('connect_session_permissions')
      .update({ revoked_at: nowIso, revocation_reason: 'expired' })
      .eq('session_id', sessionId)
      .eq('participant_id', participant.id)
      .eq('permission_kind', 'media')
      .is('revoked_at', null)
      .lte('expires_at', nowIso);

    const { data: perms } = await connectDb
      .from('connect_session_permissions')
      .select('track_source, expires_at')
      .eq('session_id', sessionId)
      .eq('participant_id', participant.id)
      .eq('permission_kind', 'media')
      .is('revoked_at', null)
      .gt('expires_at', nowIso);

    const validPerms = (perms || []) as Array<{ track_source: ConnectTrackSource | null; expires_at: string | null }>;
    activeSources = validPerms
      .map((p) => p.track_source)
      .filter((s): s is ConnectTrackSource => Boolean(s));

    if (activeSources.length > 0) {
      const earliestExpiryMs = Math.min(
        ...validPerms
          .map((p) => (p.expires_at ? new Date(p.expires_at).getTime() : Infinity))
          .filter((ms) => Number.isFinite(ms)),
      );
      if (Number.isFinite(earliestExpiryMs)) {
        const remainingSeconds = Math.floor((earliestExpiryMs - Date.now()) / 1000);
        ttlSeconds = Math.max(60, Math.min(7200, remainingSeconds));
      }
    }
  }

  const profileMap = await resolveUserDisplayProfiles(env, [user.id]);
  const profile = profileMap.get(user.id);
  const displayName = profile?.name || user.email || user.id;

  const providerIdentity = `${sessionId}:${user.id}`;
  const tokenData = await mintLiveKitToken(env, {
    roomName: session.provider_room_name,
    identity: providerIdentity,
    name: displayName,
    isHost,
    canPublish: isHost || activeSources.length > 0,
    canPublishSources: isHost ? undefined : activeSources,
    ttlSeconds,
  });

  // Upsert / record media grant without storing raw JWT
  const nowIso = new Date().toISOString();
  const { data: grant, error: grantErr } = await connectDb
    .from('connect_media_grants')
    .upsert(
      {
        participant_id: participant.id,
        provider_identity: providerIdentity,
        participant_version: participant.version,
        state: 'issued',
        issued_at: nowIso,
        expires_at: tokenData.expiresAt,
        revoked_at: null,
      },
      { onConflict: 'provider_identity' },
    )
    .select('id')
    .single();

  if (grantErr) throw new Error(grantErr.message);

  const roomTokenSecret = getConnectRoomTokenSecret(env);
  const roomToken =
    actor === 'sp2' && roomTokenSecret
      ? await signConnectRoomToken(roomTokenSecret, {
          userId: user.id,
          email: user.email || undefined,
          roles: Array.isArray(user.roles) && user.roles.length ? user.roles : ['super_admin'],
          sessionId,
        })
      : undefined;

  return {
    sessionId,
    grantId: grant?.id,
    roomName: session.provider_room_name,
    role: participant.role,
    canPublish: isHost || activeSources.length > 0,
    allowedSources: isHost ? ['camera', 'microphone', 'screen_share'] : activeSources,
    ...tokenData,
    ...(roomToken ? { roomToken } : {}),
  };
}

export async function endConnectSession(
  env: PagesEnv,
  user: AuthUserLike,
  sessionId: string,
) {
  const connectDb = getServiceClient(env).schema('connect');
  const actor = getActorFromUser(user, env);

  const { data: session } = await connectDb
    .from('connect_sessions')
    .select('*')
    .eq('id', sessionId)
    .maybeSingle();

  if (!session) throw new Error('NOT_FOUND');
  if (session.created_by !== user.id && actor !== 'sp2') {
    throw new Error('FORBIDDEN');
  }
  if (session.state === 'ended' || session.state === 'cancelled') {
    return session;
  }
  if (session.state !== 'live' && session.state !== 'starting') {
    throw new Error('INVALID_STATE_TRANSITION');
  }

  const now = new Date().toISOString();

  // Close open attendance intervals and revoke active media grants before marking ended
  const { data: parts, error: partsErr } = await connectDb
    .from('connect_session_participants')
    .select('id')
    .eq('session_id', sessionId);
  if (partsErr) throw new Error(partsErr.message);

  const partIds = (parts || []).map((p: { id: string }) => p.id);
  const CHUNK_SIZE = 100;
  for (let i = 0; i < partIds.length; i += CHUNK_SIZE) {
    const partChunk = partIds.slice(i, i + CHUNK_SIZE);
    const { data: grants, error: grantsErr } = await connectDb
      .from('connect_media_grants')
      .select('id, participant_id')
      .in('participant_id', partChunk);
    if (grantsErr) throw new Error(grantsErr.message);

    const grantToPart = new Map<string, string>();
    for (const g of (grants || []) as Array<{ id: string; participant_id: string }>) {
      grantToPart.set(g.id, g.participant_id);
    }
    const grantIds = Array.from(grantToPart.keys());
    const intervalsByPart = new Map<string, Array<{ joined_at: string; left_at: string | null }>>();

    for (let j = 0; j < grantIds.length; j += CHUNK_SIZE) {
      const grantChunk = grantIds.slice(j, j + CHUNK_SIZE);
      const { error: closeIntervalsErr } = await connectDb
        .from('connect_attendance_intervals')
        .update({ left_at: now })
        .in('media_grant_id', grantChunk)
        .is('left_at', null);
      if (closeIntervalsErr) throw new Error(closeIntervalsErr.message);

      const { data: chunkIntervals, error: intErr } = await connectDb
        .from('connect_attendance_intervals')
        .select('media_grant_id, joined_at, left_at')
        .in('media_grant_id', grantChunk)
        .order('joined_at', { ascending: true });
      if (intErr) throw new Error(intErr.message);

      for (const row of (chunkIntervals || []) as Array<{
        media_grant_id: string;
        joined_at: string;
        left_at: string | null;
      }>) {
        const pid = grantToPart.get(row.media_grant_id);
        if (!pid) continue;
        const list = intervalsByPart.get(pid) || [];
        list.push({ joined_at: row.joined_at, left_at: row.left_at });
        intervalsByPart.set(pid, list);
      }
    }

    const summaryRows: Array<Record<string, unknown>> = [];
    for (const [pid, intervals] of intervalsByPart.entries()) {
      if (!intervals.length) continue;
      intervals.sort((a, b) => a.joined_at.localeCompare(b.joined_at));
      const firstJoin = intervals[0].joined_at;
      const completedLeaves = intervals
        .map((iv) => iv.left_at)
        .filter((l): l is string => Boolean(l))
        .sort();
      const lastLeave = completedLeaves.length ? completedLeaves[completedLeaves.length - 1] : null;
      const connectedSeconds = mergeConnectedSeconds(intervals);
      const allClosed = intervals.every((iv) => Boolean(iv.left_at));
      summaryRows.push({
        participant_id: pid,
        first_join: firstJoin,
        last_leave: lastLeave,
        connected_seconds: connectedSeconds,
        reconciliation_state: allClosed ? 'reconciled' : 'processing',
        computed_at: now,
      });
    }

    if (summaryRows.length > 0) {
      const { error: summaryErr } = await connectDb
        .from('connect_attendance_summary')
        .upsert(summaryRows, { onConflict: 'participant_id' });
      if (summaryErr) throw new Error(summaryErr.message);
    }

    const { error: revokeGrantsErr } = await connectDb
      .from('connect_media_grants')
      .update({ state: 'revoked', revoked_at: now })
      .in('participant_id', partChunk)
      .eq('state', 'issued');
    if (revokeGrantsErr) throw new Error(revokeGrantsErr.message);
  }

  const { data: updated, error } = await connectDb
    .from('connect_sessions')
    .update({
      state: 'ended',
      actual_end: now,
      provider_state: 'closed',
      provider_closed_at: now,
      updated_by: user.id,
    })
    .eq('id', sessionId)
    .in('state', ['live', 'starting'])
    .select('*')
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!updated) {
    const { data: latest } = await connectDb
      .from('connect_sessions')
      .select('*')
      .eq('id', sessionId)
      .maybeSingle();
    if (latest?.state === 'ended' || latest?.state === 'cancelled') {
      return latest;
    }
    throw new Error('INVALID_STATE_TRANSITION');
  }

  if (session.provider_room_name) {
    try {
      await closeLiveKitRoom(env, session.provider_room_name);
    } catch (err) {
      console.warn('[Connect] closeLiveKitRoom warning:', err);
    }
  }

  await notifyBroadcast(
    env,
    `connect:session:${sessionId}`,
    'session_ended',
    { sessionId, title: updated.title },
    user.id,
  );

  return updated;
}

export async function leaveConnectSession(
  env: PagesEnv,
  user: AuthUserLike,
  sessionId: string,
) {
  const connectDb = getServiceClient(env).schema('connect');
  const { data: participant } = await connectDb
    .from('connect_session_participants')
    .select('id')
    .eq('session_id', sessionId)
    .eq('user_id', user.id)
    .maybeSingle();

  if (!participant?.id) return { ok: true };

  const { data: grants } = await connectDb
    .from('connect_media_grants')
    .select('id')
    .eq('participant_id', participant.id);

  const grantIds = (grants || []).map((g: { id: string }) => g.id);
  if (grantIds.length) {
    await connectDb
      .from('connect_attendance_intervals')
      .update({ left_at: new Date().toISOString() })
      .in('media_grant_id', grantIds)
      .is('left_at', null);
  }

  await recomputeAttendanceSummary(env, participant.id as string);
  return { ok: true };
}

export async function updateStageGrant(
  env: PagesEnv,
  user: AuthUserLike,
  sessionId: string,
  input: {
    targetUserId: string;
    trackSource: ConnectTrackSource;
    action: 'grant' | 'revoke';
    durationSeconds?: number;
    reason?: string;
  },
) {
  const connectDb = getServiceClient(env).schema('connect');
  const { data: session } = await connectDb
    .from('connect_sessions')
    .select('id, state, provider_room_name, created_by')
    .eq('id', sessionId)
    .maybeSingle();

  if (!session) throw new Error('NOT_FOUND');
  if (session.state !== 'live' || !session.provider_room_name) {
    throw new Error('SESSION_NOT_LIVE');
  }

  const { data: grantor } = await connectDb
    .from('connect_session_participants')
    .select('id, role, grant_state')
    .eq('session_id', sessionId)
    .eq('user_id', user.id)
    .maybeSingle();

  if (
    !grantor ||
    grantor.grant_state !== 'admitted' ||
    !['host', 'teacher', 'co_host', 'moderator'].includes(grantor.role)
  ) {
    throw new Error('FORBIDDEN');
  }

  const { data: targetPart } = await connectDb
    .from('connect_session_participants')
    .select('id, user_id, role, grant_state')
    .eq('session_id', sessionId)
    .eq('user_id', input.targetUserId)
    .maybeSingle();

  if (!targetPart) throw new Error('NOT_FOUND');
  if (targetPart.id === grantor.id) throw new Error('FORBIDDEN');
  if (targetPart.grant_state !== 'admitted') throw new Error('FORBIDDEN');
  if (['host', 'teacher', 'co_host', 'presenter', 'moderator'].includes(targetPart.role)) {
    throw new Error('FORBIDDEN');
  }

  if (!['camera', 'microphone', 'screen_share'].includes(input.trackSource)) {
    throw new Error('INVALID_TRACK_SOURCE');
  }
  const durationSeconds = input.durationSeconds ?? 3600;
  if (
    typeof durationSeconds !== 'number' ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds < 10 ||
    durationSeconds > 86400
  ) {
    throw new Error('INVALID_DURATION');
  }

  const now = new Date();
  const nowIso = now.toISOString();

  // Revoke any expired media grants first so prevSources reflects only currently valid grants
  await connectDb
    .from('connect_session_permissions')
    .update({ revoked_at: nowIso, revocation_reason: 'expired' })
    .eq('session_id', sessionId)
    .eq('participant_id', targetPart.id)
    .eq('permission_kind', 'media')
    .is('revoked_at', null)
    .lte('expires_at', nowIso);

  const { data: prevPerms, error: prevPermsErr } = await connectDb
    .from('connect_session_permissions')
    .select('track_source')
    .eq('session_id', sessionId)
    .eq('participant_id', targetPart.id)
    .eq('permission_kind', 'media')
    .is('revoked_at', null)
    .gt('expires_at', nowIso);
  if (prevPermsErr) throw new Error(prevPermsErr.message);

  const prevSources = Array.from(
    new Set(
      (prevPerms || [])
        .map((p: { track_source: ConnectTrackSource | null }) => p.track_source)
        .filter((s: ConnectTrackSource | null): s is ConnectTrackSource => Boolean(s)),
    ),
  );
  const activeSources =
    input.action === 'grant'
      ? Array.from(new Set([...prevSources, input.trackSource]))
      : prevSources.filter((s) => s !== input.trackSource);

  // Update LiveKit Cloud first so DB is not mutated if LiveKit rejects or fails
  const providerIdentity = `${sessionId}:${input.targetUserId}`;
  await updateLiveKitParticipantPermissions(env, {
    roomName: session.provider_room_name,
    identity: providerIdentity,
    canPublish: activeSources.length > 0,
    canPublishSources: activeSources,
  });

  try {
    if (input.action === 'grant') {
      const expiresAt = new Date(now.getTime() + durationSeconds * 1000).toISOString();
      // Revoke any stale grant for the same track before inserting new one
      const { error: revokeErr } = await connectDb
        .from('connect_session_permissions')
        .update({ revoked_at: nowIso, revoked_by: user.id, revocation_reason: 'replaced' })
        .eq('session_id', sessionId)
        .eq('participant_id', targetPart.id)
        .eq('permission_kind', 'media')
        .eq('track_source', input.trackSource)
        .is('revoked_at', null);
      if (revokeErr) throw new Error(revokeErr.message);

      const { error } = await connectDb.from('connect_session_permissions').insert({
        session_id: sessionId,
        participant_id: targetPart.id,
        granted_by_participant_id: grantor.id,
        permission_kind: 'media',
        track_source: input.trackSource,
        granted_at: nowIso,
        expires_at: expiresAt,
      });
      if (error) throw new Error(error.message);
    } else {
      const { error } = await connectDb
        .from('connect_session_permissions')
        .update({
          revoked_at: nowIso,
          revoked_by: user.id,
          revocation_reason: input.reason || 'revoked_by_host',
        })
        .eq('session_id', sessionId)
        .eq('participant_id', targetPart.id)
        .eq('permission_kind', 'media')
        .eq('track_source', input.trackSource)
        .is('revoked_at', null);
      if (error) throw new Error(error.message);
    }
  } catch (dbErr) {
    try {
      await updateLiveKitParticipantPermissions(env, {
        roomName: session.provider_room_name,
        identity: providerIdentity,
        canPublish: prevSources.length > 0,
        canPublishSources: prevSources,
      });
    } catch (rollbackErr) {
      console.warn('[Connect] Failed to roll back LiveKit permissions after DB error:', rollbackErr);
    }
    throw dbErr;
  }

  await notifyBroadcast(
    env,
    `connect:session:${sessionId}`,
    'stage_grant_updated',
    {
      sessionId,
      targetUserId: input.targetUserId,
      allowedSources: activeSources,
    },
    user.id,
  );

  return { sessionId, targetUserId: input.targetUserId, allowedSources: activeSources };
}

function mergeConnectedSeconds(intervals: Array<{ joined_at: string; left_at: string | null }>): number {
  const ranges = intervals
    .map((i) => ({
      start: new Date(i.joined_at).getTime(),
      end: i.left_at ? new Date(i.left_at).getTime() : Date.now(),
    }))
    .filter((r) => Number.isFinite(r.start) && Number.isFinite(r.end) && r.end >= r.start)
    .sort((a, b) => a.start - b.start);

  if (ranges.length === 0) return 0;
  let totalMs = 0;
  let curStart = ranges[0].start;
  let curEnd = ranges[0].end;

  for (let i = 1; i < ranges.length; i++) {
    if (ranges[i].start <= curEnd) {
      curEnd = Math.max(curEnd, ranges[i].end);
    } else {
      totalMs += curEnd - curStart;
      curStart = ranges[i].start;
      curEnd = ranges[i].end;
    }
  }
  totalMs += curEnd - curStart;
  return Math.floor(totalMs / 1000);
}

async function recomputeAttendanceSummary(env: PagesEnv, participantId: string) {
  const connectDb = getServiceClient(env).schema('connect');
  const { data: grants } = await connectDb
    .from('connect_media_grants')
    .select('id')
    .eq('participant_id', participantId);

  const grantIds = (grants || []).map((g: { id: string }) => g.id);
  if (!grantIds.length) return;

  const { data: intervals } = await connectDb
    .from('connect_attendance_intervals')
    .select('joined_at, left_at')
    .in('media_grant_id', grantIds)
    .order('joined_at', { ascending: true });

  if (!intervals?.length) return;

  const firstJoin = intervals[0].joined_at;
  const completedLeaves = intervals
    .map((i: { left_at: string | null }) => i.left_at)
    .filter((l: string | null): l is string => Boolean(l))
    .sort();
  const lastLeave = completedLeaves.length ? completedLeaves[completedLeaves.length - 1] : null;
  const connectedSeconds = mergeConnectedSeconds(intervals);
  const allClosed = intervals.every((i: { left_at: string | null }) => Boolean(i.left_at));

  await connectDb.from('connect_attendance_summary').upsert(
    {
      participant_id: participantId,
      first_join: firstJoin,
      last_leave: lastLeave,
      connected_seconds: connectedSeconds,
      reconciliation_state: allClosed ? 'reconciled' : 'processing',
      computed_at: new Date().toISOString(),
    },
    { onConflict: 'participant_id' },
  );
}

async function reconcileExpiredStageGrantsForParticipant(
  env: PagesEnv,
  participantId: string,
  providerIdentity: string,
) {
  const connectDb = getServiceClient(env).schema('connect');
  const nowIso = new Date().toISOString();

  const { data: expiredRows } = await connectDb
    .from('connect_session_permissions')
    .update({ revoked_at: nowIso, revocation_reason: 'expired' })
    .eq('participant_id', participantId)
    .eq('permission_kind', 'media')
    .is('revoked_at', null)
    .lte('expires_at', nowIso)
    .select('session_id');

  if (!expiredRows?.length) return;

  const sessionId = expiredRows[0].session_id as string;
  const [{ data: part }, { data: sess }, { data: activePerms }] = await Promise.all([
    connectDb.from('connect_session_participants').select('role').eq('id', participantId).maybeSingle(),
    connectDb.from('connect_sessions').select('state, provider_room_name').eq('id', sessionId).maybeSingle(),
    connectDb
      .from('connect_session_permissions')
      .select('track_source')
      .eq('session_id', sessionId)
      .eq('participant_id', participantId)
      .eq('permission_kind', 'media')
      .is('revoked_at', null)
      .gt('expires_at', nowIso),
  ]);

  if (!sess || sess.state !== 'live' || !sess.provider_room_name) return;
  if (part && ['host', 'teacher', 'co_host', 'presenter'].includes(part.role)) return;

  const activeSources = (activePerms || [])
    .map((p: { track_source: ConnectTrackSource | null }) => p.track_source)
    .filter((s: ConnectTrackSource | null): s is ConnectTrackSource => Boolean(s));

  await updateLiveKitParticipantPermissions(env, {
    roomName: sess.provider_room_name,
    identity: providerIdentity,
    canPublish: activeSources.length > 0,
    canPublishSources: activeSources,
  });
}

export async function processLiveKitWebhook(
  env: PagesEnv,
  rawBody: string,
  authHeader: string | null,
) {
  const event = await verifyLiveKitWebhook(env, rawBody, authHeader);
  const connectDb = getServiceClient(env).schema('connect');

  const eventId = event.id || `${event.event}:${event.createdAt?.toString() || Date.now()}`;
  const occurredAt = event.createdAt
    ? new Date(Number(event.createdAt) * 1000).toISOString()
    : new Date().toISOString();

  // Deduplicate webhook in connect_webhook_events (allow retry if failed or lease expired)
  let eventRowId: string | null = null;
  const leaseExpiresAt = new Date(Date.now() + 60_000).toISOString();
  const { data: insertedEvent, error: insertErr } = await connectDb
    .from('connect_webhook_events')
    .insert({
      provider_project: PROVIDER_PROJECT,
      provider_event_id: eventId,
      event_type: event.event,
      room_sid: event.room?.sid || null,
      payload: event as unknown as Record<string, unknown>,
      state: 'processing',
      attempts: 1,
      occurred_at: occurredAt,
      lease_expires_at: leaseExpiresAt,
    })
    .select('id')
    .single();

  if (insertErr) {
    if (insertErr.code !== '23505') {
      throw new Error(insertErr.message);
    }
    const { data: existingEvent, error: existingErr } = await connectDb
      .from('connect_webhook_events')
      .select('id, state, attempts, lease_expires_at, received_at')
      .eq('provider_project', PROVIDER_PROJECT)
      .eq('provider_event_id', eventId)
      .maybeSingle();

    if (existingErr) {
      throw new Error(existingErr.message);
    }
    if (!existingEvent) {
      throw new Error('WEBHOOK_EVENT_NOT_FOUND');
    }
    const leaseExpired = existingEvent.lease_expires_at
      ? new Date(existingEvent.lease_expires_at).getTime() <= Date.now()
      : Boolean(
          existingEvent.received_at &&
            Date.now() - new Date(existingEvent.received_at).getTime() > 60_000,
        );
    const isStaleProcessing = existingEvent.state === 'processing' && leaseExpired;

    if (existingEvent.state !== 'failed' && !isStaleProcessing) {
      return { deduplicated: true, eventId };
    }

    const { error: retryErr } = await connectDb
      .from('connect_webhook_events')
      .update({
        state: 'processing',
        attempts: Number(existingEvent.attempts ?? 0) + 1,
        lease_expires_at: new Date(Date.now() + 60_000).toISOString(),
      })
      .eq('id', existingEvent.id);
    if (retryErr) {
      throw new Error(retryErr.message);
    }
    eventRowId = existingEvent.id as string;
  } else {
    eventRowId = insertedEvent.id as string;
  }

  try {
    const identity = event.participant?.identity;
    const participantSid = event.participant?.sid || identity || 'unknown';

    if (
      identity &&
      (event.event === 'participant_joined' ||
        event.event === 'participant_left' ||
        event.event === 'track_published')
    ) {
      const { data: grant } = await connectDb
        .from('connect_media_grants')
        .select('id, participant_id')
        .eq('provider_identity', identity)
        .maybeSingle();

      if (grant) {
        if (event.event === 'participant_joined' || event.event === 'track_published') {
          await reconcileExpiredStageGrantsForParticipant(env, grant.participant_id as string, identity);
        }
        if (event.event === 'participant_joined') {
          const { data: existingOpen } = await connectDb
            .from('connect_attendance_intervals')
            .select('id')
            .eq('media_grant_id', grant.id)
            .is('left_at', null)
            .limit(1)
            .maybeSingle();

          if (!existingOpen) {
            const { error: upsertErr } = await connectDb.from('connect_attendance_intervals').upsert(
              {
                media_grant_id: grant.id,
                provider_participant_sid: participantSid,
                join_event_key: eventId,
                joined_at: occurredAt,
                quality: 'verified',
              },
              { onConflict: 'media_grant_id,join_event_key' },
            );
            if (upsertErr) throw new Error(upsertErr.message);
          }
          await recomputeAttendanceSummary(env, grant.participant_id as string);
        } else if (event.event === 'participant_left') {
          const { error: closeErr } = await connectDb
            .from('connect_attendance_intervals')
            .update({ left_at: occurredAt })
            .eq('media_grant_id', grant.id)
            .is('left_at', null);
          if (closeErr) throw new Error(closeErr.message);
          await recomputeAttendanceSummary(env, grant.participant_id as string);
        }
      }
    }

    await connectDb
      .from('connect_webhook_events')
      .update({
        state: 'processed',
        processed_at: new Date().toISOString(),
        lease_expires_at: null,
      })
      .eq('id', eventRowId);

    return { deduplicated: false, eventId, eventType: event.event };
  } catch (err) {
    await connectDb
      .from('connect_webhook_events')
      .update({
        state: 'failed',
        lease_expires_at: null,
        last_error: err instanceof Error ? err.message : String(err),
      })
      .eq('id', eventRowId);
    throw err;
  }
}

export async function getSessionAttendance(
  env: PagesEnv,
  user: AuthUserLike,
  sessionId: string,
) {
  const actor = getActorFromUser(user, env);
  const orgId = await resolveUserOrgId(env, user);
  const connectDb = getServiceClient(env).schema('connect');

  const { data: session } = await connectDb
    .from('connect_sessions')
    .select('id, created_by')
    .eq('id', sessionId)
    .maybeSingle();

  if (!session) throw new Error('NOT_FOUND');

  const isHostOrSp2 = session.created_by === user.id || actor === 'sp2';
  const isStaffAdmin = isAdminPolicyActor(actor);

  let rows: Array<Record<string, unknown>> = [];
  if (!isHostOrSp2 && !isStaffAdmin) {
    const { data: ownPart } = await connectDb
      .from('connect_session_participants')
      .select('id, user_id, role, member_org_id, connect_attendance_summary(*)')
      .eq('session_id', sessionId)
      .eq('user_id', user.id);
    rows = (ownPart || []) as Array<Record<string, unknown>>;
  } else {
    let query = connectDb
      .from('connect_session_participants')
      .select('id, user_id, role, grant_state, member_org_id, connect_attendance_summary(*)')
      .eq('session_id', sessionId);

    if (!isHostOrSp2) {
      if (!orgId) throw new Error('FORBIDDEN');
      query = query.eq('member_org_id', orgId);
    }

    const { data, error } = await query;
    if (error) throw new Error(error.message);
    rows = (data || []) as Array<Record<string, unknown>>;
  }

  const userIds = Array.from(new Set(rows.map((r) => String(r.user_id || '')).filter(Boolean)));
  const userMap = await resolveUserDisplayProfiles(env, userIds);

  return rows.map((r) => {
    const uid = String(r.user_id || '');
    const info = userMap.get(uid);
    return {
      ...r,
      user_name: info?.name || uid,
      user_email: info?.email || null,
    };
  });
}
