/* eslint-disable @typescript-eslint/no-explicit-any */
import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../lib/types';
import { withAuth, getContextUser } from '../../lib/auth';
import { apiDbError, apiError, apiMethodNotAllowed, apiSuccess } from '../../lib/response';
import { getServiceClient as getUnscopedServiceClient } from '../../lib/supabase';
import { legacyTeachingClient } from '../../lib/legacy-teaching-client';
const getServiceClient = (env: Parameters<typeof getUnscopedServiceClient>[0]) => legacyTeachingClient(getUnscopedServiceClient(env));
import { createLogger } from '../../lib/logger';
import { publishErpNotification } from '../../lib/college-erp-notifications';
import { buildCollegeRecords, callAttendanceRpc, getCollegeRoster, markingErrorResponse, normalizeMarks } from '../../lib/attendance-marking';

const logger = createLogger('college-admin-attendance');
// No minimum percentage is approved yet (D-03, D-04): no low-attendance count or alert until then.
// The screens have the same switch in src/shared/config/attendanceThreshold.ts.
const SHOW_ATTENDANCE_THRESHOLD: boolean = false;

/**
 * Escape special characters in SQL LIKE patterns to prevent injection.
 * Escapes %, _, and \ characters that have special meaning in LIKE queries.
 */
function escapeLikePattern(input: string): string {
  return input.replace(/[%_\\]/g, '\\$&');
}

const IMPORT_STATUSES = ['present', 'absent', 'late', 'excused'];
const MAX_IMPORT_ROWS = 2000;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)(:([0-5]\d))?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** The database keeps attendance history: a session that has started or has marks cannot be deleted (code 55000). */
function sessionDeleteError(error: { code?: string }, request: Request, startTime: number): Response {
  if (error.code !== '55000') return apiDbError(error, request, { startTime });
  return apiError(409, 'CONFLICT', 'Attendance has already started for one or more of these sessions, so they cannot be deleted. Cancel them instead.', request, { startTime });
}

interface ImportRowError { row: number; field?: string; message: string; }

/**
 * Session-first strict validation for bulk attendance import.
 * The session is picked from a list by id (never re-matched by names),
 * so duplicate program names cannot misroute an import.
 * Never writes — the import action reuses this, then calls the atomic RPC.
 */
export async function validateAttendanceImport(supabase: any, body: any, trainingRoster?: any[]): Promise<{
  ok: boolean;
  fatal?: { status: number; code: string; message: string };
  errors: ImportRowError[];
  summary?: { total: number; present: number; absent: number; late: number; excused: number; rosterSize: number };
  session?: any;
  sessionInfo?: { id: string; subject: string; date: string; status: string };
  program?: any;
  recordsJson?: any[];
}> {
  const { college_id, session_id, rows } = body;
  const errors: ImportRowError[] = [];
  const fail = (status: number, code: string, message: string) =>
    ({ ok: false as const, fatal: { status, code, message }, errors });

  if (!college_id || !session_id) {
    return fail(400, 'VALIDATION_ERROR', 'college_id and session_id are required');
  }

  // ── Session by id, scoped to the college ──
  const { data: session, error: sessionError } = await supabase
    .from('college_attendance_sessions')
    .select('*')
    .eq('id', session_id)
    .eq('college_id', college_id)
    .maybeSingle();
  if (sessionError) return fail(503, 'CATALOG_UNAVAILABLE', 'Unable to look up attendance session');
  if (!session) return fail(404, 'NOT_FOUND', 'Attendance session not found');

  // ── Session state: single-write-once, re-upload is never allowed ──
  if (session.locked_at) return fail(409, 'CONFLICT', 'This attendance session is locked');
  if (session.status === 'cancelled') {
    return fail(400, 'VALIDATION_ERROR', 'This session is cancelled — attendance cannot be imported into it');
  }
  if (session.status === 'completed') {
    return fail(409, 'CONFLICT', 'Attendance already marked for this session — re-upload is not allowed');
  }
  {
    let existingQuery = supabase
      .from('college_attendance_records')
      .select('id', { count: 'exact', head: true })
      .eq('session_id', session.id)
      .eq('date', session.date);
    if (trainingRoster) existingQuery = existingQuery.not('status', 'is', null);
    const { count: existingCount, error: existingError } = await existingQuery;
    if (existingError) return fail(503, 'CATALOG_UNAVAILABLE', 'Unable to check existing attendance');
    if ((existingCount || 0) > 0) {
      return fail(409, 'CONFLICT', 'Attendance already exists for this session — re-upload is not allowed');
    }
  }
  if (session.date && DATE_RE.test(String(session.date))) {
    const todayStr = new Date().toISOString().split('T')[0];
    if (String(session.date) > todayStr) {
      return fail(400, 'VALIDATION_ERROR', 'Attendance cannot be marked for a future session date');
    }
  }

  // ── Program: exact id first; legacy name fallback for pre-backfill sessions ──
  let program: any = null;
  if (session.program_id) {
    const { data, error } = await supabase
      .from('programs')
      .select('id, name, code')
      .eq('id', session.program_id)
      .maybeSingle();
    if (error) return fail(503, 'CATALOG_UNAVAILABLE', 'Unable to verify program');
    program = data;
  } else {
    const { data, error } = await supabase
      .from('programs')
      .select('id, name, code')
      .eq('name', session.program_name)
      .limit(2);
    if (error) return fail(503, 'CATALOG_UNAVAILABLE', 'Unable to verify program');
    if (!data || data.length === 0) return fail(404, 'NOT_FOUND', `Program '${session.program_name}' not found`);
    if (data.length > 1) {
      return fail(409, 'CONFLICT', `Multiple programs named '${session.program_name}' exist — recreate this session from Program & Sections so it links exactly, then import`);
    }
    program = data[0];
  }
  if (!program) return fail(404, 'NOT_FOUND', 'Program not found for this session');

  const semesterInt = parseInt(session.semester, 10);
  if (Number.isNaN(semesterInt)) {
    return fail(400, 'VALIDATION_ERROR', 'Session has an invalid semester');
  }

  // ── Retroactive window ──
  {
    const todayStr = new Date().toISOString().split('T')[0];
    const { data: settings } = await supabase
      .from('college_attendance_settings')
      .select('allow_retroactive_marking, retroactive_days_limit')
      .eq('college_id', college_id)
      .maybeSingle();
    if (settings && String(session.date) < todayStr) {
      if (settings.allow_retroactive_marking === false) {
        return fail(400, 'VALIDATION_ERROR', 'Retroactive attendance marking is disabled for this college');
      }
      const limit = settings.retroactive_days_limit;
      if (typeof limit === 'number') {
        const diffDays = Math.floor((Date.parse(`${todayStr}T00:00:00Z`) - Date.parse(`${session.date}T00:00:00Z`)) / 86400000);
        if (diffDays > limit) {
          return fail(400, 'VALIDATION_ERROR', `Attendance can only be marked up to ${limit} day(s) back (this session is ${diffDays} days ago)`);
        }
      }
    }
  }

  // ── Roster ──
  const { data: roster, error: rosterError } = trainingRoster ? { data: trainingRoster, error: null } : await supabase
    .from('learners')
    .select('id, name, roll_number, email')
    .eq('is_deleted', false)
    .eq('program_id', program.id)
    .eq('semester', semesterInt)
    .eq('section', session.section)
    .order('roll_number');
  if (rosterError) return fail(503, 'CATALOG_UNAVAILABLE', 'Unable to load class roster');
  if (!roster || roster.length === 0) {
    return fail(404, 'NOT_FOUND', 'No students enrolled in this session\'s program, semester and section');
  }

  // ── Student-list integrity: records.roll_number is NOT NULL, so a student
  // without a roll number would pass matching (via email) and then crash the
  // RPC with a cryptic 23502. Fail fast with an actionable message instead. ──
  {
    const missing = (roster as any[]).filter((l: any) => !String(l.roll_number || '').trim());
    if (missing.length > 0) {
      const sample = missing.slice(0, 5).map((l: any) => l.name || l.email || l.id).join(', ');
      return fail(
        400, 'VALIDATION_ERROR',
        `${missing.length} student(s) in this class have no roll numbers (e.g. ${sample}) — backfill roll numbers first, then import`,
      );
    }
  }

  // ── File shape ──
  if (!Array.isArray(rows) || rows.length === 0) {
    return fail(400, 'VALIDATION_ERROR', 'The file has no data rows');
  }
  if (rows.length > MAX_IMPORT_ROWS) {
    return fail(400, 'VALIDATION_ERROR', `Too many rows (${rows.length}) — maximum is ${MAX_IMPORT_ROWS}`);
  }

  const byRoll = new Map((roster as any[]).map((l: any) => [String(l.roll_number || '').trim().toLowerCase(), l]));
  const byEmail = new Map((roster as any[]).filter((l: any) => l.email).map((l: any) => [String(l.email).trim().toLowerCase(), l]));
  const seen = new Map<string, number>();
  const matchedIds = new Set<string>();
  const recordsJson: any[] = [];
  let present = 0, absent = 0, late = 0, excused = 0;

  rows.forEach((raw: any, idx: number) => {
    const fileRow = idx + 2; // +1 header, +1 one-indexed
    const roll = String(raw?.roll_number ?? '').trim();
    const email = String(raw?.email ?? '').trim().toLowerCase();
    const status = String(raw?.status ?? '').trim().toLowerCase();
    const timeIn = String(raw?.time_in ?? '').trim();
    const remarks = String(raw?.remarks ?? '').trim();

    if (!roll && !email && !status && !timeIn && !remarks) return; // skip blank lines

    let learner: any = null;
    if (roll) learner = byRoll.get(roll.toLowerCase()) || null;
    if (!learner && email) learner = byEmail.get(email) || null;
    if (!roll && !email) {
      errors.push({ row: fileRow, field: 'roll_number', message: `Row ${fileRow}: roll_number or email is required` });
      return;
    }
    if (!learner) {
      errors.push({ row: fileRow, field: 'roll_number', message: `Row ${fileRow}: '${roll || email}' is not a student of this class` });
      return;
    }
    if (seen.has(learner.id)) {
      errors.push({ row: fileRow, field: 'roll_number', message: `Row ${fileRow}: duplicate of row ${seen.get(learner.id)} ('${roll || email}')` });
      return;
    }
    seen.set(learner.id, fileRow);

    if (!status) {
      errors.push({ row: fileRow, field: 'status', message: `Row ${fileRow}: status is required (present/absent/late/excused)` });
      return;
    }
    if (!IMPORT_STATUSES.includes(status)) {
      errors.push({ row: fileRow, field: 'status', message: `Row ${fileRow}: status must be present, absent, late or excused (got '${raw?.status}')` });
      return;
    }
    if (status === 'late' && !timeIn) {
      errors.push({ row: fileRow, field: 'time_in', message: `Row ${fileRow}: time_in (HH:MM) is required for late` });
      return;
    }
    if (timeIn && !TIME_RE.test(timeIn)) {
      errors.push({ row: fileRow, field: 'time_in', message: `Row ${fileRow}: time_in must be HH:MM (got '${raw?.time_in}')` });
      return;
    }
    if (status === 'excused' && !remarks) {
      errors.push({ row: fileRow, field: 'remarks', message: `Row ${fileRow}: remarks are required for excused` });
      return;
    }

    if (status === 'present') present += 1;
    else if (status === 'absent') absent += 1;
    else if (status === 'late') late += 1;
    else excused += 1;
    matchedIds.add(learner.id);
    recordsJson.push({
      learner_id: learner.id,
      learner_name: learner.name,
      roll_number: learner.roll_number,
      department_name: session.department_name,
      program_name: program.name,
      program_code: program.code || session.program_code || null,
      program_id: program.id,
      semester: semesterInt,
      section: session.section,
      status,
      time_in: timeIn || null,
      time_out: null,
      subject_name: session.subject_name,
      subject_code: session.subject_code || null,
      faculty_id: session.faculty_id,
      faculty_name: session.faculty_name,
      location: session.room_number || null,
      remarks: remarks || null,
      college_id,
    });
  });

  for (const l of roster as any[]) {
    if (!matchedIds.has(l.id)) {
      errors.push({ row: 0, field: 'roll_number', message: `Missing from file: ${l.roll_number || '(no roll)'} — ${l.name || 'Unknown'}` });
    }
  }

  const summary = { total: matchedIds.size, present, absent, late, excused, rosterSize: (roster as any[]).length };
  if (errors.length > 0) {
    return { ok: false as const, errors, summary };
  }
  return {
    ok: true as const,
    errors: [],
    summary,
    session,
    sessionInfo: { id: session.id, subject: session.subject_name, date: session.date, status: session.status },
    program,
    recordsJson,
  };
}

export const onRequestPost = withAuth(async (context: AuthenticatedContext) => {
  const env = context.env as Record<string, string>;
  const supabase = getServiceClient(env as any);
  const rawDb = getUnscopedServiceClient(env as any);
  const body: any = await context.request.json();
  const { action } = body;
  const startTime = Date.now();

  // Attendance lookups must be limited to a college the caller administers: the college id in the request is not trusted.
  const refuseOutsideCollege = async (collegeId: unknown) => {
    if (typeof collegeId !== 'string' || !collegeId) return apiError(400, 'VALIDATION_ERROR', 'Missing collegeId', context.request);
    const permission = await rawDb.rpc('external_teaching_college_admin', { p_actor: getContextUser(context).id, p_college: collegeId });
    if (permission.error || permission.data !== true) return apiError(403, 'FORBIDDEN', 'College administration required', context.request);
    return null;
  };

  // Programs and program sections have no college column; they belong to a college through its departments.
  const collegeDepartmentIds = async (collegeId: string): Promise<string[]> => {
    const departments = await supabase.from('departments').select('id').eq('college_id', collegeId);
    if (departments.error) throw departments.error;
    return (departments.data || []).map((d: any) => d.id);
  };

  try {
    // Bulk operations alone may include trainer sessions after an explicit college-admin check.
    // Other legacy routes retain their existing delegated-session isolation.
    let importDb = supabase;
    let trainingSession: any = null;
    let trainingRoster: any[] | undefined;
    if (['get-import-sessions', 'download-attendance-template', 'validate-attendance-import', 'import-attendance', 'submit-attendance'].includes(action)) {
      // submit-attendance uses collegeId (camelCase); import actions use college_id (snake_case).
      // For submit-attendance, college_id may not be sent — resolve it from the session row instead.
      const resolvedCollegeId = body.college_id || body.collegeId;
      const raw = getUnscopedServiceClient(env as any);
      const actor = getContextUser(context);
      if (action === 'submit-attendance' && !resolvedCollegeId) {
        // Resolve college_id from the session row directly — no need to block.
        importDb = raw;
      } else {
        if (!resolvedCollegeId) return apiError(400, 'VALIDATION_ERROR', 'Missing college_id', context.request);
        const permission = await raw.rpc('external_teaching_college_admin', { p_actor: actor.id, p_college: resolvedCollegeId });
        if (permission.error || permission.data !== true) return apiError(403, 'FORBIDDEN', 'College administration required', context.request);
        importDb = raw;
      }
      if (body.session_id) {
        const found = await raw.from('college_attendance_sessions').select('*').eq('id', body.session_id).eq('college_id', body.college_id).maybeSingle();
        if (found.error) return apiDbError(found.error, context.request);
        if (!found.data) return apiError(404, 'NOT_FOUND', 'Attendance session not found', context.request);
        if (found.data.instructor_source === 'platform_staff') {
          trainingSession = found.data;
          const snapshot = await raw.from('college_attendance_records').select('learner_id,learner_name,roll_number').eq('session_id', found.data.id);
          if (snapshot.error) return apiDbError(snapshot.error, context.request);
          const ids = (snapshot.data || []).map((row: any) => row.learner_id);
          const emails = ids.length ? await raw.from('learners').select('id,email').in('id', ids) : { data: [], error: null };
          if (emails.error) return apiDbError(emails.error, context.request);
          const byId = new Map((emails.data || []).map((row: any) => [row.id, row.email]));
          trainingRoster = (snapshot.data || []).map((row: any) => ({ id: row.learner_id, name: row.learner_name, roll_number: row.roll_number, email: byId.get(row.learner_id) || '' }));
        }
      }
    }
    switch (action) {
      // ─────────────────────────────────────────────────
      // Resolve college ID from authenticated user
      // ─────────────────────────────────────────────────
      case 'resolve-college-id': {
        const user = getContextUser(context);

        const { data: lecturerData } = await supabase
          .from('college_lecturers')
          .select('collegeId')
          .or(`user_id.eq.${user.id},email.eq.${user.email}`)
          .maybeSingle();

        let collegeId = lecturerData?.collegeId;

        if (!collegeId) {
          const { data: orgData } = await supabase
            .from('organizations')
            .select('id')
            .eq('admin_id', user.id)
            .eq('organization_type', 'college')
            .maybeSingle();

          collegeId = orgData?.id;
        }

        return apiSuccess({ collegeId: collegeId || null }, context.request, { startTime });
      }

      // ─────────────────────────────────────────────────
      // Fetch subject groups with filters, search, pagination
      // ─────────────────────────────────────────────────
      case 'get-subject-groups': {
        const { collegeId, searchQuery, filters, dateRange, currentPage, itemsPerPage } = body;
        const refused = await refuseOutsideCollege(collegeId);
        if (refused) return refused;

        let query = supabase
          .from('college_subject_attendance_summary')
          .select('*', { count: 'exact' })
          .eq('college_id', collegeId);

        if (searchQuery) {
          const escapedQuery = escapeLikePattern(searchQuery);
          query = query.or(
            `subject.ilike.%${escapedQuery}%,faculty.ilike.%${escapedQuery}%,department.ilike.%${escapedQuery}%,course.ilike.%${escapedQuery}%`
          );
        }

        if (filters) {
          if (filters.departments?.length > 0) {
            query = query.in('department', filters.departments);
          }
          if (filters.courses?.length > 0) {
            query = query.in('course', filters.courses);
          }
          if (filters.semesters?.length > 0) {
            query = query.in('semester', filters.semesters);
          }
          if (filters.sections?.length > 0) {
            query = query.in('section', filters.sections);
          }
          if (filters.statuses?.length > 0) {
            const statusVariants = Array.from(new Set(
              filters.statuses.flatMap((s: string) => [
                s.toLowerCase(),
                s.charAt(0).toUpperCase() + s.slice(1).toLowerCase(),
                s.toUpperCase(),
              ])
            ));
            query = query.in('latest_status', statusVariants);
          }
          if (filters.faculty?.length > 0) {
            query = query.in('faculty', filters.faculty);
          }
        }

        if (dateRange) {
          if (dateRange.from && dateRange.to) {
            query = query.gte('first_date', dateRange.from).lte('last_date', dateRange.to);
          } else if (dateRange.from) {
            query = query.gte('first_date', dateRange.from);
          } else if (dateRange.to) {
            query = query.lte('last_date', dateRange.to);
          }
        }

        query = query.order('subject', { ascending: true });

        if (currentPage && itemsPerPage) {
          const startIndex = (currentPage - 1) * itemsPerPage;
          query = query.range(startIndex, startIndex + itemsPerPage - 1);
        }

        const { data, error, count } = await query;
        if (error) return apiDbError(error, context.request, { startTime });

        const transformedGroups = (data || []).map((item: any) => ({
          subject: item.subject,
          department: item.department,
          course: item.course,
          semester: item.semester,
          section: item.section,
          faculty: item.faculty,
          sessions: [],
          totalSessions: item.total_sessions,
          avgAttendancePercentage: item.avg_attendance_percentage,
          totallearners: item.total_learners,
          totalPresentCount: item.total_present_count,
          totalAbsentCount: item.total_absent_count,
          totalLateCount: item.total_late_count,
          totalExcusedCount: item.total_excused_count,
          dateRange: { first: item.first_date, last: item.last_date },
          latestStatus: item.latest_status,
        }));

        return apiSuccess({ groups: transformedGroups, totalCount: count }, context.request, { startTime });
      }

      // ─────────────────────────────────────────────────
      // Analytics for last 30 days
      // ─────────────────────────────────────────────────
      case 'get-analytics': {
        const { collegeId } = body;
        const refused = await refuseOutsideCollege(collegeId);
        if (refused) return refused;

        const last30Days = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

        const { data, error } = await rawDb
          .from('college_attendance_sessions')
          .select('id,status,attendance_percentage,total_learners,present_count,absent_count')
          .eq('college_id', collegeId)
          .gte('date', last30Days);

        if (error) return apiDbError(error, context.request, { startTime });

        const sessions = data || [];
        const totalSessions = sessions.length;
        const completedSessions = sessions.filter((s: any) => s.status === 'completed').length;
        const avgAttendance = sessions.length > 0
          ? (sessions.reduce((acc: number, s: any) => acc + (s.attendance_percentage || 0), 0) / sessions.length).toFixed(1)
          : '0';

        // Get unique learner count from attendance records
        const { data: recordsData } = await rawDb
          .from('college_attendance_records')
          .select('learner_id')
          .eq('college_id', collegeId)
          .gte('date', last30Days);

        const uniqueLearnerIds = new Set((recordsData || []).map((r: any) => r.learner_id));
        const totallearners = uniqueLearnerIds.size;

        const totalPresent = sessions.reduce((acc: number, s: any) => acc + (s.present_count || 0), 0);
        const totalAbsent = sessions.reduce((acc: number, s: any) => acc + (s.absent_count || 0), 0);
        const lowAttendanceSessions = SHOW_ATTENDANCE_THRESHOLD ? sessions.filter((s: any) => (s.attendance_percentage || 0) < 75).length : 0;

        return apiSuccess({
          totalSessions,
          completedSessions,
          avgAttendance,
          totallearners,
          totalPresent,
          totalAbsent,
          lowAttendanceSessions,
        }, context.request, { startTime });
      }

      // ─────────────────────────────────────────────────
      // Get department-wise attendance statistics
      // ─────────────────────────────────────────────────
      case 'get-department-stats': {
        const { collegeId } = body;
        const refused = await refuseOutsideCollege(collegeId);
        if (refused) return refused;

        const last30Days = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

        const { data, error } = await rawDb
          .from('college_attendance_sessions')
          .select('department_name, attendance_percentage, status')
          .eq('college_id', collegeId)
          .eq('status', 'completed')
          .gte('date', last30Days);

        if (error) return apiDbError(error, context.request, { startTime });

        // Group by department and calculate average
        const departmentMap = new Map<string, { total: number; count: number }>();

        (data || []).forEach((session: any) => {
          const dept = session.department_name;
          if (!dept) return;

          if (!departmentMap.has(dept)) {
            departmentMap.set(dept, { total: 0, count: 0 });
          }

          const stats = departmentMap.get(dept) || { total: 0, count: 0 };
          stats.total += session.attendance_percentage || 0;
          stats.count += 1;
        });

        // Calculate averages and format for chart
        const departmentStats = Array.from(departmentMap.entries()).map(([dept, stats]) => ({
          department: dept,
          avgAttendance: stats.count > 0 ? Math.round(stats.total / stats.count) : 0,
        })).sort((a, b) => b.avgAttendance - a.avgAttendance); // Sort by attendance (highest first)

        return apiSuccess({ departmentStats }, context.request, { startTime });
      }

      // ─────────────────────────────────────────────────
      // Get weekly attendance trend (always Mon-Sun sequential)
      // ─────────────────────────────────────────────────
      case 'get-weekly-trend': {
        const { collegeId } = body;
        const refused = await refuseOutsideCollege(collegeId);
        if (refused) return refused;

        // Always show current week Monday-Sunday
        const today = new Date();
        const currentDayOfWeek = today.getDay(); // 0=Sun, 1=Mon, ..., 6=Sat
        const mondayOffset = currentDayOfWeek === 0 ? -6 : -(currentDayOfWeek - 1);

        const weekDays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
        const weekData = weekDays.map((dayName, index) => {
          const date = new Date(today);
          date.setDate(date.getDate() + mondayOffset + index);
          return {
            date: date.toISOString().split('T')[0],
            dayName,
          };
        });

        const dateStrings = weekData.map(d => d.date);

        const { data, error } = await rawDb
          .from('college_attendance_sessions')
          .select('date, attendance_percentage, status')
          .eq('college_id', collegeId)
          .in('date', dateStrings);

        if (error) return apiDbError(error, context.request, { startTime });

        // Group by date and calculate average
        const dateMap = new Map<string, { total: number; count: number }>();

        (data || []).forEach((session: any) => {
          if (session.status !== 'completed') return;

          if (!dateMap.has(session.date)) {
            dateMap.set(session.date, { total: 0, count: 0 });
          }

          const stats = dateMap.get(session.date) || { total: 0, count: 0 };
          stats.total += session.attendance_percentage || 0;
          stats.count += 1;
        });

        // Build trend data in Mon-Sun order
        const weeklyTrend = weekData.map(({ date, dayName }) => {
          const stats = dateMap.get(date);
          return {
            date,
            dayName,
            avgAttendance: stats && stats.count > 0 ? Math.round(stats.total / stats.count) : 0,
          };
        });

        return apiSuccess({ weeklyTrend }, context.request, { startTime });
      }

      // ─────────────────────────────────────────────────
      // Fetch filter options (departments, courses, faculty, etc.)
      // ─────────────────────────────────────────────────
      case 'get-filter-options': {
        const { collegeId } = body;
        if (!collegeId) return apiError(400, 'VALIDATION_ERROR', 'Missing collegeId', context.request, { startTime });

        // The service-role client bypasses RLS, so the caller must administer the requested college.
        const actor = getContextUser(context);
        const permission = await supabase.rpc('external_teaching_college_admin', { p_actor: actor.id, p_college: collegeId });
        if (permission.error || permission.data !== true) {
          return apiError(403, 'FORBIDDEN', 'College administration required', context.request, { startTime });
        }

        // program_sections_view has no college column; scope it through the college's departments.
        const collegeDepartments = await supabase.from('departments').select('id').eq('college_id', collegeId);
        if (collegeDepartments.error) return apiDbError(collegeDepartments.error, context.request, { startTime });
        const departmentIds = (collegeDepartments.data || []).map((d: any) => d.id);
        const noRows = Promise.resolve({ data: [] as any[], error: null });
        const collegeSections = (columns: string, requiredColumn: string) => departmentIds.length === 0
          ? noRows
          : supabase.from('program_sections_view')
            .select(columns)
            .eq('status', 'active')
            .in('department_id', departmentIds)
            .not(requiredColumn, 'is', null);

        const [summaryResult, subjectsResult] = await Promise.all([
          supabase
            .from('college_subject_attendance_summary')
            .select('department, course, semester, section, faculty, latest_status')
            .eq('college_id', collegeId),
          supabase.from('college_courses')
            .select('course_name, course_code, id, college_id')
            .eq('is_active', true)
            .eq('college_id', collegeId),
        ]);

        const summaryRows = summaryResult.data || [];

        // Build distinct options with counts directly from the college's attendance summary data
        const deptCounts = new Map<string, number>();
        const courseCounts = new Map<string, number>();
        const semesterCounts = new Map<number, number>();
        const sectionCounts = new Map<string, number>();
        const facultyCounts = new Map<string, number>();
        const statusCounts = new Map<string, number>();

        summaryRows.forEach((row: any) => {
          if (row.department) {
            deptCounts.set(row.department, (deptCounts.get(row.department) || 0) + 1);
          }
          if (row.course) {
            courseCounts.set(row.course, (courseCounts.get(row.course) || 0) + 1);
          }
          if (row.semester != null) {
            const semNum = Number(row.semester);
            semesterCounts.set(semNum, (semesterCounts.get(semNum) || 0) + 1);
          }
          if (row.section) {
            sectionCounts.set(row.section, (sectionCounts.get(row.section) || 0) + 1);
          }
          if (row.faculty) {
            facultyCounts.set(row.faculty, (facultyCounts.get(row.faculty) || 0) + 1);
          }
          if (row.latest_status) {
            const st = String(row.latest_status).toLowerCase();
            statusCounts.set(st, (statusCounts.get(st) || 0) + 1);
          }
        });

        const departments = Array.from(deptCounts.entries())
          .map(([name, count]) => ({ value: name, label: name, count }))
          .sort((a, b) => a.label.localeCompare(b.label));

        const courses = Array.from(courseCounts.entries())
          .map(([name, count]) => ({ value: name, label: name, count }))
          .sort((a, b) => a.label.localeCompare(b.label));

        const semesters = Array.from(semesterCounts.entries())
          .map(([sem, count]) => ({ value: sem, label: `Semester ${sem}`, count }))
          .sort((a, b) => a.value - b.value);

        const sections = Array.from(sectionCounts.entries())
          .map(([sec, count]) => ({ value: sec, label: `Section ${sec}`, count }))
          .sort((a, b) => a.label.localeCompare(b.label));

        const faculty = Array.from(facultyCounts.entries())
          .map(([name, count]) => ({ value: name, label: name, count }))
          .sort((a, b) => a.label.localeCompare(b.label));

        const statuses = [
          { value: 'completed', label: 'Completed', count: statusCounts.get('completed') || 0 },
          { value: 'ongoing', label: 'Ongoing', count: statusCounts.get('ongoing') || 0 },
          { value: 'scheduled', label: 'Scheduled', count: statusCounts.get('scheduled') || 0 },
        ];

        return apiSuccess({
          departments,
          courses,
          semesters,
          sections,
          faculty,
          statuses,
          subjects: subjectsResult.data || [],
        }, context.request, { startTime });
      }

      // ─────────────────────────────────────────────────
      // Fetch attendance records by subject name
      // ─────────────────────────────────────────────────
      case 'get-attendance-records': {
        const { subjectName, collegeId } = body;
        const refused = await refuseOutsideCollege(collegeId);
        if (refused) return refused;

        const { data, error } = await supabase
          .from('college_attendance_records')
          .select('*')
          .eq('college_id', collegeId)
          .eq('subject_name', subjectName);

        if (error) return apiDbError(error, context.request, { startTime });

        const records = (data || []).map((record: any) => ({
          id: record.id,
          learnerId: record.learner_id,
          learnerName: record.learner_name,
          rollNumber: record.roll_number,
          department: record.department_name,
          course: record.program_name,
          semester: record.semester,
          section: record.section,
          date: record.date,
          status: record.status,
          timeIn: record.time_in,
          timeOut: record.time_out,
          subject: record.subject_name,
          facultyId: record.faculty_id,
          facultyName: record.faculty_name,
          location: record.location,
          remarks: record.remarks,
          sessionId: record.session_id,
        }));

        return apiSuccess({ records }, context.request, { startTime });
      }

      // ─────────────────────────────────────────────────
      // Get learner count for a specific class
      // ─────────────────────────────────────────────────
      case 'get-learner-count': {
        const { department, course, semester, section, collegeId } = body;
        const refused = await refuseOutsideCollege(collegeId);
        if (refused) return refused;

        const { data, error } = await supabase
          .from('program_sections_view')
          .select('max_learners')
          .in('department_id', await collegeDepartmentIds(collegeId as string))
          .eq('department_name', department)
          .eq('program_name', course)
          .eq('semester', parseInt(semester, 10))
          .eq('section', section)
          .eq('status', 'active');

        if (error) return apiDbError(error, context.request, { startTime });

        const count = data && data.length > 0 ? data[0].max_learners || 0 : 0;
        return apiSuccess({ count }, context.request, { startTime });
      }

      // ─────────────────────────────────────────────────
      // Get sessions for a subject group (handleViewDetails)
      // ─────────────────────────────────────────────────
      case 'get-sessions': {
        const { subjectGroup, collegeId } = body;
        const refused = await refuseOutsideCollege(collegeId);
        if (refused) return refused;

        const { data, error } = await supabase
          .from('college_attendance_sessions')
          .select('*')
          .eq('college_id', collegeId)
          .eq('subject_name', subjectGroup.subject)
          .eq('department_name', subjectGroup.department)
          .eq('program_name', subjectGroup.course)
          .eq('semester', subjectGroup.semester)
          .eq('section', subjectGroup.section)
          .order('date', { ascending: false });

        if (error) return apiDbError(error, context.request, { startTime });

        const sessions = (data || []).map((session: any) => ({
          id: session.id,
          instructorSource: session.instructor_source,
          program_id: session.program_id,
          date: session.date,
          startTime: session.start_time,
          endTime: session.end_time,
          subject: session.subject_name,
          faculty: session.faculty_name,
          department: session.department_name,
          course: session.program_name,
          semester: session.semester,
          section: session.section,
          totallearners: session.total_learners,
          presentCount: session.present_count,
          absentCount: session.absent_count,
          lateCount: session.late_count,
          excusedCount: session.excused_count,
          attendancePercentage: session.attendance_percentage,
          status: session.status,
        }));

        return apiSuccess({ sessions }, context.request, { startTime });
      }

      // ─────────────────────────────────────────────────
      // Get learners for a specific subject group
      // ─────────────────────────────────────────────────
      case 'get-subject-learners': {
        const { department, course, semester, section, program_id: programIdParam, session_id: sessionIdParam, collegeId } = body;
        const refused = await refuseOutsideCollege(collegeId);
        if (refused) return refused;
        const departmentIds = await collegeDepartmentIds(collegeId as string);

        // Prefer an exact program_id (duplicate program names exist when
        // specializations differ — a name lookup hits maybeSingle PGRST116).
        let programId = typeof programIdParam === 'string' && programIdParam ? programIdParam : null;
        if (!programId && typeof sessionIdParam === 'string' && sessionIdParam) {
          // Pre-linkage sessions: recover the program from the session row,
          // else from its imported records (which snapshot program_id).
          const { data: sess, error: sessionError } = await supabase
            .from('college_attendance_sessions')
            .select('program_id')
            .eq('id', sessionIdParam)
            .eq('college_id', collegeId)
            .maybeSingle();
          if (sessionError) return apiDbError(sessionError, context.request, { startTime });
          if (!sess) return apiError(404, 'NOT_FOUND', 'Attendance session not found', context.request, { startTime });
          if ((sess as any).program_id) {
            programId = (sess as any).program_id;
          } else {
            const { data: recProgs } = await supabase
              .from('college_attendance_records')
              .select('program_id')
              .eq('session_id', sessionIdParam)
              .not('program_id', 'is', null)
              .limit(2);
            const ids = Array.from(new Set(((recProgs || []) as any[]).map((r: any) => r.program_id).filter(Boolean)));
            if (ids.length === 1) programId = ids[0] as string;
          }
        }
        if (!programId) {
          const { data: programRows, error: programError } = await supabase
            .from('programs')
            .select('id')
            .eq('name', course)
            .in('department_id', departmentIds)
            .limit(2);

          if (programError) return apiDbError(programError, context.request, { startTime });

          if (!programRows || programRows.length === 0) {
            return apiSuccess({ learners: [] }, context.request, { startTime });
          }
          if (programRows.length > 1) {
            return apiError(409, 'CONFLICT', `Multiple programs named '${course}' exist — open the session from a recreated (program-linked) session so the roster resolves exactly`, context.request, { startTime });
          }

          programId = programRows[0].id;
        }

        // The program id can come from the request or an old record, so check it belongs to this college.
        const { data: ownProgram, error: ownProgramError } = await supabase
          .from('programs')
          .select('id')
          .eq('id', programId)
          .in('department_id', departmentIds)
          .maybeSingle();
        if (ownProgramError) return apiDbError(ownProgramError, context.request, { startTime });
        if (!ownProgram) return apiError(404, 'NOT_FOUND', 'Program not found in this college', context.request, { startTime });

        // Fetch learners matching the criteria
        const { data: learnersData, error: learnersError } = await supabase
          .from('learners')
          .select('id, name, roll_number, program_id, semester, section')
          .eq('is_deleted', false)
          .eq('program_id', programId)
          .eq('semester', parseInt(semester, 10))
          .eq('section', section)
          .order('roll_number');

        if (learnersError) return apiDbError(learnersError, context.request, { startTime });

        const learners = (learnersData || []).map((learner: any) => ({
          id: learner.id,
          name: learner.name,
          rollNumber: learner.roll_number,
          department: department,
          course: course,
          semester: learner.semester,
          section: learner.section,
        }));

        return apiSuccess({ learners }, context.request, { startTime });
      }

      // ─────────────────────────────────────────────────
      // Delete sessions for a subject group
      // ─────────────────────────────────────────────────
      case 'delete-sessions': {
        const { subjectGroup, collegeId } = body;
        const refused = await refuseOutsideCollege(collegeId);
        if (refused) return refused;

        // Educator attendance history is retained separately: refusing here
        // beats a raw FK violation from ON DELETE RESTRICT.
        const { data: doomed, error: lookupError } = await supabase
          .from('college_attendance_sessions')
          .select('id')
          .eq('college_id', collegeId)
          .eq('subject_name', subjectGroup.subject)
          .eq('department_name', subjectGroup.department)
          .eq('program_name', subjectGroup.course)
          .eq('semester', subjectGroup.semester)
          .eq('section', subjectGroup.section);
        if (lookupError) return apiDbError(lookupError, context.request, { startTime });
        if ((doomed || []).length > 0) {
          const { count: guarded, error: guardError } = await supabase
            .from('organization_staff_attendence')
            .select('id', { count: 'exact', head: true })
            .in('session_id', doomed.map((s: any) => s.id));
          if (guardError) return apiDbError(guardError, context.request, { startTime });
          if ((guarded || 0) > 0) {
            return apiError(409, 'CONFLICT', 'These sessions have recorded educator attendance which is retained for history — cancel the sessions instead of deleting them', context.request, { startTime });
          }
        }

        const { error } = await supabase
          .from('college_attendance_sessions')
          .delete()
          .eq('college_id', collegeId)
          .eq('subject_name', subjectGroup.subject)
          .eq('department_name', subjectGroup.department)
          .eq('program_name', subjectGroup.course)
          .eq('semester', subjectGroup.semester)
          .eq('section', subjectGroup.section);

        if (error) return sessionDeleteError(error, context.request, startTime);

        return apiSuccess({ deleted: true }, context.request, { startTime });
      }

      // ─────────────────────────────────────────────────
      // Get faculty member data for session creation
      // ─────────────────────────────────────────────────
      case 'get-faculty': {
        const { facultyId } = body;

        const { data, error } = await supabase
          .from('college_lecturers')
          .select('collegeId, first_name, last_name, metadata')
          .eq('id', facultyId)
          .single();

        if (error) return apiDbError(error, context.request, { startTime });
        if (!data) {
          return apiSuccess({ faculty: null }, context.request, { startTime });
        }

        const metadata = data.metadata || {};
        const firstName = metadata.first_name || '';
        const lastName = metadata.last_name || '';
        const fullName = `${firstName} ${lastName}`.trim() || 'Unknown';

        return apiSuccess({
          faculty: {
            collegeId: data.collegeId,
            firstName,
            lastName,
            fullName,
          },
        }, context.request, { startTime });
      }

      // ─────────────────────────────────────────────────
      // Create a new attendance session
      // ─────────────────────────────────────────────────
      case 'create-session': {
        const { sessionData, departmentName, programName, subjectName, facultyName, collegeId } = body;
        const actor = getContextUser(context);
        const authority = await supabase.rpc('external_teaching_college_admin', { p_actor: actor.id, p_college: collegeId });
        if (authority.error || authority.data !== true) return apiError(403, 'FORBIDDEN', 'College administration required', context.request, { startTime });
        const faculty = await supabase.from('college_lecturers').select('id').eq('id', sessionData?.faculty).eq('collegeId', collegeId).maybeSingle();
        if (faculty.error || !faculty.data) return apiError(400, 'VALIDATION_ERROR', 'Faculty must belong to the selected college', context.request, { startTime });

        const { error } = await supabase
          .from('college_attendance_sessions')
          .insert({
            date: sessionData.date,
            start_time: sessionData.startTime,
            end_time: sessionData.endTime,
            subject_name: subjectName,
            faculty_id: sessionData.faculty,
            faculty_name: facultyName,
            department_name: departmentName,
            program_name: programName,
            program_code: sessionData.programCode || body.programCode || null,
            program_id: sessionData.programId || body.program_id || body.programId || null,
            semester: parseInt(sessionData.semester, 10),
            section: sessionData.section,
            room_number: sessionData.roomNumber,
            remarks: sessionData.remarks,
            status: 'scheduled',
            college_id: collegeId,
            created_by: actor.id,
          })
          .select()
          .single();

        if (error) return apiDbError(error, context.request, { startTime });

        return apiSuccess({ created: true }, context.request, { startTime });
      }

      // ─────────────────────────────────────────────────
      // Bulk import: list sessions available for import (session-picker flow)
      // ─────────────────────────────────────────────────
      case 'get-import-sessions': {
        const { college_id, department_name, program_id, subject_query, date } = body;
        if (!college_id) return apiError(400, 'VALIDATION_ERROR', 'Missing college_id', context.request, { startTime });

        // select * (never the new program_id by name): this list must keep
        // working on DBs where the bulk-import migration hasn't applied yet.
        let query = importDb
          .from('college_attendance_sessions')
          .select('*')
          .eq('college_id', college_id)
          .order('date', { ascending: false })
          .order('start_time', { ascending: false });

        if (department_name) query = query.eq('department_name', department_name);
        if (subject_query) query = query.ilike('subject_name', `%${subject_query}%`);
        if (date) query = query.eq('date', date);

        const { data: sessions, error } = await query;
        if (error) return apiDbError(error, context.request, { startTime });

        let list = (sessions || []) as any[];
        // program_id filter applied in code: pre-migration rows simply have
        // no program_id, so they are excluded only when a filter is active.
        if (program_id) {
          list = list.filter((s: any) => s.program_id === program_id);
        }

        // Program labels (CODE - specs) merged in code — no FK-join, so this
        // works with and without the migration applied.
        const ids = Array.from(new Set(
          list.map((s: any) => s.program_id).filter((id: unknown) => typeof id === 'string' && id),
        )) as string[];
        let byId: Record<string, any> = {};
        if (ids.length > 0) {
          const { data: progs, error: progError } = await importDb
            .from('programs')
            .select('id, name, code, specializations')
            .in('id', ids);
          if (progError) return apiDbError(progError, context.request, { startTime });
          byId = Object.fromEntries(((progs || []) as any[]).map((p: any) => [p.id, p]));
        }
        const withLabels = list.map((s: any) => ({
          ...s,
          programs: s.program_id && byId[s.program_id] ? byId[s.program_id] : null,
        }));

        return apiSuccess({ sessions: withLabels }, context.request, { startTime });
      }

      // ─────────────────────────────────────────────────
      // Bulk import: download a roster-prefilled CSV template for one session
      // ─────────────────────────────────────────────────
      case 'download-attendance-template': {
        const { college_id, session_id } = body;
        if (!college_id || !session_id) {
          return apiError(400, 'VALIDATION_ERROR', 'college_id and session_id are required', context.request, { startTime });
        }

        const { data: session, error: sessionError } = await importDb
          .from('college_attendance_sessions')
          .select('*')
          .eq('id', session_id)
          .eq('college_id', college_id)
          .maybeSingle();
        if (sessionError) return apiDbError(sessionError, context.request, { startTime });
        if (!session) return apiError(404, 'NOT_FOUND', 'Attendance session not found');

        let programId = session.program_id;
        if (!programId) {
          const { data: byName } = await importDb
            .from('programs')
            .select('id')
            .eq('name', session.program_name)
            .limit(2);
          if (!byName || byName.length !== 1) {
            return apiError(409, 'CONFLICT', 'This session is not linked to a single program — recreate it from Program & Sections, then download the template');
          }
          programId = (byName as any[])[0].id;
        }

        const { data: roster, error } = trainingRoster ? { data: trainingRoster, error: null } : await importDb
          .from('learners')
          .select('roll_number, name, email')
          .eq('is_deleted', false)
          .eq('program_id', programId)
          .eq('semester', parseInt(session.semester, 10))
          .eq('section', session.section)
          .order('roll_number');

        if (error) return apiDbError(error, context.request, { startTime });
        if (!roster || roster.length === 0) {
          return apiError(404, 'NOT_FOUND', 'No students enrolled in this session\'s program, semester and section');
        }

        const esc = (v: unknown) => {
          const s = String(v ?? '');
          return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        };
        const lines = ['roll_number,name,email,status,time_in,remarks'];
        for (const l of roster as any[]) {
          lines.push([esc(l.roll_number), esc(l.name), esc(l.email), '', '', ''].join(','));
        }

        return apiSuccess({
          filename: `attendance-${String(session.date)}-${String(session.section).replace(/\s+/g, '')}.csv`,
          csv: lines.join('\n'),
          rosterSize: roster.length,
          session: { id: session.id, subject: session.subject_name, date: session.date, status: session.status },
        }, context.request, { startTime });
      }

      // ─────────────────────────────────────────────────
      // Bulk import: dry-run validation (no writes)
      // ─────────────────────────────────────────────────
      case 'validate-attendance-import': {
        const result = await validateAttendanceImport(importDb, body, trainingRoster);
        if (!result.ok) {
          if (result.fatal) return apiError(result.fatal.status, result.fatal.code, result.fatal.message, context.request, { startTime });
          return apiSuccess({ valid: false, errors: result.errors, summary: result.summary }, context.request, { startTime });
        }
        return apiSuccess({ valid: true, errors: [], summary: result.summary, session: result.sessionInfo }, context.request, { startTime });
      }

      // ─────────────────────────────────────────────────
      // Bulk import: all-or-nothing write via atomic RPC
      // ─────────────────────────────────────────────────
      case 'import-attendance': {
        const result = await validateAttendanceImport(importDb, body, trainingRoster);
        if (!result.ok) {
          if (result.fatal) return apiError(result.fatal.status, result.fatal.code, result.fatal.message, context.request, { startTime });
          return apiError(422, 'VALIDATION_ERROR', `Import blocked: ${result.errors.length} row error(s). Fix the file and retry — nothing was written.`, context.request, { startTime });
        }

        const user = getContextUser(context);
        const { error: rpcError, data: rpcData } = await importDb.rpc(trainingSession ? 'import_training_attendance_records' : 'import_college_attendance_records', {
          ...(trainingSession ? { p_version: result.session.version, p_attendance_revision: result.session.attendance_revision } : {}),
          p_session_id: result.session?.id,
          p_records: result.recordsJson,
          p_marked_by: user?.id || null,
        });

        if (rpcError) return apiDbError(rpcError, context.request, { startTime });

        if (!trainingSession) {
          const attendancePercentage = (rpcData as Record<string, unknown> | null)?.attendance_percentage as number | undefined;
          const session = result.session;

          if (SHOW_ATTENDANCE_THRESHOLD && typeof attendancePercentage === 'number' && attendancePercentage < 75) {
            context.waitUntil(publishErpNotification(importDb, context.env, 'low_attendance', {
              college_id: session.college_id,
              subject_name: session.subject_name,
              session_date: session.date,
              attendance_percentage: attendancePercentage,
            }));
          }

          context.waitUntil(publishErpNotification(importDb, context.env, 'attendance_submitted', {
            college_id: session.college_id,
            faculty_name: session.faculty_name,
            subject_name: session.subject_name,
            session_date: session.date,
          }));
        }

        return apiSuccess({ imported: true, ...(rpcData as Record<string, unknown> || {}) }, context.request, { startTime });
      }

      // ─────────────────────────────────────────────────
      // Get educator attendance sessions (filter by faculty)
      // ─────────────────────────────────────────────────
      case 'get-educator-sessions': {
        const { collegeId, searchQuery, filters, dateRange, currentPage, itemsPerPage } = body;

        let query = supabase
          .from('college_attendance_sessions')
          .select('*', { count: 'exact' })
          .eq('college_id', collegeId)
          .not('faculty_id', 'is', null);

        if (searchQuery) {
          const escapedQuery = escapeLikePattern(searchQuery);
          query = query.or(
            `faculty_name.ilike.%${escapedQuery}%,department_name.ilike.%${escapedQuery}%`
          );
        }

        if (filters) {
          if (filters.departments?.length > 0) {
            query = query.in('department_name', filters.departments);
          }
          if (filters.faculty?.length > 0) {
            query = query.in('faculty_id', filters.faculty);
          }
          if (filters.statuses?.length > 0) {
            query = query.in('status', filters.statuses);
          }
        }

        if (dateRange) {
          if (dateRange.from && dateRange.to) {
            query = query.gte('date', dateRange.from).lte('date', dateRange.to);
          } else if (dateRange.from) {
            query = query.gte('date', dateRange.from);
          } else if (dateRange.to) {
            query = query.lte('date', dateRange.to);
          }
        }

        query = query.order('date', { ascending: false });

        if (currentPage && itemsPerPage) {
          const startIndex = (currentPage - 1) * itemsPerPage;
          query = query.range(startIndex, startIndex + itemsPerPage - 1);
        }

        const { data, error, count } = await query;
        if (error) return apiDbError(error, context.request, { startTime });

        const sessions = (data || []).map((session: any) => ({
          id: session.id,
          date: session.date,
          startTime: session.start_time,
          endTime: session.end_time,
          facultyId: session.faculty_id,
          facultyName: session.faculty_name,
          department: session.department_name,
          subject: session.subject_name,
          roomNumber: session.room_number,
          status: session.status,
          remarks: session.remarks,
          createdAt: session.created_at,
        }));

        return apiSuccess({ sessions, totalCount: count }, context.request, { startTime });
      }

      // ─────────────────────────────────────────────────
      // Get educator attendance analytics (with filters)
      // ─────────────────────────────────────────────────
      case 'get-educator-analytics': {
        const { collegeId, filters, dateRange } = body;

        // Default to last 30 days if no date range provided
        const defaultStartDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

        let query = supabase
          .from('college_attendance_sessions')
          .select('id, faculty_id, faculty_name, department_name, date, status')
          .eq('college_id', collegeId)
          .not('faculty_id', 'is', null);

        // Apply date range filter
        if (dateRange) {
          if (dateRange.from && dateRange.to) {
            query = query.gte('date', dateRange.from).lte('date', dateRange.to);
          } else if (dateRange.from) {
            query = query.gte('date', dateRange.from);
          } else if (dateRange.to) {
            query = query.lte('date', dateRange.to);
          }
        } else {
          // No date range provided, default to last 30 days
          query = query.gte('date', defaultStartDate);
        }

        // Apply department filter
        if (filters?.departments?.length > 0) {
          query = query.in('department_name', filters.departments);
        }

        // Apply faculty filter
        if (filters?.faculty?.length > 0) {
          query = query.in('faculty_id', filters.faculty);
        }

        // Apply status filter
        if (filters?.statuses?.length > 0) {
          query = query.in('status', filters.statuses);
        }

        const { data: sessions, error: sessionsError } = await query;
        if (sessionsError) return apiDbError(sessionsError, context.request, { startTime });

        const allSessions = sessions || [];
        const totalSessions = allSessions.length;
        const completedSessions = allSessions.filter((s: any) => s.status === 'completed').length;
        const scheduledSessions = allSessions.filter((s: any) => s.status === 'scheduled').length;

        // Get unique faculty count
        const uniqueFacultyIds = new Set(allSessions.map((s: any) => s.faculty_id));
        const totalFaculty = uniqueFacultyIds.size;

        // Calculate attendance rate (completed / total)
        const attendanceRate = totalSessions > 0
          ? ((completedSessions / totalSessions) * 100).toFixed(1)
          : '0';

        // Department-wise breakdown
        const departmentMap = new Map<string, { total: number; completed: number }>();
        allSessions.forEach((session: any) => {
          const dept = session.department_name || 'Unknown';
          if (!departmentMap.has(dept)) {
            departmentMap.set(dept, { total: 0, completed: 0 });
          }
          const stats = departmentMap.get(dept) || { total: 0, completed: 0 };
          stats.total += 1;
          if (session.status === 'completed') stats.completed += 1;
        });

        const departmentStats = Array.from(departmentMap.entries()).map(([dept, stats]) => ({
          department: dept,
          total: stats.total,
          completed: stats.completed,
          rate: stats.total > 0 ? ((stats.completed / stats.total) * 100).toFixed(1) : '0',
        })).sort((a, b) => parseFloat(b.rate) - parseFloat(a.rate));

        return apiSuccess({
          totalSessions,
          completedSessions,
          scheduledSessions,
          totalFaculty,
          attendanceRate,
          departmentStats,
        }, context.request, { startTime });
      }

      // ─────────────────────────────────────────────────
      // Get individual educator attendance history
      // ─────────────────────────────────────────────────
      case 'get-educator-history': {
        const { facultyId, dateRange } = body;

        let query = supabase
          .from('college_attendance_sessions')
          .select('*')
          .eq('faculty_id', facultyId)
          .order('date', { ascending: false });

        if (dateRange) {
          if (dateRange.from) query = query.gte('date', dateRange.from);
          if (dateRange.to) query = query.lte('date', dateRange.to);
        }

        const { data, error } = await query;
        if (error) return apiDbError(error, context.request, { startTime });

        const history = (data || []).map((session: any) => ({
          id: session.id,
          date: session.date,
          startTime: session.start_time,
          endTime: session.end_time,
          subject: session.subject_name,
          department: session.department_name,
          roomNumber: session.room_number,
          status: session.status,
          remarks: session.remarks,
        }));

        // Calculate stats
        const totalSessions = history.length;
        const completed = history.filter((h: any) => h.status === 'completed').length;
        const scheduled = history.filter((h: any) => h.status === 'scheduled').length;
        const attendanceRate = totalSessions > 0
          ? ((completed / totalSessions) * 100).toFixed(1)
          : '0';

        return apiSuccess({
          history,
          stats: { totalSessions, completed, scheduled, attendanceRate },
        }, context.request, { startTime });
      }

      // ─────────────────────────────────────────────────
      // Get educator weekly trend (with filters and date range support)
      // ─────────────────────────────────────────────────
      case 'get-educator-weekly-trend': {
        const { collegeId, filters, dateRange } = body;

        let weekStartDate: Date;

        // If date range provided, calculate week from the 'from' date
        if (dateRange?.from) {
          const fromDate = new Date(dateRange.from);
          const dayOfWeek = fromDate.getDay(); // 0=Sun, 1=Mon, ..., 6=Sat
          const mondayOffset = dayOfWeek === 0 ? -6 : -(dayOfWeek - 1);

          weekStartDate = new Date(fromDate);
          weekStartDate.setDate(fromDate.getDate() + mondayOffset);
        } else {
          // Default: current week
          const today = new Date();
          const currentDayOfWeek = today.getDay();
          const mondayOffset = currentDayOfWeek === 0 ? -6 : -(currentDayOfWeek - 1);
          weekStartDate = new Date(today);
          weekStartDate.setDate(today.getDate() + mondayOffset);
        }

        // Calculate the week's dates (Monday to Sunday)
        const weekDays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
        const weekData = weekDays.map((dayName, index) => {
          const date = new Date(weekStartDate);
          date.setDate(weekStartDate.getDate() + index);
          return {
            date: date.toISOString().split('T')[0],
            dayName,
          };
        });

        const dateStrings = weekData.map(d => d.date);

        let query = supabase
          .from('college_attendance_sessions')
          .select('date, status, faculty_id, department_name')
          .eq('college_id', collegeId)
          .not('faculty_id', 'is', null)
          .in('date', dateStrings);

        // Apply department filter
        if (filters?.departments?.length > 0) {
          query = query.in('department_name', filters.departments);
        }

        // Apply faculty filter
        if (filters?.faculty?.length > 0) {
          query = query.in('faculty_id', filters.faculty);
        }

        // Apply status filter
        if (filters?.statuses?.length > 0) {
          query = query.in('status', filters.statuses);
        }

        const { data, error } = await query;
        if (error) return apiDbError(error, context.request, { startTime });

        logger.debug('Weekly trend query results:', {
          collegeId,
          weekStart: dateStrings[0],
          weekEnd: dateStrings[6],
          dateRange: `${dateStrings[0]} to ${dateStrings[6]}`,
          totalSessions: data?.length || 0,
          sessions: data?.map(s => ({ date: s.date, status: s.status })) || [],
        });

        // Count completed sessions per day
        const dateMap = new Map<string, number>();

        // Count sessions per department for the week
        const departmentMap = new Map<string, number>();

        (data || []).forEach((session: any) => {
          if (session.status === 'completed') {
            dateMap.set(session.date, (dateMap.get(session.date) || 0) + 1);

            const dept = session.department_name || 'Unknown';
            departmentMap.set(dept, (departmentMap.get(dept) || 0) + 1);
          }
        });

        const weeklyTrend = weekData.map(({ date, dayName }) => ({
          date,
          dayName,
          count: dateMap.get(date) || 0,
        }));

        // Convert department map to sorted array
        const departmentBreakdown = Array.from(departmentMap.entries())
          .map(([department, count]) => ({ department, count }))
          .sort((a, b) => b.count - a.count);

        logger.debug('Weekly trend result:', {
          weeklyTrend,
          totalCompleted: weeklyTrend.reduce((sum, day) => sum + day.count, 0),
          departmentBreakdown,
        });

        return apiSuccess({ weeklyTrend, departmentBreakdown }, context.request, { startTime });
      }

      // ─────────────────────────────────────────────────
      // Get all faculty for dropdown/filters
      // ─────────────────────────────────────────────────
      case 'get-all-faculty': {
        const { collegeId } = body;

        const { data, error } = await supabase
          .from('college_lecturers')
          .select('id, first_name, last_name, email, department, designation, metadata')
          .eq('collegeId', collegeId)
          .eq('accountStatus', 'active')
          .order('first_name');

        if (error) return apiDbError(error, context.request, { startTime });

        const faculty = (data || []).map((f: any) => {
          // Try to get name from metadata first, then from direct fields
          const metadata = f.metadata || {};
          const firstName = metadata.first_name || f.first_name || '';
          const lastName = metadata.last_name || f.last_name || '';
          const fullName = `${firstName} ${lastName}`.trim() || f.email;

          return {
            id: f.id,
            name: fullName,
            email: f.email,
            department: f.department,
            designation: f.designation,
          };
        });

        return apiSuccess({ faculty }, context.request, { startTime });
      }

      // ─────────────────────────────────────────────────
      // Delete educator session
      // ─────────────────────────────────────────────────
      case 'delete-educator-session': {
        const { sessionId } = body;

        const { error } = await supabase
          .from('college_attendance_sessions')
          .delete()
          .eq('id', sessionId);

        if (error) return sessionDeleteError(error, context.request, startTime);

        return apiSuccess({ deleted: true }, context.request, { startTime });
      }

      // ─────────────────────────────────────────────────
      // Manual attendance marking/editing from the modal
      // Works for both college_admin and platform_staff sessions.
      // Direct upsert — no RPC, no re-import restriction.
      // ─────────────────────────────────────────────────
      case 'submit-attendance': {
        const { sessionId, records, collegeId: submitCollegeId } = body;
        if (!sessionId || !Array.isArray(records) || records.length === 0) {
          return apiError(400, 'VALIDATION_ERROR', 'sessionId and records are required', context.request, { startTime });
        }

        const user = getContextUser(context);

        // Use importDb (unscoped service client) — same as bulk import, needed to see platform_staff sessions.
        const { data: sessionRow, error: sessionErr } = await importDb
          .from('college_attendance_sessions')
          .select('*')
          .eq('id', sessionId)
          .maybeSingle();

        if (sessionErr) return apiDbError(sessionErr, context.request, { startTime });
        if (!sessionRow) return apiError(404, 'NOT_FOUND', 'Session not found', context.request, { startTime });
        if (submitCollegeId && sessionRow.college_id !== submitCollegeId) {
          return apiError(403, 'FORBIDDEN', 'Session does not belong to your college', context.request, { startTime });
        }
        if (sessionRow.status === 'cancelled') {
          return apiError(400, 'VALIDATION_ERROR', 'Session is cancelled — attendance cannot be marked', context.request, { startTime });
        }
        if (sessionRow.locked_at) {
          return apiError(409, 'CONFLICT', 'Session is locked — attendance cannot be changed', context.request, { startTime });
        }

        // Regular college sessions use the same database function as the educator screen: one transaction, a complete
        // roster read on the server, and no re-submit after submission (a correction is used instead).
        // Platform-staff (trainer) sessions keep the old path below: their roster source is not decided yet.
        if (sessionRow.instructor_source === 'legacy_college') {
          try {
            const marks = normalizeMarks(records);
            const roster = await getCollegeRoster(importDb, sessionRow);
            await callAttendanceRpc(importDb, 'open_register', { p_kind: 'college', p_id: sessionId, p_actor: user.id });
            const result = await callAttendanceRpc<{ counts?: Record<string, number> }>(importDb, 'submit_college_session', {
              p_session_id: sessionId, p_records: buildCollegeRecords(marks, roster),
              p_expected_ids: roster.map(learner => learner.id), p_actor: user.id,
            });
            const { data: summary } = await importDb.from('college_attendance_sessions').select('attendance_percentage').eq('id', sessionId).maybeSingle();
            const counts = result?.counts ?? {};
            return apiSuccess({
              saved: true, present: counts.present ?? 0, absent: counts.absent ?? 0, late: counts.late ?? 0,
              excused: counts.excused ?? 0, total: counts.total ?? 0, attendance_percentage: summary?.attendance_percentage ?? 0,
            }, context.request, { startTime });
          } catch (error) {
            const failure = markingErrorResponse(error, context.request, startTime);
            if (failure) return failure;
            throw error;
          }
        }

        // Check for existing records so we know whether to INSERT or UPDATE.
        const { data: existing } = await importDb
          .from('college_attendance_records')
          .select('learner_id')
          .eq('session_id', sessionId);

        const existingIds = new Set((existing || []).map((r: any) => r.learner_id));

        const toUpdate = records.filter((r: any) => existingIds.has(r.learnerId));
        const toInsert = records.filter((r: any) => !existingIds.has(r.learnerId));

        // UPDATE existing rows.
        for (const r of toUpdate) {
          await importDb
            .from('college_attendance_records')
            .update({
              status: r.status,
              time_in: r.timeIn || null,
              remarks: r.remarks || null,
              marked_by: user?.id || null,
              marked_at: new Date().toISOString(),
            })
            .eq('session_id', sessionId)
            .eq('learner_id', r.learnerId);
        }

        // INSERT new rows (learners who had no record yet).
        if (toInsert.length > 0) {
          const insertRows = toInsert.map((r: any) => ({
            session_id: sessionId,
            learner_id: r.learnerId,
            learner_name: r.learnerName || '',
            roll_number: r.rollNumber || '',
            department_name: sessionRow.department_name,
            program_name: sessionRow.program_name,
            program_id: sessionRow.program_id || null,
            semester: sessionRow.semester,
            section: sessionRow.section,
            date: sessionRow.date,
            status: r.status,
            time_in: r.timeIn || null,
            remarks: r.remarks || null,
            subject_name: sessionRow.subject_name,
            faculty_name: sessionRow.faculty_name,
            college_id: sessionRow.college_id,
            marked_by: user?.id || null,
            marked_at: new Date().toISOString(),
          }));
          await importDb.from('college_attendance_records').insert(insertRows);
        }

        // Recount and update session summary.
        const { data: counts } = await importDb
          .from('college_attendance_records')
          .select('status')
          .eq('session_id', sessionId)
          .not('status', 'is', null);

        const countRows = counts || [];
        const present = countRows.filter((r: any) => r.status === 'present').length;
        const absent = countRows.filter((r: any) => r.status === 'absent').length;
        const late = countRows.filter((r: any) => r.status === 'late').length;
        const excused = countRows.filter((r: any) => r.status === 'excused').length;
        const total = countRows.length;
        const pct = total > 0 ? Math.round(((present + late + excused) / total) * 100 * 100) / 100 : 0;

        await importDb
          .from('college_attendance_sessions')
          .update({
            present_count: present,
            absent_count: absent,
            late_count: late,
            excused_count: excused,
            total_learners: total,
            attendance_percentage: pct,
            status: 'completed',
            updated_at: new Date().toISOString(),
          })
          .eq('id', sessionId);

        return apiSuccess({ saved: true, present, absent, late, excused, total, attendance_percentage: pct }, context.request, { startTime });
      }

      default:
        return apiSuccess({}, context.request, { startTime });
    }
  } catch (error: any) {
    console.error(`[attendance POST] action=${action}:`, error?.message || error);
    return apiDbError(error, context.request, { startTime });
  }
});

export const onRequestGet = withAuth(async (context: AuthenticatedContext) => {
  return apiMethodNotAllowed(context.request);
});
