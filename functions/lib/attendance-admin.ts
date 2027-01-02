/**
 * Attendance admin actions (PRD v1.2 FR-02, FR-06, FR-07, FR-10): cancel a register, lock a register,
 * ask for and decide corrections, ask for, decide and withdraw learner leave.
 * Shared by /api/college-admin/attendance-admin and /api/school-admin/attendance-admin so the feature gate
 * (admin-gate.ts) covers both. Identity and institution come from the verified token, never from the body.
 *
 * The database functions (M4) own the state rules and the "someone else must decide" rule. This file adds what
 * the functions do not know: which institution a row belongs to, who may withdraw, and input checks.
 *
 * Known limits (not hidden):
 *  - A request is checked (state, current value) and then inserted in a second call. A register could change in
 *    between; the decide function re-checks the record value and the register state, so a stale request cannot be applied.
 *  - Lock is allowed for any admin of the institution. The policy lock deadline (lock_rules) is not approved yet.
 *  - Applying an approved leave to attendance units waits for open question Q3; approval only records the decision.
 */
import type { AuthenticatedPagesContext as AuthenticatedContext } from './types';
import { getContextUser } from './auth';
import { apiDbError, apiError, apiSuccess } from './response';
import { getServiceClient } from './supabase';
import { AdminGateError, resolveAdminOrganizationId } from './admin-gate';
import { isRealDate, tokenOrgId } from './attendance-policy';
import { callAttendanceRpc, markingErrorResponse, MarkingError, requireUuid } from './attendance-marking';
import { createCorrectionRequest, optionalText, requiredText } from './attendance-corrections';
import { leaveDayCount, leaveInsertFailure, LEAVE_MAX_DAYS } from './attendance-leave';
import { staffNames } from './attendance-history';

export type AdminInstitution = 'college' | 'school';

const LIST_LIMIT = 200;
const REGISTER_LIST_LIMIT = 1000;
// One leave can cover up to 31 days with several classes a day; more rows than this are cut off and flagged.
const LEAVE_MARKS_LIMIT = 400;

/** What an admin sees for a college session. Facts only (PRD 8.3: overdue is a derived state, never an absent mark). */
export type RegisterCompletion = 'overdue' | 'pending' | 'submitted' | 'cancelled';

/**
 * Derives the completion state of a session from its stored state and date.
 * - cancelled: cancelled.
 * - submitted: submitted, locked or revised (accepted attendance exists).
 * - overdue: still scheduled/open/draft and the day has already passed.
 * - pending: still scheduled/open/draft and the day is today or later.
 */
export function registerCompletion(state: string, date: string, today: string): RegisterCompletion {
  if (state === 'cancelled') return 'cancelled';
  if (state === 'submitted' || state === 'locked' || state === 'revised') return 'submitted';
  return date < today ? 'overdue' : 'pending';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Who asked and who decided, by name. The email is used only when no record holds a name, so the person stays identifiable. */
async function peopleNames(db: ReturnType<typeof getServiceClient>, userIds: string[]): Promise<Record<string, string>> {
  const names = await staffNames(db, userIds);
  const unnamed = userIds.filter(id => !names[id]);
  if (unnamed.length === 0) return names;
  const users = await db.from('users').select('id, email').in('id', unnamed);
  if (users.error) throw users.error;
  for (const u of (users.data ?? []) as Array<Record<string, any>>) names[u.id] = u.email || 'Unknown';
  return names;
}

function requireDecision(value: unknown): 'approve' | 'reject' {
  if (value !== 'approve' && value !== 'reject') throw new MarkingError(400, 'VALIDATION_ERROR', 'decision must be approve or reject');
  return value;
}

export async function handleAttendanceAdminRequest(context: AuthenticatedContext, type: AdminInstitution): Promise<Response> {
  const startTime = Date.now();
  const request = context.request;
  const user = getContextUser(context as any);
  // The routes check this too. Repeated here so the handler is safe whoever calls it.
  if (!(user as { roles?: readonly string[] }).roles?.includes(`${type}_admin`)) {
    return apiError(403, 'FORBIDDEN', 'Institution admin access required', request, { startTime });
  }

  let body: Record<string, any>;
  try {
    body = await request.json() as Record<string, any>;
  } catch {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON body', request, { startTime });
  }
  if (!isPlainObject(body)) return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON body', request, { startTime });
  const { action, ...params } = body;
  if (!action || typeof action !== 'string') return apiError(400, 'VALIDATION_ERROR', 'Missing action parameter', request, { startTime });

  const db = getServiceClient(context.env as any);
  const column = type === 'college' ? 'college_id' : 'school_id';
  const kind = type; // the register kind the database functions expect: 'school' or 'college'
  const registerTable = type === 'college' ? 'college_attendance_sessions' : 'attendance_registers';
  const recordTable = type === 'college' ? 'college_attendance_records' : 'attendance_records';
  const recordColumn = type === 'college' ? 'college_record_id' : 'school_record_id';
  const notFound = (what: string) => new MarkingError(404, 'NOT_FOUND', `${what} not found`);

  try {
    let orgId: string | null;
    try {
      orgId = await resolveAdminOrganizationId(db, user.id, type, tokenOrgId(user as { org_id?: string }));
    } catch (error) {
      if (error instanceof AdminGateError) return apiError(403, 'FORBIDDEN', 'Unable to verify your institution', request, { startTime });
      throw error;
    }
    if (!orgId) return apiError(403, 'FORBIDDEN', 'Unable to verify your institution', request, { startTime });

    /** A register (school) or session (college) of the caller's institution; anything else is "not found". */
    const loadRegister = async (idInput: unknown) => {
      const id = requireUuid(idInput, 'registerId');
      const { data, error } = await db.from(registerTable).select('id, state').eq('id', id).eq(column, orgId).maybeSingle();
      if (error) throw error;
      if (!data) throw notFound('Register');
      return data as { id: string; state: string };
    };

    /** An attendance record of the caller's institution, with the state of the register it belongs to. */
    const loadRecord = async (idInput: unknown) => {
      const id = requireUuid(idInput, 'recordId');
      const select = type === 'college' ? 'id, status, decision_code, session_id' : 'id, status, decision_code, register_id';
      const { data, error } = await db.from(recordTable).select(select).eq('id', id).eq(column, orgId).maybeSingle();
      if (error) throw error;
      if (!data) throw notFound('Attendance record');
      const row = data as Record<string, any>;
      const registerId: string | null = (type === 'college' ? row.session_id : row.register_id) ?? null;
      let registerState: string | null = null;
      if (registerId) {
        const reg = await db.from(registerTable).select('state').eq('id', registerId).maybeSingle();
        if (reg.error) throw reg.error;
        registerState = (reg.data as { state: string } | null)?.state ?? null;
      }
      return { id: row.id as string, status: (row.status ?? null) as string | null, decision: (row.decision_code ?? null) as string | null, registerId, registerState };
    };

    /** A correction whose record belongs to the caller's institution. */
    const loadCorrection = async (idInput: unknown) => {
      const id = requireUuid(idInput, 'correctionId');
      const { data, error } = await db.from('attendance_corrections').select('*').eq('id', id).maybeSingle();
      if (error) throw error;
      const row = data as Record<string, any> | null;
      const recordId = row?.[recordColumn];
      if (!row || !recordId) throw notFound('Correction');
      const rec = await db.from(recordTable).select('id').eq('id', recordId).eq(column, orgId).maybeSingle();
      if (rec.error) throw rec.error;
      if (!rec.data) throw notFound('Correction');
      return row;
    };

    const loadLeave = async (idInput: unknown) => {
      const id = requireUuid(idInput, 'leaveId');
      const { data, error } = await db.from('attendance_leave_requests').select('*').eq('id', id).eq(column, orgId).maybeSingle();
      if (error) throw error;
      if (!data) throw notFound('Leave request');
      return data as Record<string, any>;
    };

    switch (action) {
      // ----- Cancel and lock (PRD 8.3) -----
      case 'cancel-register': {
        const reg = await loadRegister(params.registerId);
        const reason = requiredText(params.reason, 'reason', 500);
        let result: Record<string, unknown>;
        try {
          result = await callAttendanceRpc(db, 'cancel_register', { p_kind: kind, p_id: reg.id, p_actor: user.id, p_reason: reason });
        } catch (error) {
          // The database refuses to cancel one session of a combined class on its own.
          if (!/belongs to a combined class/.test((error as { message?: string }).message ?? '')) throw error;
          throw new MarkingError(409, 'COMBINED_CLASS', 'This session belongs to a combined class, so it cannot be cancelled on its own. Cancel the combined class as a group.');
        }
        return apiSuccess({ registerId: reg.id, ...result }, request, { startTime });
      }

      case 'lock-register': {
        const reg = await loadRegister(params.registerId);
        const result = await callAttendanceRpc(db, 'lock_register', { p_kind: kind, p_id: reg.id, p_actor: user.id });
        return apiSuccess({ registerId: reg.id, ...result }, request, { startTime });
      }

      // ----- Register list for the operational review screen (PRD section 12, 8.1, 8.3) -----
      case 'list-attendance-registers': {
        // Colleges only for now. School registers are created when a teacher opens them, so a list of
        // "expected but never opened" registers needs register generation (holidays source, dated roster), which is not built.
        if (type !== 'college') throw new MarkingError(400, 'VALIDATION_ERROR', 'The register list is only available for colleges');
        const given = (value: unknown) => value !== undefined && value !== null && value !== ''; // empty means no date filter
        if (given(params.fromDate) && !isRealDate(params.fromDate)) throw new MarkingError(400, 'VALIDATION_ERROR', 'fromDate must be a real date (YYYY-MM-DD)');
        if (given(params.toDate) && !isRealDate(params.toDate)) throw new MarkingError(400, 'VALIDATION_ERROR', 'toDate must be a real date (YYYY-MM-DD)');

        const today = await callAttendanceRpc<string>(db, 'attendance_local_today', { p_policy_id: null });
        let query = db.from(registerTable)
          .select('id, date, start_time, end_time, subject_name, faculty_name, department_name, program_name, semester, section, room_number, total_learners, state, cancelled_reason, locked_at')
          .eq(column, orgId);
        if (params.fromDate) query = query.gte('date', params.fromDate);
        if (params.toDate) query = query.lte('date', params.toDate);
        const { data, error } = await query.order('date', { ascending: false }).order('start_time', { ascending: false }).limit(REGISTER_LIST_LIMIT + 1);
        if (error) throw error;
        const rows = (data ?? []) as Array<Record<string, any>>;
        const truncated = rows.length > REGISTER_LIST_LIMIT;
        const registers = rows.slice(0, REGISTER_LIST_LIMIT).map(row => ({
          ...row, completion: registerCompletion(String(row.state), String(row.date).slice(0, 10), today),
        }));
        return apiSuccess({ registers, today, truncated }, request, { startTime });
      }

      // ----- Corrections (PRD 8.3, FR-10) -----
      case 'list-attendance-corrections': {
        const embed = type === 'college'
          ? 'college_attendance_records!inner(college_id, learner_id, learner_name, date, subject_name)'
          : 'attendance_records!inner(school_id, learner_id, date)';
        const embedTable = type === 'college' ? 'college_attendance_records' : 'attendance_records';
        let query = db.from('attendance_corrections').select(`*, ${embed}`).eq(`${embedTable}.${column}`, orgId);
        if (typeof params.state === 'string' && params.state) query = query.eq('status', params.state);
        const { data, error } = await query.order('requested_at', { ascending: false }).limit(LIST_LIMIT);
        if (error) throw error;
        const corrections = (data ?? []) as Array<Record<string, any>>;
        // School records carry no learner name, so it is added here; learners are limited to the caller's school.
        if (type === 'school') {
          const ids = [...new Set(corrections.map(row => row.attendance_records?.learner_id).filter((id): id is string => typeof id === 'string'))];
          if (ids.length > 0) {
            const found = await db.from('learners').select('id, name').in('id', ids).eq(column, orgId);
            if (found.error) throw found.error;
            const names = new Map(((found.data ?? []) as Array<Record<string, any>>).map(l => [l.id, l.name]));
            for (const row of corrections) {
              if (row.attendance_records) row.attendance_records = { ...row.attendance_records, learner_name: names.get(row.attendance_records.learner_id) || null };
            }
          }
        }
        // Names for the people in the list (who asked, who decided). Ids only come from these rows.
        const userIds = [...new Set(corrections.flatMap(row => [row.requested_by, row.approver_id]).filter((id): id is string => typeof id === 'string'))];
        const people = await peopleNames(db, userIds);
        return apiSuccess({ corrections, people }, request, { startTime });
      }

      case 'request-attendance-correction': {
        const record = await loadRecord(params.recordId);
        const correction = await createCorrectionRequest(db, recordColumn, record, params, user.id);
        return apiSuccess({ correction }, request, { startTime });
      }

      case 'decide-attendance-correction': {
        const correction = await loadCorrection(params.correctionId);
        const decision = requireDecision(params.decision);
        const result = await callAttendanceRpc(db, 'decide_correction', { p_correction_id: correction.id, p_decision: decision, p_actor: user.id });
        return apiSuccess({ correction: result }, request, { startTime });
      }

      // ----- Learner leave (PRD 7.3, FR-10) -----
      case 'list-attendance-leave': {
        let query = db.from('attendance_leave_requests').select('*').eq(column, orgId);
        if (typeof params.state === 'string' && params.state) query = query.eq('status', params.state);
        if (params.learnerId !== undefined && params.learnerId !== null) query = query.eq('learner_id', requireUuid(params.learnerId, 'learnerId'));
        const { data, error } = await query.order('created_at', { ascending: false }).limit(LIST_LIMIT);
        if (error) throw error;
        const leave = (data ?? []) as Array<Record<string, any>>;
        // Names for the screen. Ids only come from these rows; learners are limited to the caller's institution.
        const learners: Record<string, { name: string; rollNumber: string | null }> = {};
        const people: Record<string, string> = {};
        const learnerIds = [...new Set(leave.map(row => row.learner_id).filter((id): id is string => typeof id === 'string'))];
        if (learnerIds.length > 0) {
          const found = await db.from('learners').select('id, name, roll_number').in('id', learnerIds).eq(column, orgId);
          if (found.error) throw found.error;
          for (const l of (found.data ?? []) as Array<Record<string, any>>) {
            learners[l.id] = { name: l.name || 'Unknown', rollNumber: l.roll_number ?? null };
          }
        }
        const userIds = [...new Set(leave.flatMap(row => [row.requested_by, row.approver_id]).filter((id): id is string => typeof id === 'string'))];
        Object.assign(people, await peopleNames(db, userIds));
        return apiSuccess({ leave, people, learners }, request, { startTime });
      }

      // What was marked for the learner on the days of a leave request (PRD 9.1: show conflicting accepted marks).
      // Facts only: the marks as they are today. No percentage, no credit, nothing is written.
      case 'list-leave-attendance': {
        const leave = await loadLeave(params.leaveId);
        // School attendance is one row a day (or one for an exam) with no subject.
        const { data, error } = await db.from(recordTable)
          .select(type === 'college' ? 'id, date, subject_name, status' : 'id, date, status, assessment_id')
          .eq('learner_id', leave.learner_id).eq(column, orgId)
          .gte('date', leave.from_date).lte('date', leave.to_date)
          .order('date', { ascending: true }).limit(LEAVE_MARKS_LIMIT + 1);
        if (error) throw error;
        const rows = (data ?? []) as unknown as Array<{ id: string; date: string; subject_name?: string | null; status: string | null; assessment_id?: string | null }>;
        const truncated = rows.length > LEAVE_MARKS_LIMIT;
        const marks = rows.slice(0, LEAVE_MARKS_LIMIT).map(row => {
          const status = row.status === 'present' || row.status === 'absent' || row.status === 'late' || row.status === 'excused' ? row.status : null; // empty = not marked yet
          // A learner marked present or late on a day of leave is a clash the admin should look at.
          const subject = type === 'college' ? row.subject_name ?? null : row.assessment_id ? 'Exam attendance' : 'Daily attendance';
          return { id: row.id, date: row.date, subject_name: subject, status, clash: status === 'present' || status === 'late' };
        });
        return apiSuccess({ leave: { id: leave.id, from_date: leave.from_date, to_date: leave.to_date }, marks, truncated }, request, { startTime });
      }

      case 'request-attendance-leave': {
        const learnerId = requireUuid(params.learnerId, 'learnerId');
        if (!isRealDate(params.fromDate) || !isRealDate(params.toDate)) throw new MarkingError(400, 'VALIDATION_ERROR', 'fromDate and toDate must be real dates (YYYY-MM-DD)');
        if (params.toDate < params.fromDate) throw new MarkingError(400, 'VALIDATION_ERROR', 'toDate cannot be before fromDate');
        if (leaveDayCount(params.fromDate, params.toDate) > LEAVE_MAX_DAYS) {
          throw new MarkingError(400, 'VALIDATION_ERROR', `One request can cover at most ${LEAVE_MAX_DAYS} days. Send more than one request.`);
        }
        const reason = optionalText(params.reason, 'reason', 1000);
        const evidenceRef = optionalText(params.evidenceRef, 'evidenceRef', 500);
        const learner = await db.from('learners').select('id').eq('id', learnerId).eq(column, orgId).maybeSingle();
        if (learner.error) throw learner.error;
        if (!learner.data) throw notFound('Learner');

        const { data, error } = await db.from('attendance_leave_requests').insert({
          [column]: orgId, learner_id: learnerId, requested_by: user.id,
          from_date: params.fromDate, to_date: params.toDate, reason, evidence_ref: evidenceRef,
        }).select().single();
        // The database refuses two live requests (waiting or approved) that share a day for one learner.
        if (error) throw leaveInsertFailure(error);
        return apiSuccess({ leave: data }, request, { startTime });
      }

      case 'decide-attendance-leave': {
        const leave = await loadLeave(params.leaveId);
        const decision = requireDecision(params.decision);
        const decisionCode = optionalText(params.decisionCode, 'decisionCode', 50);
        const result = await callAttendanceRpc(db, 'decide_leave', {
          p_leave_id: leave.id, p_decision: decision, p_decision_code: decisionCode, p_actor: user.id,
        });
        return apiSuccess({ leave: result }, request, { startTime });
      }

      case 'withdraw-attendance-leave': {
        const leave = await loadLeave(params.leaveId);
        if (leave.requested_by !== user.id) throw new MarkingError(403, 'FORBIDDEN', 'Only the person who made the request can withdraw it');
        const { data, error } = await db.from('attendance_leave_requests')
          .update({ status: 'withdrawn', withdrawn_at: new Date().toISOString(), withdrawn_by: user.id })
          .eq('id', leave.id).eq(column, orgId).eq('status', 'pending')
          .select().maybeSingle();
        if (error) throw error;
        if (!data) throw new MarkingError(409, 'INVALID_STATE', 'Only a pending leave request can be withdrawn');
        return apiSuccess({ leave: data }, request, { startTime });
      }

      default:
        return apiError(400, 'VALIDATION_ERROR', `Unknown action: ${action}`, request, { startTime });
    }
  } catch (error: any) {
    const mapped = markingErrorResponse(error, request, startTime);
    if (mapped) return mapped;
    console.error(`[attendance-admin] action=${action}:`, error?.message || error);
    return apiDbError(error, request, { startTime });
  }
}
