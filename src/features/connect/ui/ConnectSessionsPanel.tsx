import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Video, Play, Users, CheckCircle2, XCircle, Plus, RefreshCw, ShieldCheck, UserPlus, Calendar, Clock, Sparkles } from 'lucide-react';
import {
  connectApi,
  type ConnectAcademicOptions,
  type ConnectAttendanceItem,
  type ConnectEligibleUser,
  type ConnectInvitationItem,
  type ConnectJoinResponse,
  type ConnectOrganizationItem,
  type ConnectPolicyActor,
  type ConnectSessionItem,
} from '../api/connectClient';

function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function calcDurationLabel(start: string, end: string): string {
  const diffMs = new Date(end).getTime() - new Date(start).getTime();
  if (!Number.isFinite(diffMs) || diffMs <= 0) return 'Invalid window';
  const mins = Math.round(diffMs / 60000);
  if (mins < 60) return `${mins} min`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`;
}

const AUDIENCE_TYPES: Array<{ actor: ConnectPolicyActor; label: string; dbType: string }> = [
  { actor: 'SCH', label: 'School', dbType: 'school' },
  { actor: 'COL', label: 'College', dbType: 'college' },
  { actor: 'UNI', label: 'University', dbType: 'university' },
  { actor: 'REC', label: 'Recruiter', dbType: 'company' },
];
import { ConnectRoomModal } from './ConnectRoomModal';
import { ConnectAttendanceModal } from './ConnectAttendanceModal';
import { RealtimeService } from '@/shared/api/realtimeService';

interface ConnectSessionsPanelProps {
  title?: string;
  subtitle?: string;
  readOnly?: boolean;
  canManageModeFlag?: boolean;
  canApproveCrossOrg?: boolean;
  defaultMode?: 'classroom' | 'webinar';
  hideParticipantSelection?: boolean;
}

export const ConnectSessionsPanel: React.FC<ConnectSessionsPanelProps> = ({
  title = 'Online Sessions',
  subtitle = 'Join live webinars and classroom meets',
  readOnly = false,
  canManageModeFlag = false,
  canApproveCrossOrg = false,
  defaultMode = 'classroom',
  hideParticipantSelection = false,
}) => {
  const isAdminPanel = canManageModeFlag || canApproveCrossOrg;
  const isEducatorPanel = !readOnly && !isAdminPanel && defaultMode === 'classroom';
  const [academic, setAcademic] = useState<ConnectAcademicOptions | null>(null);
  const isOwnOrgLocked =
    academic?.ownOrgType === 'school' || academic?.ownOrgType === 'college';
  const [sessions, setSessions] = useState<ConnectSessionItem[]>([]);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busySessionId, setBusySessionId] = useState<string | null>(null);
  const [activeJoin, setActiveJoin] = useState<{ title: string; joinData: ConnectJoinResponse } | null>(null);
  const [attendanceModal, setAttendanceModal] = useState<{
    sessionTitle: string;
    rows: ConnectAttendanceItem[];
  } | null>(null);

  // Create form state
  const [showCreate, setShowCreate] = useState(false);
  const [mode, setMode] = useState<'classroom' | 'webinar'>(defaultMode);
  const [sessionTitle, setSessionTitle] = useState('');
  const [scheduledStart, setScheduledStart] = useState(() => toLocalDateTimeInput(new Date(Date.now() + 5 * 60000)));
  const [scheduledEnd, setScheduledEnd] = useState(() => toLocalDateTimeInput(new Date(Date.now() + 65 * 60000)));
  const [organizations, setOrganizations] = useState<ConnectOrganizationItem[]>([]);
  const [classroomGroupKey, setClassroomGroupKey] = useState('');
  const [pickerType, setPickerType] = useState<ConnectPolicyActor>('SCH');
  const [pickerOrgId, setPickerOrgId] = useState('');
  const [schoolYear, setSchoolYear] = useState('');
  const [schoolClassId, setSchoolClassId] = useState('');
  const [collegeDeptId, setCollegeDeptId] = useState('');
  const [collegeProgId, setCollegeProgId] = useState('');
  const [collegeSectionId, setCollegeSectionId] = useState('');
  const [uniCollegeId, setUniCollegeId] = useState('');
  const [selectedAudiences, setSelectedAudiences] = useState<
    Array<{ targetOrgId: string; targetType: ConnectPolicyActor; groupType: string; groupKey: string; label: string }>
  >([]);
  const [audienceScope, setAudienceScope] = useState<'group' | 'cohort' | 'custom'>('group');
  const [adminCohortKey, setAdminCohortKey] = useState('');
  const [participantTypeFilter, setParticipantTypeFilter] = useState<'learners' | 'educators' | 'both'>('learners');
  const [eligibleUsers, setEligibleUsers] = useState<ConnectEligibleUser[]>([]);
  const [userSearch, setUserSearch] = useState('');
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);

  // Invitations state
  const [invitations, setInvitations] = useState<ConnectInvitationItem[]>([]);
  const [decidingInviteId, setDecidingInviteId] = useState<string | null>(null);
  const [inviteModalSession, setInviteModalSession] = useState<ConnectSessionItem | null>(null);
  const [inviteUsersList, setInviteUsersList] = useState<ConnectEligibleUser[]>([]);
  const [inviteStatusByUser, setInviteStatusByUser] = useState<Record<string, string>>({});
  const [inviteSelectedIds, setInviteSelectedIds] = useState<string[]>([]);
  const [inviteSearch, setInviteSearch] = useState('');
  const [inviteExpiresAt, setInviteExpiresAt] = useState(() =>
    toLocalDateTimeInput(new Date(Date.now() + 24 * 3600 * 1000)),
  );
  const [sendingInvites, setSendingInvites] = useState(false);

  // Admin mode flag + approvals
  const [classroomEnabled, setClassroomEnabled] = useState<boolean>(false);
  const [approvals, setApprovals] = useState<
    Array<{
      id: string;
      session_id: string;
      target_org_id: string;
      group_type: string;
      group_key: string;
      connect_sessions?: { id: string; title: string; scheduled_start: string; state: string } | null;
    }>
  >([]);

  const orgsLoadedRef = useRef(false);
  const academicLoadedRef = useRef(false);
  const policiesLoadedRef = useRef(false);

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
      setError(null);
    }
    try {
      const [res, invRes] = await Promise.all([
        connectApi.listSessions(),
        connectApi.listMyInvitations().catch(() => ({ invitations: [] })),
      ]);
      setSessions(res.sessions || []);
      if (res.currentUserId) setCurrentUserId(res.currentUserId);
      setInvitations(invRes.invitations || []);

      if (!readOnly) {
        if (!orgsLoadedRef.current) {
          const orgRes = await connectApi.listOrganizations().catch(() => null);
          if (orgRes) {
            orgsLoadedRef.current = true;
            setOrganizations(orgRes.organizations || []);
          }
        }
        if (!academicLoadedRef.current) {
          const acadRes = await connectApi.getAcademicOptions().catch(() => null);
          if (acadRes) {
            academicLoadedRef.current = true;
            setAcademic(acadRes);
            const firstSchool = acadRes.schoolClasses?.[0]?.id
              ? `school_class:${acadRes.schoolClasses[0].id}`
              : '';
            const firstCollege = acadRes.programSections?.[0]?.id
              ? `program_section:${acadRes.programSections[0].id}`
              : '';
            setClassroomGroupKey((prev) => prev || firstSchool || firstCollege || 'custom');
          }
        }
        if (!policiesLoadedRef.current) {
          const polRes = await connectApi.getModePolicies().catch(() => null);
          if (polRes) {
            policiesLoadedRef.current = true;
            const cls = (polRes.policies || []).find((p) => p.mode === 'classroom');
            const isClsEnabled = Boolean(cls?.enabled);
            setClassroomEnabled(isClsEnabled);
            if (!isAdminPanel && !isClsEnabled && defaultMode === 'classroom') {
              setMode('webinar');
            }
          }
        }
      }
      if (canApproveCrossOrg) {
        const appRes = await connectApi.listApprovals();
        setApprovals(appRes.approvals || []);
      }
    } catch (err) {
      if (!silent) {
        setError(err instanceof Error ? err.message : 'Failed to load sessions');
      }
    } finally {
      setLoading(false);
    }
  }, [canApproveCrossOrg, defaultMode, isAdminPanel, readOnly]);

  useEffect(() => {
    void loadAll();
    let active = true;
    let sub: { unsubscribe: () => void } | null = null;
    void RealtimeService.createBroadcastChannel('connect:notifications', () => {
      void loadAll(true);
    })
      .then((handle) => {
        if (!active) handle.unsubscribe();
        else sub = handle;
      })
      .catch(() => undefined);

    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        void loadAll(true);
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadAll(true);
      }
    }, 10000);

    return () => {
      active = false;
      sub?.unsubscribe();
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
      window.clearInterval(timer);
    };
  }, [loadAll]);

  const filteredOrgs = organizations.filter((o) => {
    const typeInfo = AUDIENCE_TYPES.find((t) => t.actor === pickerType);
    return !typeInfo || o.organization_type === typeInfo.dbType;
  });

  const activePickerOrgId = pickerOrgId || filteredOrgs[0]?.id || '';
  const isOwnSelectedOrg = Boolean(academic?.ownOrgId && activePickerOrgId === academic.ownOrgId);
  const schoolYears = Array.from(new Set((academic?.schoolClasses || []).map((c) => c.academic_year).filter(Boolean)));
  const visibleSchoolClasses = (academic?.schoolClasses || []).filter((c) => !schoolYear || c.academic_year === schoolYear);
  const visiblePrograms = (academic?.programs || []).filter((p) => !collegeDeptId || p.department_id === collegeDeptId);
  const visibleSections = (academic?.programSections || []).filter(
    (s) => (!collegeDeptId || s.department_id === collegeDeptId) && (!collegeProgId || s.program_id === collegeProgId),
  );

  const handleAddAudience = () => {
    const orgIdToAdd = activePickerOrgId;
    if (!orgIdToAdd) return;
    const org = organizations.find((o) => o.id === orgIdToAdd);
    const typeLabel = AUDIENCE_TYPES.find((t) => t.actor === pickerType)?.label || pickerType;

    let groupType = 'org';
    let groupKey = orgIdToAdd;
    let detailLabel = 'Entire Institution';

    if (pickerType === 'UNI' && uniCollegeId) {
      const col = academic?.affiliatedColleges.find((c) => c.college_id === uniCollegeId || c.id === uniCollegeId);
      groupType = 'affiliated_college';
      groupKey = col?.college_id || uniCollegeId;
      detailLabel = col?.name || 'Affiliated College';
    } else if (isOwnSelectedOrg && pickerType === 'SCH' && schoolClassId) {
      const sc = academic?.schoolClasses.find((c) => c.id === schoolClassId);
      groupType = 'school_class';
      groupKey = schoolClassId;
      detailLabel = sc ? `${sc.grade} ${sc.section} (${sc.name})` : 'Class';
    } else if (isOwnSelectedOrg && pickerType === 'COL' && collegeSectionId) {
      const sec = academic?.programSections.find((s) => s.id === collegeSectionId);
      groupType = 'program_section';
      groupKey = collegeSectionId;
      detailLabel = sec ? `Sem ${sec.semester} - ${sec.section}` : 'Section';
    }

    if (selectedAudiences.some((a) => a.targetOrgId === orgIdToAdd && a.groupKey === groupKey)) return;
    setSelectedAudiences((prev) => [
      ...prev,
      {
        targetOrgId: orgIdToAdd,
        targetType: pickerType,
        groupType,
        groupKey,
        label: `${typeLabel}: ${org?.name || orgIdToAdd} • ${detailLabel}`,
      },
    ]);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionTitle.trim()) return;
    setCreating(true);
    setError(null);
    try {
      let audiencesPayload: Array<{
        targetOrgId: string;
        targetType?: ConnectPolicyActor;
        groupType: string;
        groupKey: string;
      }> | undefined;

      if (isAdminPanel && isOwnOrgLocked && audienceScope === 'cohort') {
        if (!adminCohortKey || !academic?.ownOrgId) {
          setError('Please select a class or section.');
          setCreating(false);
          return;
        }
        const [gType, gKey] = adminCohortKey.split(':');
        audiencesPayload = [
          {
            targetOrgId: academic.ownOrgId,
            targetType: 'LRN',
            groupType: gType,
            groupKey: gKey,
          },
        ];
      } else if (mode === 'classroom') {
        if (!isAdminPanel && classroomGroupKey && classroomGroupKey !== 'custom' && academic?.ownOrgId) {
          const [gType, gKey] = classroomGroupKey.split(':');
          audiencesPayload = [
            {
              targetOrgId: academic.ownOrgId,
              targetType: 'LRN',
              groupType: gType,
              groupKey: gKey,
            },
          ];
        }
      } else if (!isOwnOrgLocked && selectedAudiences.length > 0) {
        audiencesPayload = selectedAudiences.map((a) => ({
          targetOrgId: a.targetOrgId,
          targetType: a.targetType,
          groupType: a.groupType,
          groupKey: a.groupKey,
        }));
      }

      const startMs = new Date(scheduledStart).getTime();
      const endMs = new Date(scheduledEnd).getTime();
      if (!Number.isFinite(startMs) || startMs < Date.now() - 60000) {
        setError('Start time cannot be in the past.');
        setCreating(false);
        return;
      }
      if (!Number.isFinite(endMs) || endMs <= startMs) {
        setError('End time must be after Start time.');
        setCreating(false);
        return;
      }
      const overlap = sessions.find((s) => {
        if (currentUserId && s.created_by !== currentUserId) return false;
        if (s.state !== 'scheduled' && s.state !== 'starting' && s.state !== 'live') return false;
        const sStart = new Date(s.scheduled_start).getTime();
        const sEnd = new Date(s.scheduled_end).getTime();
        return sStart < endMs && sEnd > startMs;
      });
      if (overlap) {
        setError(`Time overlaps with existing session "${overlap.title}". Please choose a different time.`);
        setCreating(false);
        return;
      }

      const useCustomParticipants = isAdminPanel || mode !== 'classroom' || classroomGroupKey === 'custom';
      await connectApi.createSession({
        mode,
        title: sessionTitle.trim(),
        scheduledStart: new Date(startMs).toISOString(),
        scheduledEnd: new Date(endMs).toISOString(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata',
        audiences: audiencesPayload,
        participantUserIds:
          useCustomParticipants && audienceScope === 'custom' && selectedUserIds.length > 0
            ? selectedUserIds
            : undefined,
      });
      setSessionTitle('');
      const defaultKey = academic?.schoolClasses?.[0]?.id
        ? `school_class:${academic.schoolClasses[0].id}`
        : academic?.programSections?.[0]?.id
          ? `program_section:${academic.programSections[0].id}`
          : 'custom';
      setClassroomGroupKey(defaultKey);
      setSelectedAudiences([]);
      setAudienceScope('group');
      setSelectedUserIds([]);
      setUserSearch('');
      setShowCreate(false);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create session');
    } finally {
      setCreating(false);
    }
  };

  useEffect(() => {
    if (!showCreate || audienceScope !== 'custom') return;
    let active = true;
    const fetchUsers = async () => {
      setLoadingUsers(true);
      try {
        let groupType: string | undefined;
        let groupKey: string | undefined;
        if (
          mode === 'classroom' &&
          !isAdminPanel &&
          classroomGroupKey &&
          classroomGroupKey !== 'custom' &&
          classroomGroupKey.includes(':')
        ) {
          const [gType, gKey] = classroomGroupKey.split(':');
          if (gType && gKey) {
            groupType = gType;
            groupKey = gKey;
          }
        }
        const res = await connectApi.listEligibleUsers({
          orgId: pickerOrgId || undefined,
          participantType: participantTypeFilter,
          groupType,
          groupKey,
          q: userSearch.trim() || undefined,
        });
        if (active) setEligibleUsers(res.users || []);
      } catch {
        if (active) setEligibleUsers([]);
      } finally {
        if (active) setLoadingUsers(false);
      }
    };
    void fetchUsers();
    return () => {
      active = false;
    };
  }, [showCreate, audienceScope, mode, classroomGroupKey, pickerOrgId, participantTypeFilter, userSearch]);

  const handleDecideInvitation = async (inv: ConnectInvitationItem, action: 'accept' | 'decline') => {
    setDecidingInviteId(inv.id);
    setError(null);
    try {
      await connectApi.decideInvitation(inv.session_id, inv.id, {
        action,
        expectedVersion: inv.version,
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update invitation');
    } finally {
      setDecidingInviteId(null);
    }
  };

  const openInviteModal = async (session: ConnectSessionItem) => {
    setInviteModalSession(session);
    setInviteSelectedIds([]);
    setInviteStatusByUser({});
    setInviteSearch('');
    try {
      const [usersRes, invRes] = await Promise.all([
        connectApi.listEligibleUsers({ participantType: 'both' }),
        connectApi.listSessionInvitations(session.id).catch(() => ({ invitations: [] })),
      ]);
      setInviteUsersList(usersRes.users || []);
      const statusMap: Record<string, string> = {};
      for (const inv of invRes.invitations || []) {
        if (inv.user_id && !statusMap[inv.user_id]) {
          statusMap[inv.user_id] = inv.status;
        }
      }
      setInviteStatusByUser(statusMap);
    } catch {
      setInviteUsersList([]);
    }
  };

  const handleSendInvitations = async () => {
    if (!inviteModalSession || inviteSelectedIds.length === 0) return;
    setSendingInvites(true);
    setError(null);
    try {
      await connectApi.sendInvitations(inviteModalSession.id, {
        userIds: inviteSelectedIds,
        expiresAt: new Date(inviteExpiresAt).toISOString(),
      });
      setInviteModalSession(null);
      setInviteSelectedIds([]);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send invitations');
    } finally {
      setSendingInvites(false);
    }
  };

  const handleStart = async (session: ConnectSessionItem) => {
    if (busySessionId) return;
    setBusySessionId(session.id);
    setError(null);
    try {
      await connectApi.startSession(session.id);
      const joinData = await connectApi.joinSession(session.id);
      setActiveJoin({ title: session.title, joinData });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start session');
      void loadAll(true);
    } finally {
      setBusySessionId(null);
    }
  };

  const handleJoin = async (session: ConnectSessionItem) => {
    if (busySessionId) return;
    setBusySessionId(session.id);
    setError(null);
    try {
      const joinData = await connectApi.joinSession(session.id);
      setActiveJoin({ title: session.title, joinData });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to join session');
      void loadAll(true);
    } finally {
      setBusySessionId(null);
    }
  };

  const handleViewAttendance = async (session: ConnectSessionItem) => {
    try {
      const res = await connectApi.getAttendance(session.id);
      setAttendanceModal({ sessionTitle: session.title, rows: res.attendance || [] });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load attendance');
    }
  };

  const handleToggleClassroomAccess = async () => {
    try {
      await connectApi.updateModePolicy({ mode: 'classroom', enabled: !classroomEnabled });
      setClassroomEnabled((v) => !v);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update educator access');
    }
  };

  const handleApproval = async (audienceId: string, decision: 'approved' | 'rejected') => {
    try {
      await connectApi.decideApproval(audienceId, decision);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update approval');
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">{title}</h2>
          <p className="text-sm text-gray-500">{subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canManageModeFlag && (
            <button
              type="button"
              onClick={handleToggleClassroomAccess}
              className={`flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium ${classroomEnabled
                ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                : 'border-gray-200 bg-gray-50 text-gray-700'
                }`}
            >
              <ShieldCheck className="h-4 w-4" />
              Educator Classroom Access: {classroomEnabled ? 'ON' : 'OFF'}
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadAll()}
            className="flex items-center gap-1.5 rounded-lg border border-gray-200 px-3 py-2 text-xs font-medium text-gray-700 hover:bg-gray-50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
          {!readOnly && (!isEducatorPanel || classroomEnabled) && (
            <button
              type="button"
              onClick={() => setShowCreate((v) => !v)}
              className="flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
            >
              <Plus className="h-4 w-4" />
              Create Session
            </button>
          )}
        </div>
      </div>

      {isEducatorPanel && !classroomEnabled && !loading && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
          Online Session creation (Classroom &amp; Webinar) is currently disabled for your role by your organization admin. You can still view and join sessions you are invited to.
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          {error}
        </div>
      )}

      {/* Create Session Form */}
      {!readOnly && showCreate && (
        <form onSubmit={handleCreate} className="space-y-4 rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
          <h3 className="text-sm font-semibold text-gray-900">Schedule New Session</h3>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-gray-700">Type</label>
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as 'classroom' | 'webinar')}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              >
                <option value="classroom" disabled={isEducatorPanel && !classroomEnabled}>
                  {isAdminPanel ? 'Online Meetings' : 'Classroom Meet'}
                  {isEducatorPanel && !classroomEnabled ? ' (Disabled by Admin)' : ''}
                </option>
                <option value="webinar">Webinar</option>
              </select>
              {isEducatorPanel && !classroomEnabled && (
                <p className="mt-1 text-[11px] text-amber-700">
                  Classroom Mode is turned OFF by your admin. Only Webinars are allowed right now.
                </p>
              )}
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-gray-700">Title</label>
              <input
                type="text"
                required
                value={sessionTitle}
                onChange={(e) => setSessionTitle(e.target.value)}
                placeholder="e.g. Python Live Classroom / Placement Webinar"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-gray-700">Start Time</label>
              <input
                type="datetime-local"
                required
                min={toLocalDateTimeInput(new Date())}
                value={scheduledStart}
                onChange={(e) => {
                  const val = e.target.value;
                  if (!val) return;
                  const nowMs = Date.now();
                  const chosenMs = new Date(val).getTime();
                  const clampedStart =
                    Number.isFinite(chosenMs) && chosenMs < nowMs
                      ? toLocalDateTimeInput(new Date(nowMs + 60000))
                      : val;
                  setScheduledStart(clampedStart);
                  const startMs = new Date(clampedStart).getTime();
                  if (!scheduledEnd || new Date(scheduledEnd).getTime() <= startMs) {
                    setScheduledEnd(toLocalDateTimeInput(new Date(startMs + 60 * 60000)));
                  }
                }}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-gray-700">End Time</label>
              <input
                type="datetime-local"
                required
                min={scheduledStart || toLocalDateTimeInput(new Date())}
                value={scheduledEnd}
                onChange={(e) => {
                  const val = e.target.value;
                  if (!val) return;
                  const startMs = new Date(scheduledStart).getTime();
                  const endMs = new Date(val).getTime();
                  if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs <= startMs) {
                    setScheduledEnd(toLocalDateTimeInput(new Date(startMs + 15 * 60000)));
                    setError('End time must be after Start time — adjusted to +15 min.');
                    return;
                  }
                  setError(null);
                  setScheduledEnd(val);
                }}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-gray-700">Duration (Auto)</label>
              <input
                type="text"
                readOnly
                value={calcDurationLabel(scheduledStart, scheduledEnd)}
                className="w-full rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-600"
              />
              {(() => {
                const sMs = new Date(scheduledStart).getTime();
                const eMs = new Date(scheduledEnd).getTime();
                const clash =
                  Number.isFinite(sMs) && Number.isFinite(eMs)
                    ? sessions.find((s) => {
                      if (currentUserId && s.created_by !== currentUserId) return false;
                      if (s.state !== 'scheduled' && s.state !== 'starting' && s.state !== 'live') return false;
                      return new Date(s.scheduled_start).getTime() < eMs && new Date(s.scheduled_end).getTime() > sMs;
                    })
                    : null;
                return clash ? (
                  <p className="mt-1 text-[11px] font-medium text-rose-600">
                    Overlaps with &ldquo;{clash.title}&rdquo;. Choose another time.
                  </p>
                ) : null;
              })()}
            </div>

            {mode === 'classroom' || isOwnOrgLocked ? (
              <div className={`sm:col-span-2 grid grid-cols-1 gap-4 ${mode === 'classroom' && !isAdminPanel ? 'sm:grid-cols-2' : ''}`}>
                <div>
                  <label className="mb-1 block text-xs font-medium text-gray-700">Institution (Locked)</label>
                  <input
                    type="text"
                    readOnly
                    value={academic?.ownOrgName || 'Your Organization'}
                    className="w-full rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-600"
                  />
                </div>
                {mode === 'classroom' && !isAdminPanel && (
                  <div className="space-y-2">
                    <label className="mb-1 block text-xs font-medium text-gray-700">
                      {academic?.ownOrgType === 'college' ? 'Department & Section' : 'Assigned Cohort / Class'}
                    </label>
                    {academic?.ownOrgType === 'college' && (academic?.departments.length || 0) > 0 && (
                      <select
                        value={collegeDeptId}
                        onChange={(e) => {
                          const dId = e.target.value;
                          setCollegeDeptId(dId);
                          const firstSec = (academic?.programSections || []).find((s) => !dId || s.department_id === dId);
                          setClassroomGroupKey(
                            firstSec ? `program_section:${firstSec.id}` : dId ? `department:${dId}` : 'custom',
                          );
                        }}
                        className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                      >
                        <option value="">All Departments</option>
                        {academic?.departments.map((d) => (
                          <option key={d.id} value={d.id}>{d.name}</option>
                        ))}
                      </select>
                    )}
                    <select
                      value={classroomGroupKey}
                      onChange={(e) => setClassroomGroupKey(e.target.value)}
                      className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                    >
                      {(academic?.schoolClasses || []).map((c) => (
                        <option key={c.id} value={`school_class:${c.id}`}>
                          {c.academic_year ? `${c.academic_year} • ` : ''}{c.grade} {c.section} ({c.name})
                        </option>
                      ))}
                      {academic?.ownOrgType === 'college' && collegeDeptId && (
                        <option value={`department:${collegeDeptId}`}>All Sections in Department</option>
                      )}
                      {(academic?.programSections || [])
                        .filter((s) => !collegeDeptId || s.department_id === collegeDeptId)
                        .map((s) => (
                          <option key={s.id} value={`program_section:${s.id}`}>
                            Sem {s.semester} • Section {s.section} ({s.academic_year})
                          </option>
                        ))}
                      <option value="custom">Custom</option>
                    </select>
                  </div>
                )}
              </div>
            ) : (
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-medium text-gray-700">
                  Target Organizations &amp; Academic Groups (Optional — leave empty for your own org)
                </label>
                <div className="flex flex-wrap gap-2">
                  <select
                    value={pickerType}
                    onChange={(e) => {
                      setPickerType(e.target.value as ConnectPolicyActor);
                      setPickerOrgId('');
                      setSchoolYear('');
                      setSchoolClassId('');
                      setCollegeDeptId('');
                      setCollegeProgId('');
                      setCollegeSectionId('');
                      setUniCollegeId('');
                    }}
                    className="rounded-lg border border-gray-300 px-3 py-2 text-sm"
                  >
                    {AUDIENCE_TYPES.map((t) => (
                      <option key={t.actor} value={t.actor}>{t.label}</option>
                    ))}
                  </select>
                  <select
                    value={activePickerOrgId}
                    onChange={(e) => {
                      setPickerOrgId(e.target.value);
                      setSchoolYear('');
                      setSchoolClassId('');
                      setCollegeDeptId('');
                      setCollegeProgId('');
                      setCollegeSectionId('');
                      setUniCollegeId('');
                    }}
                    className="min-w-[180px] flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm"
                  >
                    {filteredOrgs.length === 0 ? (
                      <option value="">No organizations found</option>
                    ) : (
                      filteredOrgs.map((o) => (
                        <option key={o.id} value={o.id}>{o.name}</option>
                      ))
                    )}
                  </select>

                  {isOwnSelectedOrg && pickerType === 'SCH' && (academic?.schoolClasses.length || 0) > 0 && (
                    <>
                      {schoolYears.length > 0 && (
                        <select
                          value={schoolYear}
                          onChange={(e) => {
                            setSchoolYear(e.target.value);
                            setSchoolClassId('');
                          }}
                          className="rounded-lg border border-gray-300 px-3 py-2 text-sm"
                        >
                          <option value="">All Years</option>
                          {schoolYears.map((y) => (
                            <option key={y} value={y}>{y}</option>
                          ))}
                        </select>
                      )}
                      <select
                        value={schoolClassId}
                        onChange={(e) => setSchoolClassId(e.target.value)}
                        className="rounded-lg border border-gray-300 px-3 py-2 text-sm"
                      >
                        <option value="">Entire School</option>
                        {visibleSchoolClasses.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.grade} {c.section} ({c.name})
                          </option>
                        ))}
                      </select>
                    </>
                  )}

                  {isOwnSelectedOrg && pickerType === 'COL' && (academic?.departments.length || 0) > 0 && (
                    <>
                      <select
                        value={collegeDeptId}
                        onChange={(e) => {
                          setCollegeDeptId(e.target.value);
                          setCollegeProgId('');
                          setCollegeSectionId('');
                        }}
                        className="rounded-lg border border-gray-300 px-3 py-2 text-sm"
                      >
                        <option value="">All Departments</option>
                        {academic?.departments.map((d) => (
                          <option key={d.id} value={d.id}>{d.name}</option>
                        ))}
                      </select>
                      <select
                        value={collegeProgId}
                        onChange={(e) => {
                          setCollegeProgId(e.target.value);
                          setCollegeSectionId('');
                        }}
                        className="rounded-lg border border-gray-300 px-3 py-2 text-sm"
                      >
                        <option value="">All Programs</option>
                        {visiblePrograms.map((p) => (
                          <option key={p.id} value={p.id}>{p.name}</option>
                        ))}
                      </select>
                      <select
                        value={collegeSectionId}
                        onChange={(e) => setCollegeSectionId(e.target.value)}
                        className="rounded-lg border border-gray-300 px-3 py-2 text-sm"
                      >
                        <option value="">All Sections</option>
                        {visibleSections.map((s) => (
                          <option key={s.id} value={s.id}>
                            Sem {s.semester} - {s.section}
                          </option>
                        ))}
                      </select>
                    </>
                  )}

                  {isOwnSelectedOrg && pickerType === 'UNI' && (academic?.affiliatedColleges.length || 0) > 0 && (
                    <select
                      value={uniCollegeId}
                      onChange={(e) => setUniCollegeId(e.target.value)}
                      className="rounded-lg border border-gray-300 px-3 py-2 text-sm"
                    >
                      <option value="">Entire University</option>
                      {academic?.affiliatedColleges.map((c) => (
                        <option key={c.id} value={c.college_id || c.id}>{c.name}</option>
                      ))}
                    </select>
                  )}

                  <button
                    type="button"
                    onClick={handleAddAudience}
                    disabled={filteredOrgs.length === 0}
                    className="rounded-lg bg-gray-800 px-3 py-2 text-xs font-medium text-white hover:bg-gray-700 disabled:opacity-40"
                  >
                    + Add
                  </button>
                </div>
                {selectedAudiences.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {selectedAudiences.map((a) => (
                      <span
                        key={`${a.targetOrgId}:${a.groupKey}`}
                        className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700"
                      >
                        {a.label}
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedAudiences((prev) =>
                              prev.filter((x) => !(x.targetOrgId === a.targetOrgId && x.groupKey === a.groupKey)),
                            )
                          }
                          className="ml-0.5 text-blue-500 hover:text-blue-800"
                        >
                          ✕
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
            {!hideParticipantSelection && (isAdminPanel || mode !== 'classroom' || classroomGroupKey === 'custom') && (
              <div className="sm:col-span-2 rounded-lg border border-gray-200 bg-gray-50 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-gray-700">Participant Selection</span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setAudienceScope('group');
                        setSelectedUserIds([]);
                      }}
                      className={`rounded-md px-3 py-1 text-xs font-medium ${audienceScope === 'group'
                        ? 'bg-blue-600 text-white'
                        : 'border border-gray-300 bg-white text-gray-700'
                        }`}
                    >
                      Entire Group
                    </button>
                    {isAdminPanel && isOwnOrgLocked && (
                      <button
                        type="button"
                        onClick={() => {
                          setAudienceScope('cohort');
                          setSelectedUserIds([]);
                          if (!adminCohortKey) {
                            const firstSch = academic?.schoolClasses?.[0]?.id
                              ? `school_class:${academic.schoolClasses[0].id}`
                              : '';
                            const firstCol = academic?.programSections?.[0]?.id
                              ? `program_section:${academic.programSections[0].id}`
                              : '';
                            setAdminCohortKey(firstSch || firstCol);
                          }
                        }}
                        className={`rounded-md px-3 py-1 text-xs font-medium ${audienceScope === 'cohort'
                          ? 'bg-blue-600 text-white'
                          : 'border border-gray-300 bg-white text-gray-700'
                          }`}
                      >
                        By Class / Section
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setAudienceScope('custom')}
                      className={`rounded-md px-3 py-1 text-xs font-medium ${audienceScope === 'custom'
                        ? 'bg-blue-600 text-white'
                        : 'border border-gray-300 bg-white text-gray-700'
                        }`}
                    >
                      Custom Users ({selectedUserIds.length})
                    </button>
                  </div>
                </div>

                {audienceScope === 'cohort' && isAdminPanel && isOwnOrgLocked && (
                  <div className="mt-3 space-y-2">
                    {academic?.ownOrgType === 'college' && (academic?.departments.length || 0) > 0 && (
                      <select
                        value={collegeDeptId}
                        onChange={(e) => {
                          const dId = e.target.value;
                          setCollegeDeptId(dId);
                          const firstSec = (academic?.programSections || []).find((s) => !dId || s.department_id === dId);
                          setAdminCohortKey(
                            dId ? `department:${dId}` : firstSec ? `program_section:${firstSec.id}` : '',
                          );
                        }}
                        className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs"
                      >
                        <option value="">All Departments</option>
                        {academic?.departments.map((d) => (
                          <option key={d.id} value={d.id}>{d.name}</option>
                        ))}
                      </select>
                    )}
                    <select
                      value={adminCohortKey}
                      onChange={(e) => setAdminCohortKey(e.target.value)}
                      className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs"
                    >
                      <option value="">Select Class / Section...</option>
                      {(academic?.schoolClasses || []).map((c) => (
                        <option key={c.id} value={`school_class:${c.id}`}>
                          {c.academic_year ? `${c.academic_year} • ` : ''}{c.grade} {c.section} ({c.name})
                        </option>
                      ))}
                      {academic?.ownOrgType === 'college' && collegeDeptId && (
                        <option value={`department:${collegeDeptId}`}>All Sections in Department</option>
                      )}
                      {(academic?.programSections || [])
                        .filter((s) => !collegeDeptId || s.department_id === collegeDeptId)
                        .map((s) => (
                          <option key={s.id} value={`program_section:${s.id}`}>
                            Sem {s.semester} • Section {s.section} ({s.academic_year})
                          </option>
                        ))}
                    </select>
                  </div>
                )}

                {audienceScope === 'custom' && (
                  <div className="mt-3 space-y-2">
                    <div className="flex flex-wrap gap-2">
                      <select
                        value={participantTypeFilter}
                        onChange={(e) => setParticipantTypeFilter(e.target.value as 'learners' | 'educators' | 'both')}
                        className="rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-xs"
                      >
                        <option value="learners">Learners</option>
                        <option value="educators">Educators</option>
                        <option value="both">Both</option>
                      </select>
                      <input
                        type="text"
                        value={userSearch}
                        onChange={(e) => setUserSearch(e.target.value)}
                        placeholder="Search by name or email..."
                        className="min-w-[180px] flex-1 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs"
                      />
                      {selectedUserIds.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setSelectedUserIds([])}
                          className="rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-xs text-gray-600 hover:bg-gray-100"
                        >
                          Clear ({selectedUserIds.length})
                        </button>
                      )}
                    </div>
                    <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-gray-200 bg-white p-2">
                      {loadingUsers ? (
                        <p className="text-xs text-gray-500">Loading users...</p>
                      ) : eligibleUsers.length === 0 ? (
                        <p className="text-xs text-gray-500">No matching users found.</p>
                      ) : (
                        <>
                          <label className="flex cursor-pointer items-center gap-2 border-b border-gray-100 px-2 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50/50">
                            <input
                              type="checkbox"
                              checked={
                                eligibleUsers.length > 0 &&
                                eligibleUsers.every((u) => selectedUserIds.includes(u.user_id))
                              }
                              onChange={(e) => {
                                const visibleIds = eligibleUsers.map((u) => u.user_id);
                                if (e.target.checked) {
                                  setSelectedUserIds((prev) => Array.from(new Set([...prev, ...visibleIds])));
                                } else {
                                  setSelectedUserIds((prev) => prev.filter((id) => !visibleIds.includes(id)));
                                }
                              }}
                            />
                            Select All ({eligibleUsers.length})
                          </label>
                          {eligibleUsers.map((u) => {
                            const checked = selectedUserIds.includes(u.user_id);
                            return (
                              <label
                                key={u.user_id}
                                className="flex cursor-pointer items-center justify-between rounded px-2 py-1 text-xs hover:bg-gray-50"
                              >
                                <span className="flex items-center gap-2">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() =>
                                      setSelectedUserIds((prev) =>
                                        checked ? prev.filter((id) => id !== u.user_id) : [...prev, u.user_id],
                                      )
                                    }
                                  />
                                  <span className="font-medium text-gray-800">{u.name || u.email}</span>
                                  {u.name && u.email && <span className="text-gray-400">({u.email})</span>}
                                </span>
                                <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] uppercase text-gray-600">
                                  {u.role}
                                </span>
                              </label>
                            );
                          })}
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="rounded-lg border border-gray-300 px-4 py-2 text-xs font-medium text-gray-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {creating ? 'Creating...' : 'Create & Notify'}
            </button>
          </div>
        </form>
      )}

      {/* Pending Cross-Org Approvals */}
      {canApproveCrossOrg && approvals.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
          <h3 className="mb-2 text-sm font-semibold text-amber-900">
            Pending Cross-Organization Invites ({approvals.length})
          </h3>
          <div className="space-y-2">
            {approvals.map((app) => (
              <div key={app.id} className="flex items-center justify-between rounded-lg bg-white p-3 text-sm shadow-sm">
                <div>
                  <p className="font-medium text-gray-900">
                    {app.connect_sessions?.title || 'Invited Session'}
                  </p>
                  <p className="text-xs text-gray-500">
                    Group: {app.group_type} / {app.group_key}
                  </p>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => handleApproval(app.id, 'approved')}
                    className="flex items-center gap-1 rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                  </button>
                  <button
                    type="button"
                    onClick={() => handleApproval(app.id, 'rejected')}
                    className="flex items-center gap-1 rounded bg-rose-600 px-3 py-1.5 text-xs font-medium text-white"
                  >
                    <XCircle className="h-3.5 w-3.5" /> Reject
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Pending Invitations — Event Ticket Redesign */}
      {invitations.length > 0 && (
        <div className="overflow-hidden rounded-2xl border border-indigo-200/80 bg-gradient-to-br from-indigo-50 via-white to-blue-50 shadow-sm">
          <div className="flex items-center justify-between border-b border-indigo-100 bg-gradient-to-r from-indigo-600 to-blue-600 px-5 py-3 text-white">
            <div className="flex items-center gap-2.5">
              <span className="relative flex h-2.5 w-2.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-300 opacity-75" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-amber-400" />
              </span>
              <Sparkles className="h-4 w-4 text-amber-200" />
              <h3 className="text-sm font-semibold tracking-wide">You&apos;re Invited!</h3>
            </div>
            <span className="rounded-full bg-white/20 px-2.5 py-0.5 text-xs font-medium backdrop-blur-sm">
              {invitations.length} New
            </span>
          </div>

          <div className="space-y-3 p-4">
            {invitations.map((inv) => {
              const sess = inv.connect_sessions || inv.session;
              const sessMode = sess?.connect_policy_versions?.mode || 'classroom';
              const isLiveNow = sess?.state === 'live';
              const startMs = sess?.scheduled_start ? new Date(sess.scheduled_start).getTime() : 0;
              const minsUntil = startMs ? Math.round((startMs - Date.now()) / 60000) : null;
              const countdownLabel = isLiveNow
                ? 'LIVE NOW'
                : minsUntil !== null && minsUntil > 0 && minsUntil < 120
                  ? `Starts in ${minsUntil}m`
                  : 'Upcoming';

              return (
                <div
                  key={inv.id}
                  className="group relative flex flex-wrap items-center justify-between gap-4 rounded-xl border border-indigo-100 bg-white p-4 shadow-sm transition hover:border-indigo-300 hover:shadow-md"
                >
                  <div className="flex items-start gap-3.5">
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 ring-1 ring-indigo-100">
                      <Video className="h-5 w-5" />
                    </div>
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-semibold text-gray-900">
                          {sess?.title || 'Invited Session'}
                        </p>
                        <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-indigo-700">
                          {sessMode}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${isLiveNow
                            ? 'animate-pulse bg-emerald-100 text-emerald-700'
                            : 'bg-amber-100 text-amber-800'
                            }`}
                        >
                          {countdownLabel}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-xs text-gray-500">
                        <span className="inline-flex items-center gap-1 rounded-md bg-gray-50 px-2 py-0.5">
                          <Calendar className="h-3.5 w-3.5 text-indigo-500" />
                          {sess?.scheduled_start
                            ? new Date(sess.scheduled_start).toLocaleString([], {
                              dateStyle: 'medium',
                              timeStyle: 'short',
                            })
                            : 'Scheduled'}
                        </span>
                        <span className="inline-flex items-center gap-1 rounded-md bg-gray-50 px-2 py-0.5">
                          <Clock className="h-3.5 w-3.5 text-amber-500" />
                          Expires:{' '}
                          {new Date(inv.expires_at).toLocaleString([], {
                            dateStyle: 'medium',
                            timeStyle: 'short',
                          })}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={decidingInviteId === inv.id}
                      onClick={() => handleDecideInvitation(inv, 'accept')}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-700 disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-4 w-4" /> Accept Invite
                    </button>
                    <button
                      type="button"
                      disabled={decidingInviteId === inv.id}
                      onClick={() => handleDecideInvitation(inv, 'decline')}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-3.5 py-2 text-xs font-medium text-rose-600 transition hover:bg-rose-50 disabled:opacity-50"
                    >
                      <XCircle className="h-4 w-4" /> Decline
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Sessions List */}
      <div className="space-y-3">
        {loading ? (
          <div className="rounded-xl border border-gray-200 bg-white p-8 text-center text-sm text-gray-500">
            Loading online sessions...
          </div>
        ) : sessions.length === 0 ? (
          <div className="rounded-xl border border-gray-200 bg-white p-8 text-center text-sm text-gray-500">
            No online sessions scheduled yet.
          </div>
        ) : (
          sessions.map((s) => {
            const sessionMode = s.connect_policy_versions?.mode || 'classroom';
            const isLive = s.state === 'live';
            return (
              <div
                key={s.id}
                className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-gray-200 bg-white p-4 shadow-sm"
              >
                <div className="flex items-start gap-3">
                  <div className="rounded-lg bg-blue-50 p-2.5 text-blue-600">
                    <Video className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h4 className="font-semibold text-gray-900">{s.title}</h4>
                      <span className="rounded bg-gray-100 px-2 py-0.5 text-[11px] font-medium uppercase text-gray-700">
                        {sessionMode}
                      </span>
                      <span
                        className={`rounded px-2 py-0.5 text-[11px] font-medium uppercase ${isLive
                          ? 'bg-emerald-100 text-emerald-700'
                          : s.state === 'ended'
                            ? 'bg-gray-100 text-gray-500'
                            : 'bg-blue-100 text-blue-700'
                          }`}
                      >
                        {s.state}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-gray-500">
                      {new Date(s.scheduled_start).toLocaleString()} &ndash;{' '}
                      {new Date(s.scheduled_end).toLocaleTimeString()}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {!readOnly && s.state === 'scheduled' && (
                    <button
                      type="button"
                      disabled={busySessionId === s.id}
                      onClick={() => handleStart(s)}
                      className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      <Play className="h-3.5 w-3.5" /> Start
                    </button>
                  )}

                  {isLive && (
                    <button
                      type="button"
                      disabled={busySessionId === s.id}
                      onClick={() => handleJoin(s)}
                      className="flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                    >
                      <Video className="h-3.5 w-3.5" /> Join Live
                    </button>
                  )}

                  {!readOnly && s.state !== 'ended' && s.state !== 'cancelled' && (
                    <button
                      type="button"
                      onClick={() => void openInviteModal(s)}
                      className="flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-medium text-indigo-700 hover:bg-indigo-100"
                    >
                      <UserPlus className="h-3.5 w-3.5" /> Invite
                    </button>
                  )}

                  {!readOnly && (
                    <button
                      type="button"
                      onClick={() => handleViewAttendance(s)}
                      className="flex items-center gap-1.5 rounded-lg border border-gray-200 px-3 py-2 text-xs font-medium text-gray-700 hover:bg-gray-50"
                    >
                      <Users className="h-3.5 w-3.5" /> Attendance
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Invite Users Modal */}
      {inviteModalSession && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-lg rounded-xl bg-white p-5 shadow-xl space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-gray-900">
                Invite Users &mdash; {inviteModalSession.title}
              </h3>
              <button
                type="button"
                onClick={() => setInviteModalSession(null)}
                className="text-sm text-gray-500 hover:text-gray-800"
              >
                Close
              </button>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input
                type="text"
                value={inviteSearch}
                onChange={(e) => setInviteSearch(e.target.value)}
                placeholder="Filter users..."
                className="rounded-lg border border-gray-300 px-3 py-1.5 text-xs"
              />
              <input
                type="datetime-local"
                min={toLocalDateTimeInput(new Date())}
                value={inviteExpiresAt}
                onChange={(e) => {
                  const val = e.target.value;
                  if (!val) return;
                  if (new Date(val).getTime() <= Date.now()) {
                    setInviteExpiresAt(toLocalDateTimeInput(new Date(Date.now() + 60 * 60000)));
                    return;
                  }
                  setInviteExpiresAt(val);
                }}
                className="rounded-lg border border-gray-300 px-3 py-1.5 text-xs"
              />
            </div>
            <div className="max-h-60 space-y-1 overflow-y-auto rounded-lg border border-gray-200 p-2">
              {(() => {
                const filtered = inviteUsersList.filter((u) => {
                  const q = inviteSearch.trim().toLowerCase();
                  if (!q) return true;
                  return (u.name || '').toLowerCase().includes(q) || (u.email || '').toLowerCase().includes(q);
                });
                const selectableIds = filtered
                  .filter((u) => {
                    const st = inviteStatusByUser[u.user_id];
                    return st !== 'pending' && st !== 'accepted';
                  })
                  .map((u) => u.user_id);
                return (
                  <>
                    {selectableIds.length > 0 && (
                      <label className="flex cursor-pointer items-center gap-2 border-b border-gray-100 px-2 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-50/50">
                        <input
                          type="checkbox"
                          checked={selectableIds.every((id) => inviteSelectedIds.includes(id))}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setInviteSelectedIds((prev) => Array.from(new Set([...prev, ...selectableIds])));
                            } else {
                              setInviteSelectedIds((prev) => prev.filter((id) => !selectableIds.includes(id)));
                            }
                          }}
                        />
                        Select All Available ({selectableIds.length})
                      </label>
                    )}
                    {filtered.map((u) => {
                      const checked = inviteSelectedIds.includes(u.user_id);
                      const invStatus = inviteStatusByUser[u.user_id];
                      const isLocked = invStatus === 'pending' || invStatus === 'accepted';
                      const statusBadge =
                        invStatus === 'pending'
                          ? { label: 'Request Sent', cls: 'bg-orange-100 text-orange-700' }
                          : invStatus === 'accepted'
                            ? { label: 'Request Accepted', cls: 'bg-emerald-100 text-emerald-700' }
                            : invStatus === 'rejected'
                              ? { label: 'Request Rejected', cls: 'bg-rose-100 text-rose-700' }
                              : null;
                      return (
                        <label
                          key={u.user_id}
                          className={`flex items-center justify-between rounded px-2 py-1.5 text-xs ${isLocked ? 'cursor-not-allowed bg-gray-50/70 opacity-75' : 'cursor-pointer hover:bg-gray-50'
                            }`}
                        >
                          <span className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={isLocked}
                              onChange={() =>
                                setInviteSelectedIds((prev) =>
                                  checked ? prev.filter((id) => id !== u.user_id) : [...prev, u.user_id],
                                )
                              }
                            />
                            <span className="font-medium text-gray-800">{u.name || u.email}</span>
                            {u.name && u.email && <span className="text-gray-400">({u.email})</span>}
                          </span>
                          <span className="flex items-center gap-1.5">
                            {statusBadge && (
                              <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${statusBadge.cls}`}>
                                {statusBadge.label}
                              </span>
                            )}
                            <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] uppercase text-gray-600">
                              {u.role}
                            </span>
                          </span>
                        </label>
                      );
                    })}
                  </>
                );
              })()}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setInviteModalSession(null)}
                className="rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-medium text-gray-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={sendingInvites || inviteSelectedIds.length === 0}
                onClick={() => void handleSendInvitations()}
                className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {sendingInvites ? 'Sending...' : `Send Invitations (${inviteSelectedIds.length})`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Live Room Modal */}
      {activeJoin && (
        <ConnectRoomModal
          sessionTitle={activeJoin.title}
          joinData={activeJoin.joinData}
          onClose={() => setActiveJoin(null)}
          onSessionEnded={() => void loadAll()}
        />
      )}

      {/* Attendance Modal */}
      {attendanceModal && (
        <ConnectAttendanceModal
          sessionTitle={attendanceModal.sessionTitle}
          rows={attendanceModal.rows}
          onClose={() => setAttendanceModal(null)}
        />
      )}
    </div>
  );
};
