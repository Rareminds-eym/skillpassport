import { useEffect, useRef, useState } from "react";
import { apiGet, apiPost } from '@/shared/api/apiClient';
import { getWSClient } from '@/shared/api/wsRealtimeClient';

export type NotificationType =
  | "new_opportunity"
  | "opportunity_closed"
  | "offer_accepted"
  | "offer_declined"
  | "offer_created"
  | "offer_withdrawn"
  | "offer_expiring"
  | "interview_scheduled"
  | "interview_rescheduled"
  | "interview_completed"
  | "interview_reminder"
  | "pipeline_stage_changed"
  | "candidate_shortlisted"
  | "candidate_rejected"
  | "new_application"
  | "learner_verification_required"
  | "assignment_submitted"
  | "class_activity_pending"
  | "learner_achievement"
  | "new_learner_enrolled"
  | "attendance_reminder"
  | "course_added"
  | "course_updated"
  | "mentor_assigned"
  | "mentee_assigned"
  | "intervention_assigned"
  | "intervention_response_submitted"
  | "intervention_feedback"
  | "intervention_resolved"
  | "intervention_escalated"
  | "new_message"
  | "message_reply"
  | "approval_required"
  | "experience_approved"
  | "experience_rejected"
  | "training_approved"
  | "training_rejected"
  | "project_approved"
  | "project_rejected"
  | "soft_skill_approved"
  | "soft_skill_rejected"
  | "technical_skill_approved"
  | "technical_skill_rejected"
  | "education_approved"
  | "education_rejected"
  | "certificate_approved"
  | "certificate_rejected"
  | "submission_approved"
  | "submission_rejected"
  | "system_alert"
  | "system_maintenance"
  | string;

export type Notification = {
  id: string;
  recipient_id: string;
  curriculum_change_id?: string | null;
  action_url?: string | null;
  opportunity_id?: string | null;
  learning_requirements_version?: number | null;
  metadata?: { course_id?: string; assignment_id?: string; allocation_id?: string; mentor_id?: string; learner_id?: string; period_id?: string; note_id?: string; submission_id?: string; result_id?: string } | null;
  type: NotificationType;
  title: string;
  message: string;
  read: boolean;
  created_at: string;
};

async function resolveUserId(identifier: string): Promise<string | null> {
  if (!identifier) return null;

  const response = await apiPost<{ data?: { resolved?: Record<string, string | null> }; resolved?: Record<string, string | null> }>('/notifications', {
    action: 'resolve-users',
    identifiers: [identifier],
  });

  const data = response?.data ?? response;
  return data?.resolved?.[identifier] ?? null;
}

type UseNotificationsReturn = {
  items: Notification[];
  unreadCount: number;
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  connectionStatus: string;
  loadMore: () => Promise<void>;
  markRead: (id: string) => Promise<void>;
  markAllRead: () => Promise<void>;
  remove: (id: string) => Promise<void>;
  refresh: () => Promise<void>;
};

type NotificationOwner = {
  identifier: string | null;
  active: boolean;
  revision: number;
  pendingMutations: number;
  fetch: ((reset: boolean) => Promise<void>) | null;
};
type NotificationResponse = { data?: { notifications?: Notification[] }; notifications?: Notification[] };
type NotificationState = {
  owner: NotificationOwner | null;
  items: Notification[];
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  connectionStatus: string;
};

export function useNotifications(userIdentifier?: string | null): UseNotificationsReturn {
  const identifier = userIdentifier ?? null;
  const PAGE_SIZE = 20;
  const ownerRef = useRef<NotificationOwner | null>(null);
  const [state, setState] = useState<NotificationState>({ owner: null, items: [], loading: !!identifier,
    error: null, hasMore: false, connectionStatus: 'disconnected' });

  useEffect(() => {
    const owner: NotificationOwner = { identifier, active: true, revision: 0, pendingMutations: 0, fetch: null };
    ownerRef.current = owner;
    const current = () => owner.active && ownerRef.current === owner;
    const update = (apply: (previous: NotificationState) => NotificationState) => {
      if (current()) setState(previous => current() ? apply(previous) : previous);
    };
    setState({ owner, items: [], loading: !!identifier, error: null, hasMore: false, connectionStatus: 'disconnected' });
    let unsubscribe: (() => void) | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let cursor: string | null = null;
    let requestVersion = 0;
    let snapshotVersion = 0;
    let fetchPending = false;
    type RealtimeChange = (items: Notification[]) => Notification[];
    // Each pending snapshot replays only changes received during that request.
    const pendingReads = new Set<RealtimeChange[]>();
    const mergeRows = (rows: Notification[], previous: Notification[]) => [
      ...rows, ...previous.filter(item => !rows.some(row => row.id === item.id)),
    ];
    const fetch = async (reset: boolean) => {
      const version = ++requestVersion;
      // Explicit reads invalidate older polls and own history/cursor updates.
      ++snapshotVersion;
      fetchPending = true;
      const revision = owner.revision;
      const changes: RealtimeChange[] = [];
      pendingReads.add(changes);
      update(previous => ({ ...previous, loading: true, error: null }));
      try {
        let path = `/notifications?limit=${PAGE_SIZE}`;
        if (!reset && cursor) path += `&before=${encodeURIComponent(cursor)}`;
        const response = await apiGet<NotificationResponse>(path);
        if (!current() || version !== requestVersion || revision !== owner.revision || owner.pendingMutations) return;
        const rows: Notification[] = response?.data?.notifications ?? response?.notifications ?? [];
        if (rows.length) cursor = rows[rows.length - 1].created_at;
        else if (reset) cursor = null;
        update(previous => ({ ...previous, items: changes.reduce((items, change) => change(items),
          reset ? rows : mergeRows(previous.items, rows)), hasMore: rows.length === PAGE_SIZE }));
      } catch (error) {
        if (version === requestVersion) update(previous => ({ ...previous, error: error instanceof Error ? error.message : 'Failed to fetch notifications' }));
      } finally {
        pendingReads.delete(changes);
        if (version === requestVersion) {
          fetchPending = false;
          update(previous => ({ ...previous, loading: false }));
        }
      }
    };
    const start = async () => {
      if (!identifier) return;
      try {
        const userId = await resolveUserId(identifier);
        if (!current()) return;
        if (!userId) { update(previous => ({ ...previous, loading: false })); return; }
        owner.fetch = fetch;
        void fetch(true);
        unsubscribe = getWSClient().subscribe('notifications', { event: '*', filter: `recipient_id=eq.${userId}` }, event => {
          if (!current() || event.type !== 'change') return;
          const row = event.payload as Notification;
          const apply: RealtimeChange = items => event.event === 'INSERT'
            ? [row, ...items.filter(item => item.id !== row.id)]
            : event.event === 'UPDATE' ? items.map(item => item.id === row.id ? row : item)
            : event.event === 'DELETE' ? items.filter(item => item.id !== row.id) : items;
          pendingReads.forEach(changes => changes.push(apply));
          update(previous => ({ ...previous, items: apply(previous.items) }));
        });
        update(previous => ({ ...previous, connectionStatus: 'SUBSCRIBED' }));
        // Retain the existing polling behavior; callbacks share this account lifetime.
        timer = setInterval(async () => {
          if (document.visibilityState === 'hidden' || fetchPending) return;
          const version = ++snapshotVersion;
          const revision = owner.revision;
          const changes: RealtimeChange[] = [];
          pendingReads.add(changes);
          try {
            const response = await apiGet<NotificationResponse>(`/notifications?limit=${PAGE_SIZE}`);
            if (!current() || version !== snapshotVersion || revision !== owner.revision || owner.pendingMutations) return;
            const rows: Notification[] = response?.data?.notifications ?? response?.notifications ?? [];
            update(previous => ({ ...previous, items: changes.reduce((items, change) => change(items), mergeRows(rows, previous.items)) }));
          } catch { /* Existing polling policy keeps current notifications on network failure. */ }
          finally { pendingReads.delete(changes); }
        }, 30000);
      } catch (error) {
        update(previous => ({ ...previous, loading: false, error: error instanceof Error ? error.message : 'Failed to resolve notification identity' }));
      }
    };
    void start();
    return () => {
      owner.active = false;
      pendingReads.clear();
      unsubscribe?.();
      if (timer) clearInterval(timer);
    };
  }, [identifier]);

  const activeOwner = () => {
    const owner = ownerRef.current;
    if (!owner?.active || owner.identifier !== identifier || !owner.fetch) throw new Error('Notification identity is unavailable');
    return { owner, fetch: owner.fetch };
  };
  const mutate = async (action: string, ids: string[] | undefined, apply: (items: Notification[]) => Notification[]) => {
    const { owner } = activeOwner();
    ++owner.revision;
    ++owner.pendingMutations;
    try {
      await apiPost('/notifications', { action, ...(ids ? { ids } : {}) });
      if (owner.active && ownerRef.current === owner) setState(previous => previous.owner === owner ? { ...previous, items: apply(previous.items) } : previous);
    } finally {
      --owner.pendingMutations;
      ++owner.revision;
    }
  };
  const visible = state.owner?.identifier === identifier && state.owner.active;
  const items = visible ? state.items : [];
  return {
    items, unreadCount: items.filter(item => !item.read).length,
    loading: visible ? state.loading : !!identifier,
    error: visible ? state.error : null,
    hasMore: visible ? state.hasMore : false,
    connectionStatus: visible ? state.connectionStatus : 'disconnected',
    loadMore: async () => { await activeOwner().fetch(false); },
    refresh: async () => { await activeOwner().fetch(true); },
    markRead: async id => mutate('mark-read', [id], rows => rows.map(row => row.id === id ? { ...row, read: true } : row)),
    markAllRead: async () => mutate('mark-all-read', undefined, rows => rows.map(row => ({ ...row, read: true }))),
    remove: async id => mutate('delete', [id], rows => rows.filter(row => row.id !== id)),
  };
}
