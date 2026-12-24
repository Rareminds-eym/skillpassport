import { withAuth, getContextUser } from '../../../lib/auth';
import { getServiceClient } from '../../../lib/supabase';
import { apiError, apiSuccess } from '../../../lib/response';
import { isLiveKitConfigured, mintLiveKitToken, type ConnectTrackSource } from '../../../lib/connect-livekit';
import {
  endConnectSession,
  getConnectRoomTokenSecret,
  getSessionAttendance,
  joinConnectSession,
  leaveConnectSession,
  processLiveKitWebhook,
  startConnectSession,
  updateStageGrant,
  verifyConnectRoomToken,
} from '../../../lib/connect-live-room';
import {
  cancelConnectSession,
  createConnectSession,
  decideAudienceApproval,
  decideSessionInvitation,
  getAcademicOptions,
  getActorFromUser,
  getConnectSessionDetail,
  getModePolicies,
  listConnectSessions,
  listEligibleUsers,
  listMyInvitations,
  listPendingApprovals,
  listSessionInvitations,
  sendSessionInvitations,
  updateModePolicyFlag,
  type CreateSessionInput,
} from '../../../lib/connect-sessions';
import type { PagesEnv, PagesFunction } from '../../../lib/types';

function getSubPath(request: Request): string {
  const url = new URL(request.url);
  return url.pathname.replace(/^\/api\/connect\/v1\/?/, '').replace(/\/+$/, '');
}

function mapConnectError(err: unknown, request: Request): Response {
  const msg = err instanceof Error ? err.message : 'UNKNOWN';
  if (msg === 'FORBIDDEN_LEARNER_CREATE' || msg === 'FORBIDDEN') {
    return apiError(403, 'FORBIDDEN', 'You do not have permission for this action.', request);
  }
  if (msg === 'CLASSROOM_ACCESS_DISABLED') {
    return apiError(
      403,
      'CLASSROOM_ACCESS_DISABLED',
      'Online session creation (Classroom & Webinar) is disabled for your role. Contact your admin.',
      request,
    );
  }
  if (msg === 'NOT_FOUND') {
    return apiError(404, 'NOT_FOUND', 'Requested Connect resource was not found.', request);
  }
  if (msg === 'INVALID_TITLE' || msg === 'INVALID_SCHEDULE_WINDOW' || msg === 'MISSING_ORGANIZATION') {
    return apiError(400, msg, 'Invalid session details or missing organization.', request);
  }
  if (msg.startsWith('OVERLAPPING_SESSION:')) {
    const conflictTitle = msg.slice('OVERLAPPING_SESSION:'.length) || 'another session';
    return apiError(
      409,
      'OVERLAPPING_SESSION',
      `Time overlaps with your existing session "${conflictTitle}". Please choose a different time.`,
      request,
    );
  }
  if (msg === 'ACTIVE_SESSION_EXISTS') {
    return apiError(
      409,
      'ACTIVE_SESSION_EXISTS',
      'You already have a live session running. End it before starting another one.',
      request,
    );
  }
  if (msg === 'SESSION_NOT_LIVE') {
    return apiError(409, 'SESSION_NOT_LIVE', 'This session has already ended or is not live yet.', request);
  }
  if (msg === 'INVALID_STATE_TRANSITION' || msg === 'ALREADY_DECIDED' || msg === 'INVITATION_EXPIRED') {
    return apiError(409, msg, 'This action conflicts with the current session or invitation state.', request);
  }
  console.error('[Connect Gateway Error]', err);
  return apiError(500, 'CONNECT_ERROR', 'An unexpected Connect error occurred.', request);
}

type ConnectHandler = Parameters<typeof withAuth>[0];

function timingSafeEqualStrings(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const len = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < len; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

const ROOM_TOKEN_ALLOWED_SESSION_SUBPATHS = /^sessions\/([^/]+)\/(leave|stage-grants|attendance)$/;

const ALLOWED_SP2_HEADER_ROLES = new Set(['super_admin', 'platform_admin', 'rm_admin', 'sp2']);

function withConnectAuth(handler: ConnectHandler): ConnectHandler {
  const authed = withAuth(handler);
  return async (context: any) => {
    const env = context.env as PagesEnv;
    const sp2Secret = context.request.headers.get('x-connect-sp2-secret');
    const sp2UserId = context.request.headers.get('x-connect-sp2-user-id');

    if (
      sp2Secret &&
      sp2UserId &&
      env.LTE_INTERNAL_SECRET &&
      timingSafeEqualStrings(sp2Secret, env.LTE_INTERNAL_SECRET)
    ) {
      let roles: string[] = [];
      try {
        const parsed = JSON.parse(context.request.headers.get('x-connect-sp2-user-roles') || '[]');
        if (Array.isArray(parsed)) {
          roles = parsed.filter(
            (r): r is string =>
              typeof r === 'string' && ALLOWED_SP2_HEADER_ROLES.has(r.trim().toLowerCase()),
          );
        }
      } catch {
        roles = [];
      }
      if (!roles.length) {
        return apiError(403, 'FORBIDDEN', 'Missing or disallowed caller roles.', context.request);
      }
      const sb = getServiceClient(env);
      const [{ data: sp2User }, { data: shadowRoles }] = await Promise.all([
        sb.from('users').select('id, isActive, organizationId').eq('id', sp2UserId).maybeSingle(),
        sb.from('user_roles_shadow').select('role_name').eq('user_id', sp2UserId),
      ]);
      if (!sp2User || sp2User.isActive === false) {
        return apiError(403, 'FORBIDDEN', 'Caller account is missing or inactive.', context.request);
      }
      const dbSp2Roles = (shadowRoles || [])
        .map((r: { role_name?: string | null }) => String(r.role_name || '').trim().toLowerCase())
        .filter((r: string) => ALLOWED_SP2_HEADER_ROLES.has(r));
      const isPlatformOrg = sp2User.organizationId === '00000000-0000-0000-0000-000000000001';
      if (dbSp2Roles.length === 0 && !isPlatformOrg) {
        return apiError(403, 'FORBIDDEN', 'Caller is not an authorized platform admin.', context.request);
      }
      context.data = context.data ?? {};
      context.data.user = {
        id: sp2UserId,
        sub: sp2UserId,
        email: context.request.headers.get('x-connect-sp2-user-email') || undefined,
        roles: dbSp2Roles.length > 0 ? dbSp2Roles : roles,
        org_id: context.request.headers.get('x-connect-sp2-org-id') || undefined,
      };
      return handler(context);
    }

    const roomToken = context.request.headers.get('x-connect-room-token');
    const roomTokenSecret = getConnectRoomTokenSecret(env);
    if (roomToken && roomTokenSecret) {
      const subPath = getSubPath(context.request);
      const sessionMatch = subPath.match(ROOM_TOKEN_ALLOWED_SESSION_SUBPATHS);
      const expectedSessionId = sessionMatch?.[1];
      if (expectedSessionId) {
        const payload = await verifyConnectRoomToken(
          roomTokenSecret,
          roomToken,
          expectedSessionId,
        );
        if (payload) {
          context.data = context.data ?? {};
          context.data.user = {
            id: payload.userId,
            sub: payload.userId,
            email: payload.email || undefined,
            roles: payload.roles,
          };
          return handler(context);
        }
      }
    }

    return authed(context);
  };
}

const handlePocToken = withConnectAuth(async (context) => {
  const env = context.env as PagesEnv;
  const user = getContextUser(context);
  if (getActorFromUser(user) !== 'sp2') {
    return apiError(403, 'FORBIDDEN', 'POC token endpoint is restricted to platform admins.', context.request);
  }
  if (!isLiveKitConfigured(env)) {
    return apiError(503, 'LIVEKIT_UNAVAILABLE', 'LiveKit Cloud credentials are not configured.', context.request);
  }
  let body: { roomName?: string; isHost?: boolean } = {};
  try {
    body = (await context.request.json()) as { roomName?: string; isHost?: boolean };
  } catch {
    body = {};
  }
  const requestedRoom = typeof body.roomName === 'string' && body.roomName.trim() ? body.roomName.trim() : 'connect-poc-room';
  if (!requestedRoom.startsWith('connect-poc-')) {
    return apiError(403, 'FORBIDDEN', 'POC tokens may only be minted for connect-poc-* rooms.', context.request);
  }
  const tokenResult = await mintLiveKitToken(env, {
    roomName: requestedRoom,
    identity: user.id,
    name: user.email || user.id,
    isHost: Boolean(body.isHost),
    canPublish: Boolean(body.isHost),
  });
  return apiSuccess({ roomName: requestedRoom, ...tokenResult }, context.request);
});

const handleListOrganizations = withConnectAuth(async (context) => {
  try {
    const user = getContextUser(context);
    const actor = getActorFromUser(user);
    if (actor === 'LRN') {
      return apiError(403, 'FORBIDDEN', 'Learners cannot list organizations.', context.request);
    }

    let query = getServiceClient(context.env as PagesEnv)
      .from('organizations')
      .select('id, name, organization_type')
      .order('name', { ascending: true })
      .limit(200);

    if (actor !== 'sp2' && actor !== 'UNI' && actor !== 'REC') {
      let ownOrgId = user.organizationId ?? user.organization_id ?? null;
      if (!ownOrgId) {
        const { data: userRow } = await getServiceClient(context.env as PagesEnv)
          .from('users')
          .select('organizationId')
          .eq('id', user.id)
          .maybeSingle();
        ownOrgId = (userRow?.organizationId as string | null) ?? null;
      }
      if (!ownOrgId) {
        return apiSuccess({ organizations: [] }, context.request);
      }
      query = query.eq('id', ownOrgId);
    }

    const { data, error } = await query;
    if (error) throw new Error(error.message);
    const organizations = (data || []).filter(
      (o: { id: string; name?: string | null; organization_type?: string | null }) =>
        o.name && o.organization_type !== 'platform' && o.id !== '00000000-0000-0000-0000-000000000001',
    );
    return apiSuccess({ organizations }, context.request);
  } catch (err) {
    return mapConnectError(err, context.request);
  }
});

const handleAcademicOptions = withConnectAuth(async (context) => {
  try {
    const orgId = new URL(context.request.url).searchParams.get('orgId');
    const data = await getAcademicOptions(context.env as PagesEnv, getContextUser(context), orgId);
    return apiSuccess(data, context.request);
  } catch (err) {
    return mapConnectError(err, context.request);
  }
});

const handleEligibleUsers = withConnectAuth(async (context) => {
  try {
    const sp = new URL(context.request.url).searchParams;
    const users = await listEligibleUsers(context.env as PagesEnv, getContextUser(context), {
      orgId: sp.get('orgId'),
      participantType: (sp.get('participantType') as 'learners' | 'educators' | 'both') || 'learners',
      groupType: sp.get('groupType'),
      groupKey: sp.get('groupKey'),
      q: sp.get('q'),
    });
    return apiSuccess({ users }, context.request);
  } catch (err) {
    return mapConnectError(err, context.request);
  }
});

const handleMyInvitations = withConnectAuth(async (context) => {
  try {
    const invitations = await listMyInvitations(context.env as PagesEnv, getContextUser(context));
    return apiSuccess({ invitations }, context.request);
  } catch (err) {
    return mapConnectError(err, context.request);
  }
});

const handleSendInvitations = withConnectAuth(async (context) => {
  try {
    const sessionId = getSubPath(context.request).split('/')[1];
    const body = (await context.request.json()) as { userIds: string[]; expiresAt: string };
    const invitations = await sendSessionInvitations(context.env as PagesEnv, getContextUser(context), sessionId, body);
    return apiSuccess({ invitations }, context.request, 201);
  } catch (err) {
    return mapConnectError(err, context.request);
  }
});

const handleSessionInvitations = withConnectAuth(async (context) => {
  try {
    const sessionId = getSubPath(context.request).split('/')[1];
    const invitations = await listSessionInvitations(context.env as PagesEnv, getContextUser(context), sessionId);
    return apiSuccess({ invitations }, context.request);
  } catch (err) {
    return mapConnectError(err, context.request);
  }
});

const handleDecideInvitation = withConnectAuth(async (context) => {
  try {
    const parts = getSubPath(context.request).split('/');
    const sessionId = parts[1];
    const inviteId = parts[3];
    const body = (await context.request.json()) as {
      action: 'accept' | 'decline' | 'revoke';
      expectedVersion?: number;
    };
    const invitation = await decideSessionInvitation(
      context.env as PagesEnv,
      getContextUser(context),
      sessionId,
      inviteId,
      body,
    );
    return apiSuccess({ invitation }, context.request);
  } catch (err) {
    return mapConnectError(err, context.request);
  }
});

const handleListSessions = withConnectAuth(async (context) => {
  try {
    const user = getContextUser(context);
    const data = await listConnectSessions(context.env as PagesEnv, user);
    return apiSuccess({ sessions: data, currentUserId: user.id }, context.request);
  } catch (err) {
    return mapConnectError(err, context.request);
  }
});

const handleCreateSession = withConnectAuth(async (context) => {
  try {
    const body = (await context.request.json()) as CreateSessionInput;
    const data = await createConnectSession(context.env as PagesEnv, getContextUser(context), body);
    return apiSuccess(data, context.request, 201);
  } catch (err) {
    return mapConnectError(err, context.request);
  }
});

const handleGetSession = withConnectAuth(async (context) => {
  try {
    const sessionId = getSubPath(context.request).split('/')[1];
    const data = await getConnectSessionDetail(context.env as PagesEnv, getContextUser(context), sessionId);
    if (!data) return apiError(404, 'NOT_FOUND', 'Session not found.', context.request);
    return apiSuccess({ session: data }, context.request);
  } catch (err) {
    return mapConnectError(err, context.request);
  }
});

const handleCancelSession = withConnectAuth(async (context) => {
  try {
    const sessionId = getSubPath(context.request).split('/')[1];
    let body: { reason?: string } = {};
    try {
      body = (await context.request.json()) as { reason?: string };
    } catch {
      body = {};
    }
    const data = await cancelConnectSession(context.env as PagesEnv, getContextUser(context), sessionId, body.reason);
    return apiSuccess({ session: data }, context.request);
  } catch (err) {
    return mapConnectError(err, context.request);
  }
});

const handleListApprovals = withConnectAuth(async (context) => {
  try {
    const data = await listPendingApprovals(context.env as PagesEnv, getContextUser(context));
    return apiSuccess({ approvals: data }, context.request);
  } catch (err) {
    return mapConnectError(err, context.request);
  }
});

const handleApprovalDecision = withConnectAuth(async (context) => {
  try {
    const audienceId = getSubPath(context.request).split('/')[1];
    const body = (await context.request.json()) as { decision: 'approved' | 'rejected'; reason?: string };
    if (body.decision !== 'approved' && body.decision !== 'rejected') {
      return apiError(400, 'INVALID_DECISION', 'Decision must be approved or rejected.', context.request);
    }
    const data = await decideAudienceApproval(
      context.env as PagesEnv,
      getContextUser(context),
      audienceId,
      body.decision,
      body.reason,
    );
    return apiSuccess({ approval: data }, context.request);
  } catch (err) {
    return mapConnectError(err, context.request);
  }
});

const handleGetModePolicies = withConnectAuth(async (context) => {
  try {
    const orgId = new URL(context.request.url).searchParams.get('orgId');
    const data = await getModePolicies(context.env as PagesEnv, getContextUser(context), orgId);
    return apiSuccess({ policies: data }, context.request);
  } catch (err) {
    return mapConnectError(err, context.request);
  }
});

const handlePatchModePolicy = withConnectAuth(async (context) => {
  try {
    const body = (await context.request.json()) as {
      orgId?: string;
      mode: 'classroom' | 'webinar';
      enabled: boolean;
    };
    const data = await updateModePolicyFlag(context.env as PagesEnv, getContextUser(context), body);
    return apiSuccess({ policy: data }, context.request);
  } catch (err) {
    return mapConnectError(err, context.request);
  }
});

const handleStartSession = withConnectAuth(async (context) => {
  try {
    const sessionId = getSubPath(context.request).split('/')[1];
    const data = await startConnectSession(context.env as PagesEnv, getContextUser(context), sessionId);
    return apiSuccess({ session: data }, context.request);
  } catch (err) {
    return mapConnectError(err, context.request);
  }
});

const handleJoinSession = withConnectAuth(async (context) => {
  try {
    const sessionId = getSubPath(context.request).split('/')[1];
    const data = await joinConnectSession(context.env as PagesEnv, getContextUser(context), sessionId);
    return apiSuccess(data, context.request);
  } catch (err) {
    return mapConnectError(err, context.request);
  }
});

const handleEndSession = withConnectAuth(async (context) => {
  try {
    const sessionId = getSubPath(context.request).split('/')[1];
    const data = await endConnectSession(context.env as PagesEnv, getContextUser(context), sessionId);
    return apiSuccess({ session: data }, context.request);
  } catch (err) {
    return mapConnectError(err, context.request);
  }
});

const handleLeaveSession = withConnectAuth(async (context) => {
  try {
    const sessionId = getSubPath(context.request).split('/')[1];
    const data = await leaveConnectSession(context.env as PagesEnv, getContextUser(context), sessionId);
    return apiSuccess(data, context.request);
  } catch (err) {
    return mapConnectError(err, context.request);
  }
});

const handleStageGrant = withConnectAuth(async (context) => {
  try {
    const sessionId = getSubPath(context.request).split('/')[1];
    const body = (await context.request.json()) as {
      targetUserId: string;
      trackSource: ConnectTrackSource;
      action: 'grant' | 'revoke';
      durationSeconds?: number;
      reason?: string;
    };
    const data = await updateStageGrant(context.env as PagesEnv, getContextUser(context), sessionId, body);
    return apiSuccess(data, context.request);
  } catch (err) {
    return mapConnectError(err, context.request);
  }
});

const handleGetAttendance = withConnectAuth(async (context) => {
  try {
    const sessionId = getSubPath(context.request).split('/')[1];
    const data = await getSessionAttendance(context.env as PagesEnv, getContextUser(context), sessionId);
    return apiSuccess({ attendance: data }, context.request);
  } catch (err) {
    return mapConnectError(err, context.request);
  }
});

async function handleLiveKitWebhook(request: Request, env: PagesEnv): Promise<Response> {
  try {
    const rawBody = await request.text();
    const authHeader = request.headers.get('Authorization');
    const result = await processLiveKitWebhook(env, rawBody, authHeader);
    return apiSuccess(result, request);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg === 'MISSING_WEBHOOK_SIGNATURE' || msg === 'INVALID_WEBHOOK_SIGNATURE') {
      return apiError(401, 'UNAUTHORIZED', 'Invalid or missing webhook signature.', request);
    }
    if (msg.startsWith('INVALID_')) {
      return apiError(400, 'BAD_REQUEST', 'Malformed webhook payload.', request);
    }
    console.error('[Connect LiveKit Webhook Error]', err);
    return apiError(500, 'WEBHOOK_ERROR', 'Failed to process LiveKit webhook.', request);
  }
}

export const onRequest: PagesFunction<PagesEnv> = async (context) => {
  const method = context.request.method.toUpperCase();
  const subPath = getSubPath(context.request);

  if (method === 'OPTIONS') return apiSuccess({ ok: true }, context.request);

  if (method === 'GET' && subPath === 'health') {
    return apiSuccess(
      { status: 'ok', service: 'skill-ecosystem-connect', livekitConfigured: isLiveKitConfigured(context.env) },
      context.request,
    );
  }

  if (method === 'POST' && subPath === 'poc/token') return handlePocToken(context);
  if (method === 'GET' && subPath === 'organizations') return handleListOrganizations(context);
  if (method === 'GET' && subPath === 'academic-options') return handleAcademicOptions(context);
  if (method === 'GET' && subPath === 'eligible-users') return handleEligibleUsers(context);
  if (method === 'GET' && subPath === 'invitations') return handleMyInvitations(context);
  if (method === 'GET' && subPath === 'sessions') return handleListSessions(context);
  if (method === 'POST' && subPath === 'sessions') return handleCreateSession(context);
  if (method === 'GET' && /^sessions\/[^/]+$/.test(subPath)) return handleGetSession(context);
  if (method === 'POST' && /^sessions\/[^/]+\/cancel$/.test(subPath)) return handleCancelSession(context);
  if (method === 'GET' && subPath === 'approvals') return handleListApprovals(context);
  if (method === 'PATCH' && /^approvals\/[^/]+\/decision$/.test(subPath)) return handleApprovalDecision(context);
  if (method === 'GET' && subPath === 'admin/mode-policies') return handleGetModePolicies(context);
  if (method === 'PATCH' && subPath === 'admin/mode-policies') return handlePatchModePolicy(context);

  if (method === 'POST' && /^sessions\/[^/]+\/start$/.test(subPath)) return handleStartSession(context);
  if (method === 'POST' && /^sessions\/[^/]+\/join$/.test(subPath)) return handleJoinSession(context);
  if (method === 'POST' && /^sessions\/[^/]+\/leave$/.test(subPath)) return handleLeaveSession(context);
  if (method === 'POST' && /^sessions\/[^/]+\/end$/.test(subPath)) return handleEndSession(context);
  if (method === 'POST' && /^sessions\/[^/]+\/stage-grants$/.test(subPath)) return handleStageGrant(context);
  if (method === 'GET' && /^sessions\/[^/]+\/attendance$/.test(subPath)) return handleGetAttendance(context);
  if (method === 'POST' && /^sessions\/[^/]+\/invitations$/.test(subPath)) return handleSendInvitations(context);
  if (method === 'GET' && /^sessions\/[^/]+\/invitations$/.test(subPath)) return handleSessionInvitations(context);
  if (method === 'PATCH' && /^sessions\/[^/]+\/invitations\/[^/]+$/.test(subPath)) return handleDecideInvitation(context);
  if (method === 'POST' && subPath === 'webhooks/livekit') {
    return handleLiveKitWebhook(context.request, context.env);
  }

  return apiError(404, 'NOT_FOUND', `Connect route not found: ${method} /api/connect/v1/${subPath}`, context.request);
};
