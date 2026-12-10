import type { SupabaseClient } from '@supabase/supabase-js';
import { notifyRealtime } from './realtime';
import { getUserIdsWithRole } from './user-roles';

interface AllocationRecord {
  id: string;
  mentor_id: string;
  learner_id: string;
  period_id?: string | null;
  status?: string | null;
}

export interface InterventionNoteRecord {
  id: string;
  allocation_id?: string | null;
  mentor_id: string;
  learner_id: string;
  title?: string | null;
  note_text?: string | null;
  status?: string | null;
  priority?: string | null;
  created_by_id?: string | null;
  created_by_role?: string | null;
  last_updated_by?: string | null;
  last_updated_at?: string | null;
}

export type InterventionEventKind = 'created' | 'response' | 'feedback' | 'resolved' | 'escalated';

interface WaitUntilEnv {
  REALTIME_EVENTS_QUEUE?: { send(message: unknown): Promise<unknown> };
}

interface CandidateNotificationRow {
  recipient_id: string;
  type: string;
  title: string;
  message: string;
  read: boolean;
  action_url: string;
  metadata: Record<string, string | null>;
  event_key: string;
}

function formatShortDate(dateStr?: string | null): string {
  if (!dateStr) return '';
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return String(dateStr);
  return parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

async function persistAndBroadcastNotifications(
  db: SupabaseClient,
  env: WaitUntilEnv,
  candidateRows: CandidateNotificationRow[],
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<void> {
  if (candidateRows.length === 0) return;

  const eventKeys = candidateRows.map((r) => r.event_key);
  const { data: existingRows } = await db
    .from('notifications')
    .select('event_key')
    .in('event_key', eventKeys);

  const existingKeys = new Set(
    ((existingRows || []) as Array<{ event_key?: string | null }>)
      .map((r) => r.event_key)
      .filter(Boolean),
  );
  const rowsToInsert = candidateRows.filter((r) => !existingKeys.has(r.event_key));
  if (rowsToInsert.length === 0) return;

  const { data: insertedRows, error: insertError } = await db
    .from('notifications')
    .insert(rowsToInsert)
    .select();

  if (insertError) {
    console.error('Failed to insert mentor notifications:', insertError.message);
    return;
  }

  const broadcastPromise = Promise.all(
    (insertedRows || []).map((row) => notifyRealtime(env, 'notifications', 'INSERT', row as Record<string, unknown>)),
  );
  if (waitUntil) {
    waitUntil(broadcastPromise);
  } else {
    await broadcastPromise;
  }
}

async function resolveUserIdsByEmail(
  db: SupabaseClient,
  emails: string[],
): Promise<Map<string, string>> {
  const emailToUserId = new Map<string, string>();
  const uniqueEmails = Array.from(new Set(emails.filter(Boolean)));
  if (uniqueEmails.length === 0) return emailToUserId;

  const usersRes = await db.from('users').select('id, email').in('email', uniqueEmails);
  if (!usersRes.error && usersRes.data) {
    for (const u of usersRes.data as Array<{ id: string; email: string | null }>) {
      if (u.id && u.email) {
        emailToUserId.set(u.email.toLowerCase(), u.id);
      }
    }
  }
  return emailToUserId;
}

function mapRowsToUserIds(
  rows: Array<{ id: string; user_id?: string | null; email?: string | null }>,
  emailToUserId: Map<string, string>,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const row of rows) {
    const resolvedUserId = row.user_id || (row.email ? emailToUserId.get(row.email.toLowerCase()) : undefined);
    if (resolvedUserId) map.set(row.id, resolvedUserId);
  }
  return map;
}

/**
 * Persists in-app notifications for both newly assigned learners and their faculty mentors,
 * then broadcasts them over realtime. Best-effort: never throws so mentor allocation succeeds.
 */
export async function notifyLearnersMentorAssigned(
  db: SupabaseClient,
  env: WaitUntilEnv,
  allocations: AllocationRecord[],
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<void> {
  if (!Array.isArray(allocations) || allocations.length === 0) return;

  try {
    const activeAllocations = allocations.filter(
      (a) => a && a.id && a.learner_id && a.mentor_id && (a.status === 'active' || a.status === 'pending' || !a.status),
    );
    if (activeAllocations.length === 0) return;

    const learnerIds = Array.from(new Set(activeAllocations.map((a) => a.learner_id)));
    const mentorIds = Array.from(new Set(activeAllocations.map((a) => a.mentor_id)));
    const periodIds = Array.from(new Set(activeAllocations.map((a) => a.period_id).filter(Boolean) as string[]));

    const [learnersRes, mentorsRes, periodsRes] = await Promise.all([
      db.from('learners').select('id, user_id, name, email').in('id', learnerIds),
      db.from('college_lecturers').select('id, user_id, email, first_name, last_name, department').in('id', mentorIds),
      periodIds.length > 0
        ? db.from('college_mentor_periods').select('id, name, academic_year, start_date, end_date').in('id', periodIds)
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (learnersRes.error || mentorsRes.error || periodsRes.error) {
      console.error('Failed to load context for mentor assignment notifications:', {
        learnersError: learnersRes.error?.message,
        mentorsError: mentorsRes.error?.message,
        periodsError: periodsRes.error?.message,
      });
      return;
    }

    const learnerRows = (learnersRes.data || []) as Array<{
      id: string;
      user_id: string | null;
      name?: string | null;
      email: string | null;
    }>;
    const mentorRows = (mentorsRes.data || []) as Array<{
      id: string;
      user_id?: string | null;
      email?: string | null;
      first_name?: string | null;
      last_name?: string | null;
      department?: string | null;
    }>;

    const emailToUserId = await resolveUserIdsByEmail(db, [
      ...learnerRows.filter((l) => !l.user_id && l.email).map((l) => l.email as string),
      ...mentorRows.filter((m) => !m.user_id && m.email).map((m) => m.email as string),
    ]);

    const learnerMap = new Map(learnerRows.map((l) => [l.id, l]));
    const learnerUserMap = mapRowsToUserIds(learnerRows, emailToUserId);
    const mentorMap = new Map(mentorRows.map((m) => [m.id, m]));
    const mentorUserMap = mapRowsToUserIds(mentorRows, emailToUserId);

    const periodMap = new Map(
      ((periodsRes.data || []) as Array<{ id: string; name?: string | null; start_date?: string | null; end_date?: string | null }>)
        .map((p) => [p.id, p]),
    );

    const candidateRows: CandidateNotificationRow[] = [];

    for (const allocation of activeAllocations) {
      const mentor = mentorMap.get(allocation.mentor_id);
      const learner = learnerMap.get(allocation.learner_id);
      const mentorName = mentor
        ? `${mentor.first_name || ''} ${mentor.last_name || ''}`.trim() || 'your faculty mentor'
        : 'a faculty mentor';
      const deptSuffix = mentor?.department ? ` (${mentor.department})` : '';
      const learnerName = learner?.name?.trim() || learner?.email || 'A learner';
      const period = allocation.period_id ? periodMap.get(allocation.period_id) : undefined;
      const periodRange =
        period?.start_date && period?.end_date
          ? ` for ${formatShortDate(period.start_date)} - ${formatShortDate(period.end_date)}`
          : '';

      const learnerRecipientId = learnerUserMap.get(allocation.learner_id);
      if (learnerRecipientId) {
        candidateRows.push({
          recipient_id: learnerRecipientId,
          type: 'mentor_assigned',
          title: 'Faculty Mentor Assigned',
          message: `You have been assigned to ${mentorName}${deptSuffix} as your mentor${periodRange}.`,
          read: false,
          action_url: '/learner/my-class?tab=mentor',
          metadata: {
            allocation_id: allocation.id,
            mentor_id: allocation.mentor_id,
            period_id: allocation.period_id || null,
          },
          event_key: `mentor-assigned:${allocation.id}`,
        });
      }

      const mentorRecipientId = mentorUserMap.get(allocation.mentor_id);
      if (mentorRecipientId && mentorRecipientId !== learnerRecipientId) {
        candidateRows.push({
          recipient_id: mentorRecipientId,
          type: 'mentee_assigned',
          title: 'New Mentee Assigned',
          message: `${learnerName} has been assigned to you as a mentee${periodRange}.`,
          read: false,
          action_url: '/educator/my-mentees',
          metadata: {
            allocation_id: allocation.id,
            mentor_id: allocation.mentor_id,
            learner_id: allocation.learner_id,
            period_id: allocation.period_id || null,
          },
          event_key: `mentee-assigned:${allocation.id}`,
        });
      }
    }

    await persistAndBroadcastNotifications(db, env, candidateRows, waitUntil);
  } catch (err) {
    console.error('Unexpected error creating mentor assignment notifications:', err);
  }
}

/**
 * Notifies college admins or educators across the 2-way intervention note workflow.
 * Best-effort: never throws so primary note mutations succeed cleanly.
 */
export async function notifyInterventionNoteEvent(
  db: SupabaseClient,
  env: WaitUntilEnv,
  params: {
    event: InterventionEventKind;
    note: InterventionNoteRecord;
    actorId?: string | null;
  },
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<void> {
  const { event, note, actorId } = params;
  if (!note?.id || !note.mentor_id || !note.learner_id) return;

  try {
    const [mentorRes, learnerRes] = await Promise.all([
      db
        .from('college_lecturers')
        .select('id, user_id, email, collegeId, first_name, last_name')
        .eq('id', note.mentor_id)
        .maybeSingle(),
      db
        .from('learners')
        .select('id, name, email')
        .eq('id', note.learner_id)
        .maybeSingle(),
    ]);

    if (mentorRes.error || learnerRes.error) {
      console.error('Failed to load mentor/learner for intervention notification:', {
        mentorError: mentorRes.error?.message,
        learnerError: learnerRes.error?.message,
      });
      return;
    }

    const mentor = mentorRes.data as {
      id: string;
      user_id?: string | null;
      email?: string | null;
      collegeId?: string | null;
      first_name?: string | null;
      last_name?: string | null;
    } | null;
    const learner = learnerRes.data as { id: string; name?: string | null; email?: string | null } | null;

    const mentorName = mentor
      ? `${mentor.first_name || ''} ${mentor.last_name || ''}`.trim() || mentor.email || 'Educator'
      : 'Educator';
    const learnerName = learner?.name?.trim() || learner?.email || 'a learner';

    let mentorUserId = mentor?.user_id || null;
    if (!mentorUserId && mentor?.email) {
      const emailMap = await resolveUserIdsByEmail(db, [mentor.email]);
      mentorUserId = emailMap.get(mentor.email.toLowerCase()) || null;
    }

    const resolveAdminRecipients = async (): Promise<string[]> => {
      const recipients = new Set<string>();
      if (note.created_by_id) recipients.add(note.created_by_id);

      if (mentor?.collegeId) {
        const adminIds = await getUserIdsWithRole(db, 'college_admin', mentor.collegeId).catch(() => [] as string[]);
        const adminsRes = adminIds.length
          ? await db
              .from('users')
              .select('id')
              .eq('organizationId', mentor.collegeId)
              .in('id', adminIds)
              .eq('isActive', true)
          : { data: [], error: null };
        if (!adminsRes.error && adminsRes.data) {
          for (const admin of adminsRes.data as Array<{ id?: string | null }>) {
            if (admin.id) recipients.add(admin.id);
          }
        }
      }

      if (actorId) recipients.delete(actorId);
      return Array.from(recipients);
    };

    const baseMetadata: Record<string, string | null> = {
      note_id: note.id,
      allocation_id: note.allocation_id || null,
      mentor_id: note.mentor_id,
      learner_id: note.learner_id,
    };

    const candidateRows: CandidateNotificationRow[] = [];

    if (event === 'response' || (event === 'escalated' && actorId && actorId === mentorUserId)) {
      const adminRecipients = await resolveAdminRecipients();
      const isEscalation = event === 'escalated';
      for (const recipientId of adminRecipients) {
        candidateRows.push({
          recipient_id: recipientId,
          type: isEscalation ? 'intervention_escalated' : 'intervention_response_submitted',
          title: isEscalation ? 'Intervention Note Escalated' : 'Educator Replied to Intervention',
          message: isEscalation
            ? `${mentorName} escalated the intervention note for ${learnerName}.`
            : `${mentorName} replied to the intervention note for ${learnerName}.`,
          read: false,
          action_url: '/college-admin/mentors',
          metadata: baseMetadata,
          event_key: isEscalation
            ? `intervention-escalated:${note.id}:${recipientId}`
            : `intervention-response:${note.id}:${recipientId}`,
        });
      }
    } else if (mentorUserId && mentorUserId !== actorId) {
      if (event === 'created') {
        candidateRows.push({
          recipient_id: mentorUserId,
          type: 'intervention_assigned',
          title: 'New Intervention Note Assigned',
          message: `An intervention note was created for ${learnerName}. Please review and respond.`,
          read: false,
          action_url: '/educator/my-mentees',
          metadata: baseMetadata,
          event_key: `intervention-assigned:${note.id}`,
        });
      } else if (event === 'feedback') {
        const version = note.last_updated_at || 'in_progress';
        candidateRows.push({
          recipient_id: mentorUserId,
          type: 'intervention_feedback',
          title: 'Admin Feedback on Intervention',
          message: `Admin shared follow-up feedback on the intervention note for ${learnerName}.`,
          read: false,
          action_url: '/educator/my-mentees',
          metadata: baseMetadata,
          event_key: `intervention-feedback:${note.id}:${version}`,
        });
      } else if (event === 'resolved') {
        candidateRows.push({
          recipient_id: mentorUserId,
          type: 'intervention_resolved',
          title: 'Intervention Note Resolved',
          message: `The intervention note for ${learnerName} has been marked completed.`,
          read: false,
          action_url: '/educator/my-mentees',
          metadata: baseMetadata,
          event_key: `intervention-resolved:${note.id}`,
        });
      } else if (event === 'escalated') {
        candidateRows.push({
          recipient_id: mentorUserId,
          type: 'intervention_escalated',
          title: 'Intervention Note Escalated',
          message: `The intervention note for ${learnerName} was escalated for immediate attention.`,
          read: false,
          action_url: '/educator/my-mentees',
          metadata: baseMetadata,
          event_key: `intervention-escalated:${note.id}:${mentorUserId}`,
        });
      }
    }

    await persistAndBroadcastNotifications(db, env, candidateRows, waitUntil);
  } catch (err) {
    console.error('Unexpected error creating intervention notification:', err);
  }
}
