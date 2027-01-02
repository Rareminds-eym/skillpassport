import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../../lib/types';
import { getContextUser } from '../../../lib/auth';
import { createLogger } from '../../../lib/logger';
import { apiDbError, apiError, apiSuccess } from '../../../lib/response';
import { getServiceClient } from '../../../lib/supabase';
import {
  authorizeSchoolSlot, buildCollegeRecords, callAttendanceRpc, getCollegeRoster, getSchoolRoster, MarkingError,
  markingErrorResponse, normalizeMarks, requireDate, requireUuid, resolveCollegeTarget, resolveSchoolPeriodTarget,
} from '../../../lib/attendance-marking';
import { correctionOutcomes, createCorrectionRequest, pendingCorrectionIds } from '../../../lib/attendance-corrections';
import { approvedLeaveLearnerIds } from '../../../lib/attendance-leave';



const logger = createLogger('educator-attendance');
const getSub = (context: AuthenticatedContext) => getServiceClient(context.env as any);


export async function handleGetEducatorInfo(context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const user = getContextUser(context);
  if (!user?.id) {
    return apiError(401, 'UNAUTHORIZED', 'User not authenticated', context.request, { startTime });
  }

  const { data: schoolEducator } = await supabase
    .from('school_educators')
    .select('id, school_id, user_id')
    .eq('user_id', user.id)
    .maybeSingle();

  if (schoolEducator) {
    return apiSuccess({
      educatorId: schoolEducator.id,
      educatorUserId: schoolEducator.user_id,
      schoolId: schoolEducator.school_id,
      educatorType: 'school'
    }, context.request, { startTime });
  }

  const { data: collegeLecturer } = await supabase
    .from('college_lecturers')
    .select('id, collegeId, user_id')
    .eq('user_id', user.id)
    .maybeSingle();

  if (collegeLecturer) {
    return apiSuccess({
      educatorId: collegeLecturer.id,
      educatorUserId: collegeLecturer.user_id,
      collegeId: collegeLecturer.collegeId,
      educatorType: 'college'
    }, context.request, { startTime });
  }

  return apiError(404, 'NOT_FOUND', 'No educator record found', context.request, { startTime });
}

export async function handleGetSchoolTimetableSlots(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { schoolId, educatorId, selectedDate } = params;
  if (!schoolId || !educatorId || !selectedDate) {
    return apiError(400, 'VALIDATION_ERROR', 'Missing required parameters', context.request, { startTime });
  }

  const date = new Date(selectedDate);
  const dayOfWeek = date.getDay();
  const currentYear = new Date().getFullYear();

  const { data: timetables } = await supabase
    .from('timetables')
    .select('id')
    .eq('school_id', schoolId)
    .eq('academic_year', `${currentYear}-${currentYear + 1}`)
    .eq('status', 'published')
    .order('created_at', { ascending: false })
    .limit(1);

  const timetable = timetables?.[0];
  if (!timetable) {
    return apiSuccess({ slots: [] }, context.request, { startTime });
  }

  const { data: slots, error } = await supabase
    .from('timetable_slots')
    .select(`
      id,
      day_of_week,
      period_number,
      start_time,
      end_time,
      subject_name,
      room_number,
      class_id,
      school_classes (
        name,
        grade,
        section,
        current_learners
      )
    `)
    .eq('timetable_id', timetable.id)
    .eq('educator_id', educatorId)
    .eq('day_of_week', dayOfWeek)
    .order('period_number');

  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess({ slots: slots || [] }, context.request, { startTime });
}

export async function handleGetCollegeAttendanceSessions(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { collegeId, educatorId, selectedDate } = params;
  if (!collegeId || !educatorId || !selectedDate) {
    return apiError(400, 'VALIDATION_ERROR', 'Missing required parameters', context.request, { startTime });
  }

  const { data: existingSessions, error: sessionsError } = await supabase
    .from('college_attendance_sessions')
    .select(`
      id,
      date,
      start_time,
      end_time,
      subject_name,
      subject_code,
      course_type,
      department_name,
      program_name,
      semester,
      section,
      academic_year,
      room_number,
      total_learners,
      present_count,
      absent_count,
      status
    `)
    .eq('faculty_id', educatorId)
    .eq('date', selectedDate)
    .eq('college_id', collegeId)
    .order('start_time');

  if (sessionsError) return apiDbError(sessionsError, context.request, { startTime });
  return apiSuccess({ sessions: existingSessions || [] }, context.request, { startTime });
}

export async function handleGetSchoolAttendanceData(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { schoolId, selectedDate, classIds } = params;
  if (!schoolId || !selectedDate || !classIds || !Array.isArray(classIds)) {
    return apiError(400, 'VALIDATION_ERROR', 'Missing required parameters', context.request, { startTime });
  }

  const { data: alllearners } = await supabase
    .from('learners')
    .select('id, school_class_id')
    .in('school_class_id', classIds)
    .eq('is_deleted', false);

  const allLearnerIds = alllearners?.map(s => s.id) || [];
  const { data: attendanceRecords } = allLearnerIds.length > 0 ? await supabase
    .from('attendance_records')
    .select('learner_id, slot_id').is('assessment_id',null)
    .eq('school_id', schoolId)
    .eq('date', selectedDate)
    .in('learner_id', allLearnerIds)
    .not('slot_id', 'is', null) : { data: [] };

  return apiSuccess({
    learners: alllearners || [],
    attendanceRecords: attendanceRecords || []
  }, context.request, { startTime });
}

export async function handleGetClassLearnersForAttendance(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { classId } = params;
  if (!classId) {
    return apiError(400, 'VALIDATION_ERROR', 'Missing classId', context.request, { startTime });
  }

  const { data: learners, error } = await supabase
    .from('learners')
    .select('id, name, roll_number, grade, section, profilePicture')
    .eq('school_class_id', classId)
    .eq('is_deleted', false)
    .order('roll_number');

  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess({ learners: learners || [] }, context.request, { startTime });
}

export async function handleGetExistingAttendanceRecords(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { schoolId, selectedDate, slotId, classId } = params;
  if (!schoolId || !selectedDate || !slotId || !classId) {
    return apiError(400, 'VALIDATION_ERROR', 'Missing required parameters', context.request, { startTime });
  }

  const { data: classlearners } = await supabase
    .from('learners')
    .select('id')
    .eq('school_class_id', classId)
    .eq('is_deleted', false);

  const classLearnerIds = classlearners?.map(s => s.id) || [];

  const { data: existingRecords } = await supabase
    .from('attendance_records')
    .select('*').is('assessment_id',null)
    .eq('school_id', schoolId)
    .eq('date', selectedDate)
    .eq('slot_id', slotId)
    .in('learner_id', classLearnerIds);

  return apiSuccess({ records: existingRecords || [] }, context.request, { startTime });
}

export async function handleGetCollegeAttendanceRecords(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { sessionId, selectedDate } = params;
  if (!sessionId || !selectedDate) {
    return apiError(400, 'VALIDATION_ERROR', 'Missing required parameters', context.request, { startTime });
  }

  const { data: existingRecords } = await supabase
    .from('college_attendance_records')
    .select('*')
    .eq('session_id', sessionId)
    .eq('date', selectedDate);

  return apiSuccess({ records: existingRecords || [] }, context.request, { startTime });
}

export async function handleGetProgramByName(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { programName } = params;
  if (!programName) {
    return apiError(400, 'VALIDATION_ERROR', 'Missing programName', context.request, { startTime });
  }

  const { data: programData, error: programError } = await supabase
    .from('programs')
    .select('id, name, departments(name)')
    .eq('name', programName)
    .maybeSingle();

  if (programError) return apiDbError(programError, context.request, { startTime });
  return apiSuccess(programData, context.request, { startTime });
}

export async function handleGetProgramSectionsByCriteria(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { programId, semester, section } = params;
  if (!programId || semester === undefined || !section) {
    return apiError(400, 'VALIDATION_ERROR', 'Missing required parameters', context.request, { startTime });
  }

  const { data: programSections, error: programError } = await supabase
    .from('program_sections')
    .select('program_id, id, programs(name, departments(name))')
    .eq('program_id', programId)
    .eq('semester', semester)
    .eq('section', section);

  if (programError) return apiDbError(programError, context.request, { startTime });
  return apiSuccess({ programSections: programSections || [] }, context.request, { startTime });
}

export async function handleGetLearnersByProgramSection(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { programId, semester, section } = params;
  if (!programId || semester === undefined || !section) {
    return apiError(400, 'VALIDATION_ERROR', 'Missing required parameters', context.request, { startTime });
  }

  const { data: learners, error } = await supabase
    .from('learners')
    .select('id, name, roll_number, grade, section, profilePicture, program_id')
    .eq('is_deleted', false)
    .eq('program_id', programId)
    .eq('semester', semester)
    .eq('section', section)
    .order('roll_number');

  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess({ learners: learners || [] }, context.request, { startTime });
}

// ---------------------------------------------------------------------------------------------------
// Marking (PRD v1.2). The old delete-then-insert paths are replaced by the database functions, which check
// state, date and roster completeness in one transaction. Identity comes from the token. The roster is read
// on the server. Fields such as educatorUserId, schoolId, learner names or sessionUpdateData sent by the
// screen are ignored. Scope: period registers and regular college sessions; daily and AM/PM wait for Q18.
// ---------------------------------------------------------------------------------------------------

function markingFailure(error: unknown, context: AuthenticatedContext, startTime: number) {
  return markingErrorResponse(error, context.request, startTime) ?? apiDbError(error, context.request, { startTime });
}

/** Creates the period register for a slot and date if needed, opens it, and returns the roster and any draft. */
export async function handleOpenSchoolRegister(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const user = getContextUser(context);
  try {
    const target = await resolveSchoolPeriodTarget(supabase, user.id, params);
    await callAttendanceRpc(supabase, 'open_register', { p_kind: 'school', p_id: target.registerId, p_actor: user.id });
    const register = await supabase.from('attendance_registers').select('id, state, draft_marks, register_date').eq('id', target.registerId).maybeSingle();
    if (register.error) throw register.error;
    const learners = await getSchoolRoster(supabase, target.classId);
    const existing = await supabase.from('attendance_records').select('learner_id, status, time_in, remarks').eq('register_id', target.registerId);
    if (existing.error) throw existing.error;
    const onLeaveLearnerIds = await approvedLeaveLearnerIds(supabase, learners.map(l => l.id), register.data?.register_date);
    return apiSuccess({ register: register.data, learners, existingRecords: existing.data ?? [], onLeaveLearnerIds }, context.request, { startTime });
  } catch (error) {
    return markingFailure(error, context, startTime);
  }
}

/** Opens a regular college session and returns the roster and any draft. */
export async function handleOpenCollegeSession(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const user = getContextUser(context);
  try {
    const target = await resolveCollegeTarget(supabase, user.id, params.sessionId);
    await callAttendanceRpc(supabase, 'open_register', { p_kind: 'college', p_id: target.session.id, p_actor: user.id });
    const session = await supabase.from('college_attendance_sessions').select('id, state, draft_marks, date').eq('id', target.session.id).maybeSingle();
    if (session.error) throw session.error;
    const learners = await getCollegeRoster(supabase, target.session);
    const existing = await supabase.from('college_attendance_records').select('learner_id, status, time_in, remarks').eq('session_id', target.session.id);
    if (existing.error) throw existing.error;
    const onLeaveLearnerIds = await approvedLeaveLearnerIds(supabase, learners.map(l => l.id), session.data?.date);
    return apiSuccess({ register: session.data, learners, existingRecords: existing.data ?? [], onLeaveLearnerIds }, context.request, { startTime });
  } catch (error) {
    return markingFailure(error, context, startTime);
  }
}

/** Saves partial marks as a draft. Drafts never reach reports. Send sessionId (college) or registerId / slotId + selectedDate (school). */
export async function handleSaveAttendanceDraft(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const user = getContextUser(context);
  try {
    const marks = normalizeMarks(params.marks);
    if (params.sessionId !== undefined && params.sessionId !== null) {
      const target = await resolveCollegeTarget(supabase, user.id, params.sessionId);
      await callAttendanceRpc(supabase, 'open_register', { p_kind: 'college', p_id: target.session.id, p_actor: user.id });
      const saved = await callAttendanceRpc(supabase, 'save_attendance_draft', { p_kind: 'college', p_id: target.session.id, p_marks: marks, p_actor: user.id });
      return apiSuccess(saved, context.request, { startTime });
    }
    const target = await resolveSchoolPeriodTarget(supabase, user.id, params);
    await callAttendanceRpc(supabase, 'open_register', { p_kind: 'school', p_id: target.registerId, p_actor: user.id });
    const saved = await callAttendanceRpc(supabase, 'save_attendance_draft', { p_kind: 'school', p_id: target.registerId, p_marks: marks, p_actor: user.id });
    return apiSuccess(saved, context.request, { startTime });
  } catch (error) {
    return markingFailure(error, context, startTime);
  }
}

/** Throws away the saved draft of a register or session the caller is assigned to; it goes back to open, unmarked. Same ids as save. */
export async function handleDiscardAttendanceDraft(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const user = getContextUser(context);
  try {
    if (params.sessionId !== undefined && params.sessionId !== null) {
      const target = await resolveCollegeTarget(supabase, user.id, params.sessionId);
      const result = await callAttendanceRpc(supabase, 'discard_attendance_draft', { p_kind: 'college', p_id: target.session.id, p_actor: user.id });
      return apiSuccess(result, context.request, { startTime });
    }
    const target = await resolveSchoolPeriodTarget(supabase, user.id, params);
    const result = await callAttendanceRpc(supabase, 'discard_attendance_draft', { p_kind: 'school', p_id: target.registerId, p_actor: user.id });
    return apiSuccess(result, context.request, { startTime });
  } catch (error) {
    return markingFailure(error, context, startTime);
  }
}

/** Submits a period register. Send registerId, or slotId + selectedDate (the shape the screen uses today). */
export async function handleSubmitSchoolAttendance(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const user = getContextUser(context);
  try {
    const marks = normalizeMarks(params.records);
    const target = await resolveSchoolPeriodTarget(supabase, user.id, params);
    const roster = await getSchoolRoster(supabase, target.classId);
    await callAttendanceRpc(supabase, 'open_register', { p_kind: 'school', p_id: target.registerId, p_actor: user.id });
    const result = await callAttendanceRpc<{ counts: Record<string, number> }>(supabase, 'submit_school_register', {
      p_register_id: target.registerId, p_records: marks, p_expected_ids: roster.map(l => l.id),
      p_actor: user.id, p_educator_id: target.educatorId,
    });
    return apiSuccess({ submitted: true, registerId: target.registerId, counts: result?.counts }, context.request, { startTime });
  } catch (error) {
    return markingFailure(error, context, startTime);
  }
}

export async function handleGetProgramDetails(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { programId } = params;
  if (!programId) {
    return apiError(400, 'VALIDATION_ERROR', 'Missing programId', context.request, { startTime });
  }

  const { data: programData } = await supabase
    .from('programs')
    .select('name, department_id, departments(name)')
    .eq('id', programId)
    .single();

  return apiSuccess(programData, context.request, { startTime });
}

export async function handleGetFacultyName(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { educatorId } = params;
  if (!educatorId) {
    return apiError(400, 'VALIDATION_ERROR', 'Missing educatorId', context.request, { startTime });
  }

  const { data: facultyData, error: facultyError } = await supabase
    .from('college_lecturers')
    .select('first_name, last_name')
    .eq('id', educatorId)
    .single();

  if (facultyError) return apiDbError(facultyError, context.request, { startTime });
  return apiSuccess(facultyData, context.request, { startTime });
}

/** Submits a regular college session taught by the caller. Rows are built on the server from the session and the roster. */
export async function handleSubmitCollegeAttendance(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const user = getContextUser(context);
  try {
    const marks = normalizeMarks(params.records);
    const target = await resolveCollegeTarget(supabase, user.id, params.sessionId);
    const roster = await getCollegeRoster(supabase, target.session);
    await callAttendanceRpc(supabase, 'open_register', { p_kind: 'college', p_id: target.session.id, p_actor: user.id });
    const result = await callAttendanceRpc<{ counts: Record<string, number> }>(supabase, 'submit_college_session', {
      p_session_id: target.session.id, p_records: buildCollegeRecords(marks, roster),
      p_expected_ids: roster.map(l => l.id), p_actor: user.id,
    });
    return apiSuccess({ submitted: true, counts: result?.counts }, context.request, { startTime });
  } catch (error) {
    return markingFailure(error, context, startTime);
  }
}

export async function handleGetTimetableSlotId(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { educatorId, periodNumber, dayOfWeek, subjectName, classId } = params;
  if (!educatorId || periodNumber === undefined || dayOfWeek === undefined || !subjectName || !classId) {
    return apiError(400, 'VALIDATION_ERROR', 'Missing required parameters', context.request, { startTime });
  }

  const { data: slotData } = await supabase
    .from('timetable_slots')
    .select('id')
    .eq('educator_id', educatorId)
    .eq('period_number', periodNumber)
    .eq('day_of_week', dayOfWeek)
    .eq('subject_name', subjectName)
    .eq('class_id', classId)
    .maybeSingle();

  return apiSuccess({ slotId: slotData?.id || null }, context.request, { startTime });
}

export async function handleGetSchoolSchedule(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { educatorId, schoolId, dayOfWeek } = params;
  if (!educatorId || !schoolId) return apiError(400, 'VALIDATION_ERROR', 'Missing educatorId or schoolId', context.request, { startTime });

  try {
    const currentYear = new Date().getFullYear();
    const { data: timetables } = await supabase
      .from('timetables')
      .select('id')
      .eq('school_id', schoolId)
      .eq('academic_year', `${currentYear}-${currentYear + 1}`)
      .eq('status', 'published')
      .order('created_at', { ascending: false })
      .limit(1);

    if (!timetables || timetables.length === 0) {
      return apiSuccess({ slots: [] }, context.request, { startTime });
    }

    const { data: slots, error } = await supabase
      .from('timetable_slots')
      .select(`
        id,
        day_of_week,
        period_number,
        start_time,
        end_time,
        subject_name,
        room_number,
        class_id,
        school_classes (
          name,
          grade,
          section,
          current_learners
        )
      `)
      .eq('timetable_id', timetables[0].id)
      .eq('educator_id', educatorId)
      .eq('day_of_week', dayOfWeek)
      .order('period_number');

    if (error) return apiDbError(error, context.request, { startTime });
    return apiSuccess({ slots: slots || [] }, context.request, { startTime });
  } catch (error) {
    return apiDbError(error, context.request, { startTime });
  }
}

export async function handleGetCollegeSchedule(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { educatorId, collegeId, selectedDate } = params;
  if (!educatorId || !collegeId) return apiError(400, 'VALIDATION_ERROR', 'Missing educatorId or collegeId', context.request, { startTime });

  try {
    const { data: existingSessions, error: sessionsError } = await supabase
      .from('college_attendance_sessions')
      .select(`
        id,
        date,
        start_time,
        end_time,
        subject_name,
        subject_code,
        course_type,
        department_name,
        program_name,
        semester,
        section,
        academic_year,
        room_number,
        total_learners,
        present_count,
        absent_count,
        status
      `)
      .eq('faculty_id', educatorId)
      .eq('date', selectedDate)
      .eq('college_id', collegeId)
      .order('start_time');

    if (sessionsError) return apiDbError(sessionsError, context.request, { startTime });

    // Calculate actual learner counts for each session
    const sessionsWithCounts = await Promise.all((existingSessions || []).map(async (session: any) => {
      try {
        // Validate session has program_name
        if (!session.program_name) {
          logger.error('session_missing_program_name', new Error('Session missing program_name'), { 
            sessionId: session.id 
          });
          return {
            ...session,
            total_learners: session.total_learners || 0
          };
        }

        // Get program_id from program_name
        const { data: programData, error: programError } = await supabase
          .from('programs')
          .select('id')
          .eq('name', session.program_name)
          .single();

        if (programError) {
          logger.error('program_lookup_failed_for_session', programError, { 
            sessionId: session.id, 
            programName: session.program_name 
          });
          return {
            ...session,
            total_learners: session.total_learners || 0
          };
        }

        let actualLearnerCount = session.total_learners || 0;
        
        if (programData?.id) {
          const { count, error: countError } = await supabase
            .from('learners')
            .select('*', { count: 'exact', head: true })
            .eq('program_id', programData.id)
            .eq('semester', session.semester)
            .eq('section', session.section)
            .eq('is_deleted', false);

          if (countError) {
            logger.error('learner_count_failed_for_session', countError, { 
              sessionId: session.id, 
              programId: programData.id 
            });
          } else {
            actualLearnerCount = count || 0;
          }
        }

        return {
          ...session,
          total_learners: actualLearnerCount
        };
      } catch (error) {
        logger.error('session_count_calculation_failed', error, { sessionId: session.id });
        // Return session with fallback count on individual failure
        return {
          ...session,
          total_learners: session.total_learners || 0
        };
      }
    }));

    return apiSuccess({ sessions: sessionsWithCounts }, context.request, { startTime });
  } catch (error) {
    return apiDbError(error, context.request, { startTime });
  }
}

export async function handleProcessSchoolSlots(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { schoolId, classIds, selectedDate } = params;
  if (!schoolId || !classIds?.length) return apiError(400, 'VALIDATION_ERROR', 'Missing schoolId or classIds', context.request, { startTime });

  try {
    const { data: allLearners } = await supabase
      .from('learners')
      .select('id, school_class_id')
      .in('school_class_id', classIds)
      .eq('is_deleted', false);

    const learnersByClass: Record<string, string[]> = {};
    allLearners?.forEach(learner => {
      if (!learnersByClass[learner.school_class_id]) {
        learnersByClass[learner.school_class_id] = [];
      }
      learnersByClass[learner.school_class_id].push(learner.id);
    });

    const allLearnerIds = allLearners?.map(s => s.id) || [];
    const { data: attendanceRecords } = allLearnerIds.length > 0 ? await supabase
      .from('attendance_records')
      .select('learner_id, slot_id').is('assessment_id',null)
      .eq('school_id', schoolId)
      .eq('date', selectedDate)
      .in('learner_id', allLearnerIds)
      .not('slot_id', 'is', null) : { data: [] };

    return apiSuccess({
      learnersByClass,
      attendanceRecords: attendanceRecords || []
    }, context.request, { startTime });
  } catch (error) {
    return apiDbError(error, context.request, { startTime });
  }
}

/**
 * Read-only view of a period's class list and saved marks (used to show a submitted or locked register).
 * Only an educator who may work with this slot on this date can read it. The school comes from the educator's
 * own record, never from the request, and the class must be the slot's class.
 */
export async function handleStartSchoolAttendanceSession(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const user = getContextUser(context);

  try {
    const slotId = requireUuid(params?.slotId, 'slotId');
    const classId = requireUuid(params?.classId, 'classId');
    const selectedDate = requireDate(params?.selectedDate);
    const { educator, slot } = await authorizeSchoolSlot(supabase, user.id, slotId, selectedDate);
    if (slot.class_id !== classId) throw new MarkingError(403, 'FORBIDDEN', 'This class does not belong to the slot');

    const { data: classlearners, error: classError } = await supabase
      .from('learners')
      .select('id')
      .eq('school_class_id', slot.class_id)
      .eq('is_deleted', false);
    if (classError) return apiDbError(classError, context.request, { startTime });

    const classLearnerIds = classlearners?.map(s => s.id) || [];

    const { data: existingRecords, error: recordsError } = await supabase
      .from('attendance_records')
      .select('*').is('assessment_id',null)
      .eq('school_id', educator.school_id)
      .eq('date', selectedDate)
      .eq('slot_id', slot.id)
      .in('learner_id', classLearnerIds);
    if (recordsError) return apiDbError(recordsError, context.request, { startTime });

    const { data: learners, error } = await supabase
      .from('learners')
      .select('id, name, roll_number, grade, section, profilePicture')
      .eq('school_class_id', slot.class_id)
      .eq('is_deleted', false)
      .order('roll_number');

    if (error) return apiDbError(error, context.request, { startTime });

    return apiSuccess({
      learners: learners || [],
      existingRecords: existingRecords || [],
      pendingCorrectionRecordIds: await pendingCorrectionIds(supabase, 'school', (existingRecords || []).map((r: any) => r.id)),
      correctionOutcomes: await correctionOutcomes(supabase, 'school', (existingRecords || []).map((r: any) => r.id)),
      isSubmitted: (existingRecords && existingRecords.length > 0),
      onLeaveLearnerIds: await approvedLeaveLearnerIds(supabase, (learners || []).map((l: any) => l.id), selectedDate),
    }, context.request, { startTime });
  } catch (error) {
    return markingFailure(error, context, startTime);
  }
}

/**
 * An educator asks for a correction to a SUBMITTED mark of their own register or session (PRD 9.1). Only the proposed
 * status and the reason are taken from the request; the original value is read from the record. The request waits for
 * an admin, who is never the requester. Send kind ('school' or 'college'), recordId, newStatus and reason.
 */
export async function handleRequestAttendanceCorrection(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const user = getContextUser(context);
  try {
    const recordId = requireUuid(params?.recordId, 'recordId');
    if (params?.kind !== 'school' && params?.kind !== 'college') throw new MarkingError(400, 'VALIDATION_ERROR', 'kind must be school or college');
    const asked = { newStatus: params.newStatus, reason: params.reason, evidenceRef: params.evidenceRef };

    if (params.kind === 'college') {
      const record = await supabase.from('college_attendance_records').select('id, status, decision_code, session_id').eq('id', recordId).maybeSingle();
      if (record.error) throw record.error;
      if (!record.data) throw new MarkingError(404, 'NOT_FOUND', 'Attendance record not found');
      // Same check as marking: the lecturer the session belongs to.
      const { session } = await resolveCollegeTarget(supabase, user.id, record.data.session_id);
      const correction = await createCorrectionRequest(supabase, 'college_record_id', {
        id: record.data.id, status: record.data.status ?? null, decision: record.data.decision_code ?? null,
        registerId: session.id, registerState: session.state ?? null,
      }, asked, user.id);
      return apiSuccess({ correction }, context.request, { startTime });
    }

    const record = await supabase.from('attendance_records').select('id, status, decision_code, register_id').eq('id', recordId).maybeSingle();
    if (record.error) throw record.error;
    if (!record.data) throw new MarkingError(404, 'NOT_FOUND', 'Attendance record not found');
    if (!record.data.register_id) throw new MarkingError(403, 'FORBIDDEN', 'This record does not belong to a register you are assigned to');
    const register = await supabase.from('attendance_registers').select('id, state, slot_id, class_id, register_date').eq('id', record.data.register_id).maybeSingle();
    if (register.error) throw register.error;
    if (!register.data || !register.data.slot_id) throw new MarkingError(403, 'FORBIDDEN', 'This record does not belong to a register you are assigned to');
    // Same check as marking: the slot's educator, or an assignment to the class that covers the date.
    const { slot } = await authorizeSchoolSlot(supabase, user.id, register.data.slot_id, register.data.register_date);
    if (slot.class_id !== register.data.class_id) throw new MarkingError(403, 'FORBIDDEN', 'This register is outside your assignment');
    const correction = await createCorrectionRequest(supabase, 'school_record_id', {
      id: record.data.id, status: record.data.status ?? null, decision: record.data.decision_code ?? null,
      registerId: register.data.id, registerState: register.data.state ?? null,
    }, asked, user.id);
    return apiSuccess({ correction }, context.request, { startTime });
  } catch (error) {
    return markingFailure(error, context, startTime);
  }
}

/**
 * Read-only view of a college session's class list and saved marks (used to show a submitted or locked session).
 * Only the lecturer the session belongs to can read it, with the same check as marking. The session date comes from
 * the session itself; the date and class sent by the screen are not used.
 */
export async function handleStartCollegeAttendanceSession(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const user = getContextUser(context);
  let sessionId: string | undefined;

  try {
    sessionId = requireUuid(params?.sessionId, 'sessionId');
    const { session } = await resolveCollegeTarget(supabase, user.id, sessionId);

    const { data: existingRecords, error: recordsError } = await supabase
      .from('college_attendance_records')
      .select('*')
      .eq('session_id', session.id)
      .eq('date', session.date);
    if (recordsError) return apiDbError(recordsError, context.request, { startTime });

    logger.debug('college_existing_records_fetched', {
      sessionId,
      count: existingRecords?.length || 0,
    });

    // The session must say which program it is for.
    let programId: string | null = session.program_id ?? null;
    if (!programId) {
      if (!session.program_name) {
        logger.error('college_session_missing_program', new Error('Session missing program_name'), { sessionId, session });
        return apiError(400, 'VALIDATION_ERROR', 'Session is missing program information', context.request, { startTime });
      }
      const { data: program, error: programError } = await supabase
        .from('programs')
        .select('id')
        .eq('name', session.program_name)
        .maybeSingle();

      if (!program) {
        logger.error('college_program_not_found', programError, { sessionId, programName: session.program_name });
        return apiError(404, 'NOT_FOUND', `Program not found: ${session.program_name}`, context.request, { startTime });
      }
      programId = program.id;
    }

    // Now query learners using the correct program_id
    const { data: learners, error: learnersError } = await supabase
      .from('learners')
      .select('id, name, roll_number, grade, section, profilePicture')
      .eq('is_deleted', false)
      .eq('program_id', programId)
      .eq('semester', session.semester)
      .eq('section', session.section)
      .order('roll_number');

    if (learnersError) {
      logger.error('college_learners_fetch_failed', learnersError, { sessionId, programId });
      return apiDbError(learnersError, context.request, { startTime });
    }

    const result = {
      existingRecords: existingRecords || [],
      pendingCorrectionRecordIds: await pendingCorrectionIds(supabase, 'college', (existingRecords || []).map((r: any) => r.id)),
      correctionOutcomes: await correctionOutcomes(supabase, 'college', (existingRecords || []).map((r: any) => r.id)),
      isSubmitted: (existingRecords && existingRecords.length > 0),
      onLeaveLearnerIds: await approvedLeaveLearnerIds(supabase, (learners || []).map((l: any) => l.id), session.date),
      learners: (learners || []).map((s: any) => ({
        id: s.id,
        name: s.name,
        roll_number: s.roll_number || 'N/A',
        grade: `Semester ${session.semester}`,
        section: s.section || session.section,
        profilePicture: s.profilePicture
      }))
    };
    return apiSuccess(result, context.request, { startTime });
  } catch (error) {
    if (!(error instanceof MarkingError)) logger.error('college_attendance_session_start_exception', error, { sessionId });
    return markingFailure(error, context, startTime);
  }
}
