/**
 * Learner leave, learner side (PRD v1.2 9.1, ATT-FR-10): a learner asks for leave, sees their own requests and
 * withdraws a pending one. Shared checks live here; the route is functions/api/learners/attendance-leave.ts.
 * Identity always comes from the verified token: the learner row is found by learners.user_id, never from the body.
 *
 * What this file does NOT do (waits for Product): decide a request, give credit or exemption (D-04, Q3), change any
 * attendance mark, set a retroactive window (D-05), notify anyone (D-06), skip holidays (Q11).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { MarkingError, requireDate } from './attendance-marking';
import { dayText } from './attendance-policy';
import { optionalText, requiredText } from './attendance-corrections';

/**
 * Which of these learners have approved leave on this day, so the marking screen can say so (PRD 8.1). Ids only:
 * the reason and evidence never leave. It does not mark anyone. null means the check failed.
 * Pass only ids from a roster the caller was already allowed to see.
 */
export async function approvedLeaveLearnerIds(db: SupabaseClient, learnerIds: string[], date: string | null | undefined): Promise<string[] | null> {
  const ids = learnerIds.filter(Boolean);
  if (ids.length === 0) return [];
  if (!date) return null;
  const day = String(date).slice(0, 10);
  const { data, error } = await db.from('attendance_leave_requests').select('learner_id')
    .in('learner_id', ids).eq('status', 'approved').lte('from_date', day).gte('to_date', day);
  if (error) {
    console.error('[attendance] leave lookup:', error.message);
    return null;
  }
  return [...new Set((data ?? []).map((row: any) => row.learner_id as string))];
}

/**
 * INTERIM limit, not approved by Product: one request covers at most this many days (first and last day both count).
 * Remove or replace it when Product decides the leave rules (D-05).
 */
export const LEAVE_MAX_DAYS = 31;
/** INTERIM limit against spam: how many waiting requests one learner may have at the same time. */
export const LEAVE_MAX_PENDING = 5;

/** Number of days from `from` to `to`, counting both. */
export function leaveDayCount(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1;
}

export function rangeWords(from: string, to: string): string {
  return from === to ? dayText(from) : `${dayText(from)} to ${dayText(to)}`;
}

/** The database overlap rule (attendance_leave_no_overlap) refused an insert: say so in plain words. */
export function leaveInsertFailure(error: unknown): unknown {
  const e = error as { code?: string; message?: string } | null;
  if (e && (e.code === '23P01' || /attendance_leave_no_overlap/.test(e.message ?? ''))) {
    return new MarkingError(409, 'LEAVE_OVERLAP', 'This overlaps another leave request that is waiting or approved for the same learner. Change the dates.');
  }
  return error;
}

export interface LeaveLearner {
  id: string;
  /** 'college_id' or 'school_id': the column of attendance_leave_requests that holds the institution. */
  column: 'college_id' | 'school_id';
  orgId: string;
  enrollmentDate: string | null;
}

/**
 * The learner row of the logged-in user. Refused when there is none, when the learner is deleted or not approved,
 * or when the learner belongs to no single school or college (leave is an institution process).
 */
export async function loadLeaveLearner(db: SupabaseClient, userId: string): Promise<LeaveLearner> {
  const { data, error } = await db.from('learners')
    .select('id, school_id, college_id, enrollmentDate, approval_status, is_deleted')
    .eq('user_id', userId).limit(2);
  if (error) throw error;
  const rows = (data ?? []) as Array<Record<string, any>>;
  if (rows.length !== 1) throw new MarkingError(403, 'FORBIDDEN', 'No learner profile was found for your login');
  const row = rows[0];
  if (row.is_deleted === true || row.approval_status !== 'approved') throw new MarkingError(403, 'FORBIDDEN', 'Your learner profile is not active');
  if (!!row.school_id === !!row.college_id) {
    throw new MarkingError(403, 'FORBIDDEN', 'Leave requests are for learners of a school or a college');
  }
  const column = row.college_id ? 'college_id' : 'school_id';
  return {
    id: row.id,
    column,
    orgId: row[column],
    enrollmentDate: row.enrollmentDate ? String(row.enrollmentDate).slice(0, 10) : null,
  };
}

/** Checks the request and stores it as pending. Returns the new row. Throws MarkingError for a refusal. */
export async function createLearnerLeave(
  db: SupabaseClient,
  learner: LeaveLearner,
  params: Record<string, unknown>,
  userId: string,
): Promise<Record<string, any>> {
  const fromDate = requireDate(params.fromDate, 'fromDate');
  const toDate = requireDate(params.toDate, 'toDate');
  if (toDate < fromDate) throw new MarkingError(400, 'VALIDATION_ERROR', 'The last day cannot be before the first day');
  if (leaveDayCount(fromDate, toDate) > LEAVE_MAX_DAYS) {
    throw new MarkingError(400, 'VALIDATION_ERROR', `One request can cover at most ${LEAVE_MAX_DAYS} days. Send more than one request.`);
  }
  const reason = requiredText(params.reason, 'reason', 1000);
  const evidenceRef = optionalText(params.evidenceRef, 'evidenceRef', 500);
  if (learner.enrollmentDate && fromDate < learner.enrollmentDate) {
    throw new MarkingError(400, 'VALIDATION_ERROR', `Leave cannot start before you were enrolled (${dayText(learner.enrollmentDate)})`);
  }

  // Waiting requests: a limit against spam.
  const waiting = await db.from('attendance_leave_requests').select('id').eq('learner_id', learner.id).eq('status', 'pending').limit(LEAVE_MAX_PENDING);
  if (waiting.error) throw waiting.error;
  if ((waiting.data ?? []).length >= LEAVE_MAX_PENDING) {
    throw new MarkingError(409, 'TOO_MANY_PENDING', `You already have ${LEAVE_MAX_PENDING} requests waiting for a decision. Wait for a decision or withdraw one.`);
  }

  // Overlap with this learner's own waiting or approved requests. The database rule closes the race.
  const clash = await db.from('attendance_leave_requests').select('from_date, to_date, status')
    .eq('learner_id', learner.id).in('status', ['pending', 'approved'])
    .lte('from_date', toDate).gte('to_date', fromDate).limit(1);
  if (clash.error) throw clash.error;
  const hit = ((clash.data ?? []) as Array<{ from_date: string; to_date: string; status: string }>)[0];
  if (hit) {
    const what = hit.status === 'approved' ? 'approved' : 'waiting for a decision';
    throw new MarkingError(409, 'LEAVE_OVERLAP', `You already have a leave request that is ${what} for ${rangeWords(hit.from_date, hit.to_date)}. Change the dates.`);
  }

  const { data, error } = await db.from('attendance_leave_requests').insert({
    [learner.column]: learner.orgId, learner_id: learner.id, requested_by: userId,
    from_date: fromDate, to_date: toDate, reason, evidence_ref: evidenceRef,
  }).select().single();
  if (error) throw leaveInsertFailure(error);
  return data as Record<string, any>;
}
