/**
 * The learner's own attendance history (PRD v1.2 10 and 12, ATT-FR-04): recorded facts only.
 * No percentage, no totals, no credit and no eligibility: those rules wait for Product (D-03 / D-04).
 *
 * Only accepted attendance is returned (submitted, locked or revised registers and sessions, plus older school marks
 * that never had a register). Exam attendance is left out: the PRD keeps assessment attendance separate.
 * Only the names of staff leave this file, never their ids or emails, and never the reason typed on a correction.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { ACCEPTED_STATES } from './attendance-corrections';
import type { LeaveLearner } from './attendance-leave';
import { MarkingError, requireDate } from './attendance-marking';

export const HISTORY_PAGE_SIZE = 50;
const MAX_OFFSET = 100_000;
const UNNAMED = 'Your institution';

export interface HistoryCorrection {
  status: 'pending' | 'approved' | 'applied' | 'rejected';
  oldStatus: string | null;
  newStatus: string | null;
  requestedAt: string | null;
  decidedAt: string | null;
  decidedBy: string | null;
}

export interface HistoryRow {
  id: string;
  date: string;
  subject: string;
  startTime: string | null;
  /** null means the register was accepted without a mark for this learner. */
  status: string | null;
  markedBy: string | null;
  leave: 'approved' | 'pending' | null;
  corrections: HistoryCorrection[];
}

// Many accounts carry no name; the staff tables do.
const STAFF_TABLES = ['organization_staff', 'college_lecturers', 'school_educators'];
const fullName = (first: unknown, last: unknown) => `${first ?? ''} ${last ?? ''}`.trim();

/** Names of staff as a learner may see them: the name only, never the email or the id. */
export async function staffNames(db: SupabaseClient, ids: Array<string | null | undefined>): Promise<Record<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => typeof id === 'string' && id !== ''))];
  if (wanted.length === 0) return {};
  const { data, error } = await db.from('users').select('id, firstName, lastName').in('id', wanted);
  if (error) throw error;
  const names: Record<string, string> = {};
  for (const u of (data ?? []) as Array<Record<string, any>>) {
    const name = fullName(u.firstName, u.lastName);
    if (name) names[u.id] = name;
  }
  for (const table of STAFF_TABLES) {
    const missing = wanted.filter(id => !names[id]);
    if (missing.length === 0) break;
    // Bulk-imported lecturers keep their name in metadata, with empty name columns.
    const columns = table === 'college_lecturers' ? 'user_id, first_name, last_name, metadata' : 'user_id, first_name, last_name';
    const staff = await db.from(table).select(columns).in('user_id', missing);
    if (staff.error) throw staff.error;
    for (const s of (staff.data ?? []) as unknown as Array<Record<string, any>>) {
      const name = fullName(s.first_name, s.last_name) || fullName(s.metadata?.first_name, s.metadata?.last_name);
      if (name) names[s.user_id] = name;
    }
  }
  return names;
}

function optionalDate(value: unknown, label: string): string | null {
  return value === undefined || value === null || value === '' ? null : requireDate(value, label);
}

function pageOffset(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_OFFSET) {
    throw new MarkingError(400, 'VALIDATION_ERROR', 'offset must be a whole number');
  }
  return value;
}

const one = <T>(value: T | T[] | null | undefined): T | null => (Array.isArray(value) ? value[0] ?? null : value ?? null);

async function loadRecords(db: SupabaseClient, learner: LeaveLearner, from: string | null, to: string | null, offset: number) {
  const school = learner.column === 'school_id';
  let query: any = school
    ? db.from('attendance_records')
      .select('id, date, status, marked_by, attendance_registers(state), timetable_slots(subject_name, start_time)')
      .eq('learner_id', learner.id)
      .is('assessment_id', null)
      // A mark with a register counts only once that register is accepted; older marks have no register at all.
      .in('attendance_registers.state', ACCEPTED_STATES)
      .or('register_id.is.null,attendance_registers.not.is.null')
    : db.from('college_attendance_records')
      .select('id, date, status, marked_by, subject_name, college_attendance_sessions!inner(state, start_time)')
      .eq('learner_id', learner.id)
      .in('college_attendance_sessions.state', ACCEPTED_STATES);
  if (from) query = query.gte('date', from);
  if (to) query = query.lte('date', to);
  // One extra row tells whether there is a next page.
  const { data, error } = await query
    .order('date', { ascending: false }).order('id', { ascending: false })
    .range(offset, offset + HISTORY_PAGE_SIZE);
  if (error) throw error;
  return (data ?? []) as Array<Record<string, any>>;
}

export async function listLearnerAttendance(db: SupabaseClient, learner: LeaveLearner, params: Record<string, unknown>) {
  const from = optionalDate(params.fromDate, 'fromDate');
  const to = optionalDate(params.toDate, 'toDate');
  if (from && to && to < from) throw new MarkingError(400, 'VALIDATION_ERROR', 'The last date cannot be before the first date');
  const offset = pageOffset(params.offset);

  const found = await loadRecords(db, learner, from, to, offset);
  const records = found.slice(0, HISTORY_PAGE_SIZE);
  const hasMore = found.length > HISTORY_PAGE_SIZE;
  if (records.length === 0) return { records: [] as HistoryRow[], hasMore };

  const school = learner.column === 'school_id';
  const column = school ? 'school_record_id' : 'college_record_id';
  // The reason is deliberately not selected: staff may write internal notes there.
  const corrections = await db.from('attendance_corrections')
    .select(`${column}, status, old_status, new_status, requested_at, decided_at, approver_id`)
    .in(column, records.map(r => r.id)).order('requested_at', { ascending: false });
  if (corrections.error) throw corrections.error;
  const correctionRows = (corrections.data ?? []) as unknown as Array<Record<string, any>>;

  const days = records.map(r => String(r.date).slice(0, 10));
  const oldest = days.reduce((a, b) => (b < a ? b : a));
  const newest = days.reduce((a, b) => (b > a ? b : a));
  const leave = await db.from('attendance_leave_requests')
    .select('from_date, to_date, status')
    .eq('learner_id', learner.id).in('status', ['pending', 'approved'])
    .lte('from_date', newest).gte('to_date', oldest);
  if (leave.error) throw leave.error;
  const leaveRows = (leave.data ?? []) as Array<{ from_date: string; to_date: string; status: 'pending' | 'approved' }>;

  const names = await staffNames(db, [...records.map(r => r.marked_by), ...correctionRows.map(c => c.approver_id)]);

  const rows: HistoryRow[] = records.map((record, index) => {
    const day = days[index];
    const covering = leaveRows.filter(l => l.from_date <= day && l.to_date >= day);
    const slot = one<Record<string, any>>(school ? record.timetable_slots : record.college_attendance_sessions);
    const subject = school ? slot?.subject_name || 'Daily attendance' : record.subject_name || 'Class session';
    return {
      id: record.id,
      date: day,
      subject,
      startTime: slot?.start_time ?? null,
      status: record.status || null,
      markedBy: record.marked_by ? names[record.marked_by] ?? UNNAMED : null,
      leave: covering.some(l => l.status === 'approved') ? 'approved' : covering.length > 0 ? 'pending' : null,
      corrections: correctionRows.filter(c => c[column] === record.id).map(c => ({
        status: c.status,
        oldStatus: c.old_status ?? null,
        newStatus: c.new_status ?? null,
        requestedAt: c.requested_at ?? null,
        decidedAt: c.decided_at ?? null,
        decidedBy: c.approver_id ? names[c.approver_id] ?? UNNAMED : null,
      })),
    };
  });
  return { records: rows, hasMore };
}
