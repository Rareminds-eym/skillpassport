import { ssoClient } from '@/shared/api/ssoClient';

export type ConnectTrackSource = 'camera' | 'microphone' | 'screen_share';
export type ConnectPolicyActor = 'sp2' | 'SCH' | 'COL' | 'UNI' | 'REC' | 'EDU' | 'LRN';

export interface ConnectOrganizationItem {
  id: string;
  name: string;
  organization_type: string | null;
}

export interface ConnectEligibleUser {
  user_id: string;
  name: string;
  email: string | null;
  role: string;
}

export interface ConnectInvitationItem {
  id: string;
  participant_id: string;
  session_id: string;
  status: 'pending' | 'accepted' | 'rejected' | 'revoked' | 'expired';
  expires_at: string;
  version: number;
  session?: {
    id: string;
    title: string;
    scheduled_start: string;
    scheduled_end: string;
    state: string;
    connect_policy_versions?: { mode?: 'classroom' | 'webinar' } | null;
  } | null;
  connect_sessions?: {
    id: string;
    title: string;
    scheduled_start: string;
    scheduled_end: string;
    state: string;
    connect_policy_versions?: { mode?: 'classroom' | 'webinar' } | null;
  } | null;
}

export interface ConnectAcademicOptions {
  actor: ConnectPolicyActor;
  ownOrgId: string | null;
  ownOrgName: string | null;
  ownOrgType: string | null;
  schoolClasses: Array<{ id: string; name: string; grade: string; section: string; academic_year: string }>;
  departments: Array<{ id: string; name: string; code: string }>;
  programs: Array<{ id: string; department_id: string; name: string; code: string; degree_level?: string }>;
  programSections: Array<{
    id: string;
    department_id: string;
    program_id: string;
    semester: string | number;
    section: string;
    academic_year: string;
  }>;
  affiliatedColleges: Array<{ id: string; college_id: string; name: string; code: string }>;
}

export interface ConnectSessionItem {
  id: string;
  title: string;
  description?: string | null;
  scheduled_start: string;
  scheduled_end: string;
  time_zone: string;
  state: 'draft' | 'scheduled' | 'starting' | 'live' | 'ending' | 'ended' | 'cancelled' | 'start_failed';
  provider_room_name?: string | null;
  created_by: string;
  connect_policy_versions?: { mode: 'classroom' | 'webinar'; owner_org_id: string } | null;
  connect_session_audiences?: Array<{
    id: string;
    target_org_id: string;
    group_type: string;
    group_key: string;
    approval_status: 'pending' | 'approved' | 'rejected' | 'revoked' | 'expired';
  }>;
}

export interface ConnectJoinResponse {
  sessionId: string;
  grantId?: string;
  roomName: string;
  role: string;
  canPublish: boolean;
  allowedSources: ConnectTrackSource[];
  serverUrl: string;
  participantToken: string;
  expiresAt: string;
  roomToken?: string;
}

export interface ConnectAttendanceItem {
  id: string;
  user_id: string;
  user_name?: string;
  user_email?: string | null;
  role: string;
  grant_state: string;
  member_org_id: string;
  connect_attendance_summary?: {
    first_join: string | null;
    last_leave: string | null;
    connected_seconds: number;
    reconciliation_state: string;
  } | null;
}

let activeRoomToken: string | null = null;

export function setConnectRoomToken(token: string | null) {
  activeRoomToken = token;
}

async function requestConnect<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await ssoClient.fetch(`/api/connect/v1${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(activeRoomToken ? { 'x-connect-room-token': activeRoomToken } : {}),
      ...(init?.headers || {}),
    },
  });
  const json = (await res.json()) as { success?: boolean; data?: T; error?: { message?: string } };
  if (!res.ok || json.success === false) {
    throw new Error(json.error?.message || `Connect API failed (${res.status})`);
  }
  return json.data as T;
}

export const connectApi = {
  listOrganizations: () => requestConnect<{ organizations: ConnectOrganizationItem[] }>('/organizations'),

  listEligibleUsers: (params?: {
    orgId?: string;
    participantType?: 'learners' | 'educators' | 'both';
    groupType?: string;
    groupKey?: string;
    q?: string;
  }) => {
    const sp = new URLSearchParams();
    if (params?.orgId) sp.set('orgId', params.orgId);
    if (params?.participantType) sp.set('participantType', params.participantType);
    if (params?.groupType) sp.set('groupType', params.groupType);
    if (params?.groupKey) sp.set('groupKey', params.groupKey);
    if (params?.q) sp.set('q', params.q);
    const qs = sp.toString();
    return requestConnect<{ users: ConnectEligibleUser[] }>(`/eligible-users${qs ? `?${qs}` : ''}`);
  },

  listMyInvitations: () => requestConnect<{ invitations: ConnectInvitationItem[] }>('/invitations'),

  listSessionInvitations: (sessionId: string) =>
    requestConnect<{ invitations: Array<ConnectInvitationItem & { user_id?: string | null }> }>(
      `/sessions/${sessionId}/invitations`,
    ),

  sendInvitations: (sessionId: string, payload: { userIds: string[]; expiresAt: string }) =>
    requestConnect<{ invitations: ConnectInvitationItem[] }>(`/sessions/${sessionId}/invitations`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  decideInvitation: (
    sessionId: string,
    inviteId: string,
    payload: { action: 'accept' | 'decline' | 'revoke'; expectedVersion?: number },
  ) =>
    requestConnect<{ invitation: ConnectInvitationItem }>(`/sessions/${sessionId}/invitations/${inviteId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  getAcademicOptions: (orgId?: string) =>
    requestConnect<ConnectAcademicOptions>(
      `/academic-options${orgId ? `?orgId=${encodeURIComponent(orgId)}` : ''}`,
    ),

  listSessions: () => requestConnect<{ sessions: ConnectSessionItem[]; currentUserId?: string }>('/sessions'),

  createSession: (payload: {
    mode: 'classroom' | 'webinar';
    title: string;
    description?: string;
    scheduledStart: string;
    scheduledEnd: string;
    timeZone?: string;
    participantUserIds?: string[];
    audiences?: Array<{
      targetOrgId: string;
      targetType?: ConnectPolicyActor;
      groupType: string;
      groupKey: string;
    }>;
  }) =>
    requestConnect<{ session: ConnectSessionItem }>('/sessions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  startSession: (sessionId: string) =>
    requestConnect<{ session: ConnectSessionItem }>(`/sessions/${sessionId}/start`, { method: 'POST' }),

  joinSession: (sessionId: string) =>
    requestConnect<ConnectJoinResponse>(`/sessions/${sessionId}/join`, { method: 'POST' }),

  endSession: (sessionId: string) =>
    requestConnect<{ session: ConnectSessionItem }>(`/sessions/${sessionId}/end`, { method: 'POST' }),

  leaveSession: (sessionId: string) =>
    requestConnect<{ ok: boolean }>(`/sessions/${sessionId}/leave`, { method: 'POST' }),

  cancelSession: (sessionId: string, reason?: string) =>
    requestConnect<{ session: ConnectSessionItem }>(`/sessions/${sessionId}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  updateStageGrant: (
    sessionId: string,
    payload: {
      targetUserId: string;
      trackSource: ConnectTrackSource;
      action: 'grant' | 'revoke';
      durationSeconds?: number;
      reason?: string;
    },
  ) =>
    requestConnect<{ sessionId: string; targetUserId: string; allowedSources: ConnectTrackSource[] }>(
      `/sessions/${sessionId}/stage-grants`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  getAttendance: (sessionId: string) =>
    requestConnect<{ attendance: ConnectAttendanceItem[] }>(`/sessions/${sessionId}/attendance`),

  listApprovals: () =>
    requestConnect<{
      approvals: Array<{
        id: string;
        session_id: string;
        target_org_id: string;
        group_type: string;
        group_key: string;
        approval_status: string;
        connect_sessions?: { id: string; title: string; scheduled_start: string; state: string } | null;
      }>;
    }>('/approvals'),

  decideApproval: (audienceId: string, decision: 'approved' | 'rejected', reason?: string) =>
    requestConnect(`/approvals/${audienceId}/decision`, {
      method: 'PATCH',
      body: JSON.stringify({ decision, reason }),
    }),

  getModePolicies: (orgId?: string) =>
    requestConnect<{ policies: Array<{ id: string; org_id: string; mode: string; enabled: boolean }> }>(
      `/admin/mode-policies${orgId ? `?orgId=${encodeURIComponent(orgId)}` : ''}`,
    ),

  updateModePolicy: (payload: { orgId?: string; mode: 'classroom' | 'webinar'; enabled: boolean }) =>
    requestConnect('/admin/mode-policies', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
};
