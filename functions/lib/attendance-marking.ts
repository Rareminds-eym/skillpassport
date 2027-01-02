/**
 * Attendance marking (PRD v1.2 FR-02, FR-03, FR-06, FR-07): who may mark, the roster the server expects,
 * and the calls to the M4 database functions. Identity always comes from the verified token.
 * Scope today: period registers (school) and legacy college sessions. Daily and AM/PM marking waits for the
 * answer on who the assigned teacher is (open question Q18). The roster for schools is the learner's current
 * class (open question Q9: no dated roster exists yet).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { apiError } from './response';

export class MarkingError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

/** HTTP status for each code the database functions raise as "CODE: text". */
const CODE_STATUS: Record<string, number> = {
  VALIDATION_ERROR: 400,
  FORBIDDEN: 403,
  SELF_APPROVAL: 403,
  NOT_FOUND: 404,
  INVALID_STATE: 409,
  ALREADY_SUBMITTED: 409,
  REGISTER_LOCKED: 409,
  DUPLICATE_REGISTER: 409,
  INCOMPLETE_ROSTER: 422,
  FUTURE_DATE: 422,
  POLICY_AMBIGUOUS: 409,
};

export function parseAttendanceDbError(error: unknown): { status: number; code: string; message: string } | null {
  const text = typeof (error as { message?: unknown })?.message === 'string' ? (error as { message: string }).message : '';
  const match = /^([A-Z_]+): ([\s\S]*)$/.exec(text);
  if (!match || !(match[1] in CODE_STATUS)) return null;
  return { status: CODE_STATUS[match[1]], code: match[1], message: match[2] };
}

/** Response for a marking failure, or null when the error is something else (the caller then uses apiDbError). */
export function markingErrorResponse(error: unknown, request: Request, startTime: number): Response | null {
  if (error instanceof MarkingError) return apiError(error.status, error.code, error.message, request, { startTime });
  const mapped = parseAttendanceDbError(error);
  return mapped ? apiError(mapped.status, mapped.code, mapped.message, request, { startTime }) : null;
}

/** Calls a database function. A rule failure becomes a MarkingError; any other failure is thrown as it is. */
export async function callAttendanceRpc<T = any>(db: SupabaseClient, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(name, args);
  if (error) {
    const mapped = parseAttendanceDbError(error);
    if (mapped) throw new MarkingError(mapped.status, mapped.code, mapped.message);
    throw error;
  }
  return data as T;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_MARKS = 2000;
// HH:MM or HH:MM:SS, as the time inputs and the database send it.
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?$/;

function requireTime(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !TIME_RE.test(value)) throw new MarkingError(400, 'VALIDATION_ERROR', 'timeIn must be a time such as 09:30');
  return value;
}

export function requireUuid(value: unknown, label: string): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) throw new MarkingError(400, 'VALIDATION_ERROR', `${label} must be a valid id`);
  return value;
}

export function requireDate(value: unknown, label = 'selectedDate'): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new MarkingError(400, 'VALIDATION_ERROR', `${label} must be YYYY-MM-DD`);
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new MarkingError(400, 'VALIDATION_ERROR', `${label} must be a real date`);
  }
  return value;
}

export interface Mark {
  learner_id: string;
  status: string | null;
  time_in: string | null;
  remarks: string | null;
}

/** Accepts the old snake_case rows the screens send and the camelCase rows of the new contract. Extra fields are dropped. */
export function normalizeMarks(records: unknown): Mark[] {
  if (!Array.isArray(records) || records.length === 0) throw new MarkingError(400, 'VALIDATION_ERROR', 'records must be a non-empty list');
  if (records.length > MAX_MARKS) throw new MarkingError(400, 'VALIDATION_ERROR', 'too many records');
  return records.map((row: any) => {
    if (!row || typeof row !== 'object') throw new MarkingError(400, 'VALIDATION_ERROR', 'each record must be an object');
    const status = row.status ?? null;
    return {
      learner_id: requireUuid(row.learnerId ?? row.learner_id, 'learnerId'),
      status: typeof status === 'string' ? status : null,
      time_in: requireTime(row.timeIn ?? row.time_in),
      remarks: typeof row.remarks === 'string' ? row.remarks : null,
    };
  });
}

export interface RosterLearner { id: string; name: string; roll_number: string }

export async function getSchoolRoster(db: SupabaseClient, classId: string): Promise<RosterLearner[]> {
  const { data, error } = await db.from('learners').select('id, name, roll_number')
    .eq('school_class_id', classId).eq('is_deleted', false).order('roll_number');
  if (error) throw error;
  return (data ?? []).map((row: any) => ({ id: row.id, name: row.name ?? '', roll_number: row.roll_number ?? '' }));
}

/** Learners of the session's program, semester and section, minus learners whose enrollment ended before the session date. */
export async function getCollegeRoster(db: SupabaseClient, session: Record<string, any>): Promise<RosterLearner[]> {
  let programId: string | null = session.program_id ?? null;
  if (!programId) {
    if (!session.program_name) throw new MarkingError(400, 'VALIDATION_ERROR', 'The session has no program');
    // Program names repeat across colleges, so only this college's programs are searched.
    const { data, error } = await db.from('programs').select('id, departments!inner(college_id)')
      .eq('name', session.program_name).eq('departments.college_id', session.college_id).limit(2);
    if (error) throw error;
    if (!data?.length) throw new MarkingError(404, 'NOT_FOUND', 'Program not found for this session');
    if (data.length > 1) throw new MarkingError(409, 'CONFLICT', `More than one program is named '${session.program_name}'. Create the session again from Program & Sections.`);
    programId = data[0].id;
  }
  const { data, error } = await db.from('learners').select('id, name, roll_number')
    .eq('is_deleted', false).eq('program_id', programId).eq('semester', session.semester).eq('section', session.section)
    .order('roll_number');
  if (error) throw error;
  const learners = data ?? [];
  if (learners.length === 0) return [];

  const ended = await db.from('learner_enrollments').select('learner_id, enrollment_end_date')
    .in('learner_id', learners.map((l: any) => l.id)).eq('program_id', programId).eq('semester', session.semester)
    .not('enrollment_end_date', 'is', null).lt('enrollment_end_date', session.date);
  if (ended.error) throw ended.error;
  const endedIds = new Set((ended.data ?? []).map((row: any) => row.learner_id));
  return learners.filter((l: any) => !endedIds.has(l.id))
    .map((l: any) => ({ id: l.id, name: l.name ?? '', roll_number: l.roll_number ?? '' }));
}

/** Rows for submit_college_session: learner names come from the server roster, never from the request. */
export function buildCollegeRecords(marks: Mark[], roster: RosterLearner[]) {
  const byId = new Map(roster.map(l => [l.id, l]));
  return marks.map(mark => ({
    learner_id: mark.learner_id,
    learner_name: byId.get(mark.learner_id)?.name ?? '',
    roll_number: byId.get(mark.learner_id)?.roll_number ?? '',
    status: mark.status,
    time_in: mark.time_in,
    remarks: mark.remarks,
  }));
}

function assignmentCoversDate(row: { valid_from: string | null; valid_to: string | null }, date: string): boolean {
  return (row.valid_from === null || row.valid_from <= date) && (row.valid_to === null || row.valid_to >= date);
}

export interface SchoolTarget {
  kind: 'school';
  registerId: string;
  schoolId: string;
  classId: string;
  slotId: string;
  date: string;
  educatorId: string;
}

/**
 * Checks that the caller may work with a timetable slot on a date: they are a school educator, the slot's class
 * belongs to their school, and they are the slot's educator or hold an assignment to the class that covers the date.
 * Nothing the caller sent (school id, educator id) is trusted. Used for marking and for reading marks.
 */
export async function authorizeSchoolSlot(
  db: SupabaseClient, userId: string, slotId: string, date: string,
): Promise<{ educator: { id: string; school_id: string }; slot: { id: string; educator_id: string | null; class_id: string } }> {
  const slotResult = await db.from('timetable_slots').select('id, educator_id, class_id').eq('id', slotId).maybeSingle();
  if (slotResult.error) throw slotResult.error;
  const slot = slotResult.data;
  if (!slot || !slot.class_id) throw new MarkingError(404, 'NOT_FOUND', 'Timetable slot not found');

  const educatorResult = await db.from('school_educators').select('id, school_id').eq('user_id', userId).maybeSingle();
  if (educatorResult.error) throw educatorResult.error;
  const educator = educatorResult.data;
  if (!educator) throw new MarkingError(403, 'FORBIDDEN', 'You are not a school educator');

  const classResult = await db.from('school_classes').select('id, school_id').eq('id', slot.class_id).maybeSingle();
  if (classResult.error) throw classResult.error;
  if (!classResult.data || classResult.data.school_id !== educator.school_id) {
    throw new MarkingError(403, 'FORBIDDEN', 'This class is outside your school');
  }

  let allowed = slot.educator_id === educator.id;
  if (!allowed) {
    const assignments = await db.from('school_educator_class_assignments').select('valid_from, valid_to')
      .eq('educator_id', educator.id).eq('class_id', slot.class_id);
    if (assignments.error) throw assignments.error;
    allowed = (assignments.data ?? []).some(row => assignmentCoversDate(row as any, date));
  }
  if (!allowed) throw new MarkingError(403, 'FORBIDDEN', 'You are not assigned to this register');
  return { educator, slot: slot as { id: string; educator_id: string | null; class_id: string } };
}

/**
 * Finds or creates the period register for a timetable slot and date, after checking the caller may mark it:
 * the slot's educator, or an assignment to the class that is valid on that date (PRD FR-06).
 * A register that already exists must be a period register.
 */
export async function resolveSchoolPeriodTarget(
  db: SupabaseClient, userId: string, params: Record<string, any>,
): Promise<SchoolTarget> {
  let slotId: string;
  let date: string;
  let existingRegister: Record<string, any> | null = null;

  if (params.registerId !== undefined && params.registerId !== null) {
    const registerId = requireUuid(params.registerId, 'registerId');
    const { data, error } = await db.from('attendance_registers').select('*').eq('id', registerId).maybeSingle();
    if (error) throw error;
    if (!data) throw new MarkingError(404, 'NOT_FOUND', 'Register not found');
    if (data.attendance_unit !== 'period') {
      throw new MarkingError(403, 'FORBIDDEN', 'Daily and AM/PM marking is not enabled yet');
    }
    existingRegister = data;
    slotId = data.slot_id;
    date = data.register_date;
  } else {
    slotId = requireUuid(params.slotId, 'slotId');
    date = requireDate(params.selectedDate);
  }

  const { educator, slot } = await authorizeSchoolSlot(db, userId, slotId, date);

  let registerId: string | undefined = existingRegister?.id;
  if (existingRegister && (existingRegister.class_id !== slot.class_id || existingRegister.school_id !== educator.school_id)) {
    throw new MarkingError(403, 'FORBIDDEN', 'This register is outside your assignment');
  }
  if (!registerId) {
    const found = await db.from('attendance_registers').select('id')
      .eq('class_id', slot.class_id).eq('slot_id', slot.id).eq('register_date', date).eq('attendance_unit', 'period').maybeSingle();
    if (found.error) throw found.error;
    registerId = found.data?.id;
  }
  if (!registerId) {
    // The approved institution policy for that date, or null when there is none (marking still works).
    const policyId = await callAttendanceRpc<string | null>(db, 'resolve_attendance_policy', {
      p_kind: 'school', p_institution_id: educator.school_id, p_date: date,
    });
    const args = {
      p_school_id: educator.school_id, p_class_id: slot.class_id, p_unit: 'period', p_slot_id: slot.id,
      p_part: null, p_date: date, p_assigned_educator_id: slot.educator_id ?? educator.id, p_policy_id: policyId ?? null,
    };
    try {
      registerId = await callAttendanceRpc<string>(db, 'create_school_register', args);
    } catch (error) {
      // Another request created it first: use that register.
      if (!(error instanceof MarkingError) || error.code !== 'DUPLICATE_REGISTER') throw error;
      const again = await db.from('attendance_registers').select('id')
        .eq('class_id', slot.class_id).eq('slot_id', slot.id).eq('register_date', date).eq('attendance_unit', 'period').maybeSingle();
      if (again.error) throw again.error;
      if (!again.data) throw error;
      registerId = again.data.id;
    }
  }
  return { kind: 'school', registerId: registerId!, schoolId: educator.school_id, classId: slot.class_id, slotId: slot.id, date, educatorId: educator.id };
}

export interface CollegeTarget {
  kind: 'college';
  session: Record<string, any>;
  lecturerId: string;
}

/** The session must be a regular college session taught by the caller, in the caller's college. */
export async function resolveCollegeTarget(db: SupabaseClient, userId: string, sessionIdInput: unknown): Promise<CollegeTarget> {
  const sessionId = requireUuid(sessionIdInput, 'sessionId');
  const sessionResult = await db.from('college_attendance_sessions').select('*').eq('id', sessionId).maybeSingle();
  if (sessionResult.error) throw sessionResult.error;
  const session = sessionResult.data;
  if (!session) throw new MarkingError(404, 'NOT_FOUND', 'Session not found');

  const lecturerResult = await db.from('college_lecturers').select('id, collegeId').eq('user_id', userId).maybeSingle();
  if (lecturerResult.error) throw lecturerResult.error;
  const lecturer = lecturerResult.data;
  if (!lecturer) throw new MarkingError(403, 'FORBIDDEN', 'You are not a college educator');
  if (session.instructor_source !== 'legacy_college' || session.college_id !== lecturer.collegeId || session.faculty_id !== lecturer.id) {
    throw new MarkingError(403, 'FORBIDDEN', 'You are not assigned to this session');
  }
  return { kind: 'college', session, lecturerId: lecturer.id };
}
