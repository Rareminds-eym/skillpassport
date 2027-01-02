import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../lib/types';
import { getContextUser, withAuth } from '../../lib/auth';
import { apiDbError, apiError, apiSuccess } from '../../lib/response';
import { getServiceClient } from '../../lib/supabase';
import { COURSE_CATALOG_SELECT, presentCatalogCourse } from '../../lib/course-catalog';
import { CurricularAccessError, resolveCurricularScope } from '../../lib/curricular-access';
import { readAllRows } from '../../lib/read-all-rows';
import { staffNames } from '../../lib/attendance-history';
import { publishErpNotification } from '../../lib/college-erp-notifications';
import { COMPETITION_SCORE_ERROR, isValidCompetitionScore } from '../../../src/shared/lib/validation/competitionScore';
import { validateCompetitionSchedule } from '../../../shared/competitionSchedule';

interface AssessmentLearnerRow {
  id: string;
  user_id: string | null;
  name: string | null;
  email: string | null;
  enrollmentNumber: string | null;
  grade: string | null;
  program_id: string | null;
  programs: { name: string } | { name: string }[] | null;
}

export const onRequestPost = withAuth(async (context: AuthenticatedContext) => {
  const supabase = getServiceClient(context.env);
  let body: any;
  try {
    body = await context.request.json();
  } catch {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON body', context.request);
  }

  const { action } = body;
  try {
    // Saves retain their early payload validation and resolve their own scope.
    if (!['saveCompetitionResults', 'saveCertificates', 'generateCompetitionCertificates', 'getCurricularLearners'].includes(action)) {
      const scope = await resolveCurricularScope(supabase, context);
      if (body.schoolId != null && body.schoolId !== scope.schoolId) {
        return apiError(403, 'FORBIDDEN', 'School is outside your scope.', context.request);
      }
      const educatorActions = ['initUser', 'fetchSchoolId', 'findClassId', 'fetchClasses', 'fetchEducators',
        'fetchLearners', 'fetchCourses', 'fetchBrowseCourses', 'fetchAssessmentResults', 'fetchAttendance',
        'fetchAttendanceLearners', 'getCompetitionRegistrations', 'getCompetitionResults', 'fetchCompetitionCertificates',
        'fetchSkillBadges', 'fetchSkillCurricular', 'getEducatorAndSchool', 'getEducatorUserId', 'testConnection'];
      if (scope.type !== 'admin' && !educatorActions.includes(action)) {
        return apiError(403, 'FORBIDDEN', 'School administration required.', context.request);
      }
      body.schoolId = scope.schoolId;
      const denied = await authorizeSchoolActionRecords(supabase, context, action, body, scope.schoolId);
      if (denied) return denied;
    }
    switch (action) {
      // --- Shared / Init ---
      case 'initUser': return handleInitUser(supabase, context, body);
      case 'fetchSchoolId': return handleFetchSchoolId(supabase, context, body);
      case 'findClassId': return handleFindClassId(supabase, context, body);

      // --- Dashboard ---
      case 'fetchDashboardData': return handleFetchDashboardData(supabase, context, body);

      // --- Class Management ---
      case 'fetchClasses': return handleFetchClasses(supabase, context, body);
      case 'fetchEducators': return handleFetchEducators(supabase, context, body);
      case 'fetchLearners': return handleFetchLearners(supabase, context, body);
      case 'createClass': return handleCreateClass(supabase, context, body);
      case 'updateClass': return await handleUpdateClass(supabase, context, body);
      case 'deleteClass': return handleDeleteClass(supabase, context, body);

      // --- Courses ---
      case 'fetchCourses': return handleFetchCourses(supabase, context, body);
      case 'deleteCourse': return handleDeleteCourse(supabase, context, body);
      case 'updateCourseEducator': return handleUpdateCourseEducator(supabase, context, body);

      // --- Assessment Results ---
      case 'fetchAssessmentResults': return handleFetchAssessmentResults(supabase, context, body);
      case 'testConnection': return handleTestConnection(supabase, context, body);

      // --- Attendance Reports ---
      case 'fetchAttendance': return handleFetchAttendance(supabase, context, body);
      case 'fetchAttendanceLearners': return handleFetchAttendanceLearners(supabase, context, body);

      // --- Browse Courses ---
      case 'fetchBrowseCourses': return handleFetchBrowseCourses(supabase, context, body);

      // --- Learner Reports ---
      case 'fetchLearnerReports': return handleFetchLearnerReports(supabase, context, body);

      // --- Lesson Plan Approvals ---
      case 'fetchPendingLessonPlans': return handleFetchPendingLessonPlans(supabase, context, body);
      case 'approveLessonPlan': return handleApproveLessonPlan(supabase, context, body);
      case 'rejectLessonPlan': return handleRejectLessonPlan(supabase, context, body);
      case 'requestLessonPlanRevision': return handleRequestLessonPlanRevision(supabase, context, body);

      // --- Library ---
      case 'fetchLibraryData': return handleFetchLibraryData(supabase, context, body);
      case 'getLibraryCategories': return handleGetLibraryCategories(supabase, context, body);
      case 'addLibraryBook': return handleAddLibraryBook(supabase, context, body);
      case 'updateLibraryBook': return handleUpdateLibraryBook(supabase, context, body);
      case 'deleteLibraryBook': return handleDeleteLibraryBook(supabase, context, body);
      case 'getLibraryHistory': return handleGetLibraryHistory(supabase, context, body);
      case 'getOverdueBooks': return handleGetOverdueBooks(supabase, context, body);
      case 'issueBook': return handleIssueBook(supabase, context, body);
      case 'renewBook': return handleRenewBook(supabase, context, body);
      case 'returnBook': return handleReturnBook(supabase, context, body);
      case 'markBookOverdue': return handleMarkBookOverdue(supabase, context, body);

      // --- Skill Badges ---
      case 'fetchSkillBadges': return handleFetchSkillBadges(supabase, context, body);
      case 'fetchCompetitionCertificates': return handleFetchCompetitionCertificates(supabase, context, body);
      case 'getCompetitionRegistrations': return handleGetCompetitionRegistrations(supabase, context, body);
      case 'getCompetitionResults': return handleGetCompetitionResults(supabase, context, body);
      case 'generateCompetitionCertificates': return await handleGenerateCompetitionCertificates(supabase, context, body);
      case 'saveCompetitionResults': return await handleSaveCompetitionResults(supabase, context, body);
      case 'updateCompetitionStatus': return handleUpdateCompetitionStatus(supabase, context, body);
      case 'saveCertificates': return await handleSaveCertificates(supabase, context, body);
      case 'deleteCertificate': return handleDeleteCertificate(supabase, context, body);
      case 'getEducatorAndSchool': return handleGetEducatorAndSchool(supabase, context, body);
      case 'getCurricularLearners': return handleGetCurricularLearners(supabase, context, body);
      case 'saveSkillBadgeCerts': return handleSaveSkillBadgeCerts(supabase, context, body);

      // --- Skill Curricular ---
      case 'fetchSkillCurricular': return handleFetchSkillCurricular(supabase, context, body);

      // --- Educator / Learner Communication (school_id lookup) ---
      case 'fetchCommunicationSchoolData': return handleFetchCommunicationSchoolData(supabase, context, body);
      case 'fetchActiveLearnerConversations': return handleFetchActiveLearnerConversations(supabase, context, body);
      case 'fetchArchivedLearnerConversations': return handleFetchArchivedLearnerConversations(supabase, context, body);
      case 'fetchActiveEducatorConversations': return handleFetchActiveEducatorConversations(supabase, context, body);
      case 'fetchArchivedEducatorConversations': return handleFetchArchivedEducatorConversations(supabase, context, body);
      case 'getEducatorUserId': return handleGetEducatorUserId(supabase, context, body);

      default:
        return apiError(400, 'VALIDATION_ERROR', `Unknown action: ${action}`, context.request);
    }
  } catch (error) {
    if (error instanceof CurricularAccessError) return apiError(error.status, error.code, error.message, context.request);
    console.error('[SchoolAdmin/Actions] Error:', error);
    return apiError(500, 'INTERNAL_ERROR', error instanceof Error ? error.message : 'Unknown error', context.request);
  }
});

// ──────────────────────────────────────────────
// Shared helpers
// ──────────────────────────────────────────────

async function authorizeSchoolActionRecords(db: any, context: AuthenticatedContext, action: string, body: any, schoolId: string): Promise<Response | null> {
  const owned = async (table: string, key: string, id: unknown) => {
    if (typeof id !== 'string' || !id.trim()) return apiError(400, 'VALIDATION_ERROR', 'Record ID is required.', context.request);
    const found = await db.from(table).select(key).eq(key, id).eq('school_id', schoolId).maybeSingle();
    if (found.error) return apiDbError(found.error, context.request);
    return found.data ? null : apiError(403, 'FORBIDDEN', 'Record is outside your school.', context.request);
  };
  const targets: Record<string, [string, string, unknown][]> = {
    updateClass: [['school_classes', 'id', body.id]], deleteClass: [['school_classes', 'id', body.id]],
    deleteCourse: [['courses', 'course_id', body.courseId]],
    updateCourseEducator: [['courses', 'course_id', body.courseId], ['school_educators', 'id', body.educatorId]],
    getEducatorUserId: [['school_educators', 'id', body.educatorId]],
    updateLibraryBook: [['library_books_school', 'id', body.bookId]], deleteLibraryBook: [['library_books_school', 'id', body.bookId]],
    renewBook: [['library_book_issues_school', 'id', body.issueId]], returnBook: [['library_book_issues_school', 'id', body.issueId]],
    markBookOverdue: [['library_book_issues_school', 'id', body.issueId]],
    issueBook: [['library_books_school', 'id', body.issueData?.book_id], ['learners', 'id', body.issueData?.learner_id]],
  };
  for (const [table, key, id] of targets[action] || []) {
    const denied = await owned(table, key, id);
    if (denied) return denied;
  }
  if (['approveLessonPlan', 'rejectLessonPlan', 'requestLessonPlanRevision'].includes(action)) {
    const plan = await db.from('lesson_plans').select('class_id').eq('id', body.planId).maybeSingle();
    if (plan.error) return apiDbError(plan.error, context.request);
    const denied = await owned('school_classes', 'id', plan.data?.class_id);
    if (denied) return denied;
    // Retain the validated class on the write predicate as well.
    body.authorizedClassId = plan.data.class_id;
  }
  return null;
}

async function handleInitUser(supabase: any, context: AuthenticatedContext, body: any) {
  const user = getContextUser(context);
  const result: any = { userId: user.id };

  // §7.3 fix (task 12.1): authorize from the verified JWT roles (canonical SSO
  // source) instead of the app-DB shadow `users.role` column. `school_admin` is
  // a canonical SSO role, so this is a JWT-role authorization read.
  result.isSchoolAdmin = user.roles.includes('school_admin');

  const { data: educator, error } = await supabase.from('school_educators').select('id, school_id')
    .eq('user_id', user.id).eq('school_id', body.schoolId).eq('account_status', 'active').maybeSingle();
  if (error) return apiDbError(error, context.request);
  result.educatorData = educator || { id: user.id, school_id: body.schoolId };

  return apiSuccess(result, context.request);
}

async function handleFetchSchoolId(supabase: any, context: AuthenticatedContext, body: any) {
  return apiSuccess({ schoolId: body.schoolId }, context.request);
}

async function handleFindClassId(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId, grade, academicYear } = body;
  let classData: any = null;

  if (schoolId) {
    const { data } = await supabase.from('school_classes').select('id').eq('school_id', schoolId).eq('grade', grade).eq('academic_year', academicYear).limit(1);
    classData = data?.[0] || null;
  }

  return apiSuccess({ classId: classData?.id || null, schoolId: classData?.school_id || schoolId }, context.request);
}

// ──────────────────────────────────────────────
// Dashboard
// ──────────────────────────────────────────────

async function handleFetchDashboardData(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId } = body;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);

  const { data: coursesData } = await supabase.from('courses').select('course_id, title, category, duration, status, created_at, enrollment_count').eq('school_id', schoolId).order('created_at', { ascending: false });

  const courseIds = (coursesData || []).map((c: any) => c.course_id).filter(Boolean);
  let enrollmentsData: any[] = [];
  if (courseIds.length > 0) {
    const { data: ed } = await supabase.from('course_enrollments').select('course_id, learner_id, learner_name, status, progress, enrolled_at, last_accessed').in('course_id', courseIds).order('enrolled_at', { ascending: false });
    enrollmentsData = ed || [];
  }

  const { data: attendanceData } = await supabase.from('attendance_records').select('learner_id, status, date, created_at').is('assessment_id',null).eq('school_id', schoolId).gte('date', new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0]).order('created_at', { ascending: false }).limit(10);

  const { data: learnersData } = await supabase.from('learners').select('id, name, created_at, grade, section').eq('school_id', schoolId).gte('created_at', new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()).order('created_at', { ascending: false }).limit(5);

  return apiSuccess({ courses: coursesData || [], enrollments: enrollmentsData, attendance: attendanceData || [], learners: learnersData || [] }, context.request);
}

// ──────────────────────────────────────────────
// Class Management
// ──────────────────────────────────────────────

async function handleFetchClasses(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId } = body;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);

  const { data, error } = await supabase.from('school_classes').select('*').eq('school_id', schoolId).order('created_at', { ascending: false });
  if (error) throw error;

  const enriched = await Promise.all((data || []).map(async (cls: any) => {
    const { data: classlearners } = await supabase.from('learners').select('id, name, email, updated_at').eq('school_id', schoolId).eq('school_class_id', cls.id).eq('is_deleted', false);
    const learnerCount = classlearners?.length || 0;
    if (cls.current_learners !== learnerCount) {
      await supabase.from('school_classes').update({ current_learners: learnerCount }).eq('id', cls.id);
    }
    // Fetch educator assignments from school_educator_class_assignments joined with school_educators
    const { data: assignments } = await supabase
      .from('school_educator_class_assignments')
      .select('id, subject, is_primary, educator_id, school_educators(id, first_name, last_name, email)')
      .eq('class_id', cls.id);
    const meta = cls.metadata || {};
    return {
      ...cls,
      current_learners: learnerCount,
      learners: classlearners || [],
      avg_progress: 0,
      performance_band: 'N/A',
      skillAreas: meta.skillAreas || [],
      educator: meta.educator || '',
      educatorEmail: meta.educatorEmail || '',
      assignments: assignments || [],
    };
  }));

  return apiSuccess(enriched, context.request);
}

async function handleFetchEducators(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId } = body;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);

  const { data, error } = await supabase.from('school_educators').select('id, first_name, last_name, email').eq('school_id', schoolId).eq('account_status', 'active');
  if (error) throw error;
  return apiSuccess(data || [], context.request);
}

async function handleFetchLearners(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId } = body;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);

  const { data, error } = await supabase.from('learners').select('id, name, email, school_class_id, roll_number, grade, section, contactNumber').eq('school_id', schoolId).eq('is_deleted', false);
  if (error) throw error;
  return apiSuccess(data || [], context.request);
}

async function handleCreateClass(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId, name, grade, section, academicYear, maxLearners, skills } = body;
  if (!schoolId || !name || !grade || !section || !academicYear) {
    return apiError(400, 'VALIDATION_ERROR', 'schoolId, name, grade, section, academicYear are required', context.request);
  }

  const { data, error } = await supabase.from('school_classes').insert([{ school_id: schoolId, name, grade, section, academic_year: academicYear, max_learners: maxLearners || 40, current_learners: 0, account_status: 'active', metadata: { skillAreas: skills || [] } }]).select();
  if (error) throw error;
  return apiSuccess(data, context.request);
}

async function handleUpdateClass(supabase: any, context: AuthenticatedContext, body: any) {
  const { id, name, grade, section, academicYear, maxLearners, skills } = body;
  if (!id) return apiError(400, 'VALIDATION_ERROR', 'id is required', context.request);

  const updateData: any = { name, grade, section, academic_year: academicYear, max_learners: maxLearners, updated_at: new Date().toISOString() };
  if (skills !== undefined) {
    updateData.metadata = { skillAreas: skills };
  }

  const { error } = await supabase.from('school_classes').update(updateData).eq('id', id).eq('school_id', body.schoolId);
  if (error) throw error;
  return apiSuccess({ success: true }, context.request);
}

async function handleDeleteClass(supabase: any, context: AuthenticatedContext, body: any) {
  const { id } = body;
  if (!id) return apiError(400, 'VALIDATION_ERROR', 'id is required', context.request);

  const { error } = await supabase.from('school_classes').delete().eq('id', id).eq('school_id', body.schoolId);
  if (error) throw error;
  return apiSuccess({ success: true }, context.request);
}

// ──────────────────────────────────────────────
// Courses
// ──────────────────────────────────────────────

async function handleFetchCourses(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId } = body;

  let query = supabase.from('courses').select('*');
  if (schoolId) query = query.eq('school_id', schoolId);
  query = query.order('created_at', { ascending: false });

  const { data, error } = await query;
  if (error) throw error;
  return apiSuccess(data || [], context.request);
}

async function handleDeleteCourse(supabase: any, context: AuthenticatedContext, body: any) {
  const { courseId } = body;
  if (!courseId) return apiError(400, 'VALIDATION_ERROR', 'courseId is required', context.request);

  const { error } = await supabase.from('courses').update({ deleted_at: new Date().toISOString() }).eq('course_id', courseId).eq('school_id', body.schoolId);
  if (error) throw error;
  return apiSuccess({ success: true }, context.request);
}

async function handleUpdateCourseEducator(supabase: any, context: AuthenticatedContext, body: any) {
  const { courseId, educatorId, educatorName } = body;
  if (!courseId || !educatorId) return apiError(400, 'VALIDATION_ERROR', 'courseId and educatorId are required', context.request);
  const { error } = await supabase.from('courses').update({ educator_id: educatorId, educator_name: educatorName, updated_at: new Date().toISOString() }).eq('course_id', courseId).eq('school_id', body.schoolId);
  if (error) throw error;
  return apiSuccess({ success: true }, context.request);
}

// ──────────────────────────────────────────────
// Assessment Results
// ──────────────────────────────────────────────

async function handleFetchAssessmentResults(supabase: any, context: AuthenticatedContext, body: any) {
  const user = getContextUser(context);
  if (!user.id && !user.email) return apiError(400, 'VALIDATION_ERROR', 'User email not found', context.request);

  const { data: org, error: orgError } = await supabase.from('organizations').select('id, name').eq('id', body.schoolId).maybeSingle();
  if (orgError) return apiDbError(orgError, context.request);
  if (!org) return apiSuccess({ schoolName: '', results: [] }, context.request);

  const { data: learnersData } = await supabase.from('learners').select('id, user_id, name, email, enrollmentNumber, grade, program_id, programs(id, name)').eq('school_id', org.id);

  if (!learnersData || learnersData.length === 0) return apiSuccess({ schoolName: org.name, results: [] }, context.request);

  const learnerIds = (learnersData as AssessmentLearnerRow[]).map((s) => s.id);
  const learnerMap = new Map((learnersData as AssessmentLearnerRow[]).map((s) => [s.id, s]));

  const { data: results, error: fetchError } = await supabase.from('personal_assessment_results').select('id, learner_id, grade_level, stream_id, riasec_code, riasec_scores, aptitude_overall, aptitude_scores, employability_readiness, knowledge_score, status, created_at, career_fit, skill_gap, gemini_results, overall_summary, platform_courses, roadmap, profile_snapshot, personal_assessment_streams(name)').in('learner_id', learnerIds).order('created_at', { ascending: false });
  if (fetchError) throw fetchError;

  const enriched = (results || []).map((r: any) => {
    const learner = learnerMap.get(r.learner_id);
    const prog = learner?.programs;
    const progName = Array.isArray(prog) ? (prog[0]?.name || null) : (prog?.name || null);
    const streamName = r.personal_assessment_streams ? (Array.isArray(r.personal_assessment_streams) ? r.personal_assessment_streams[0]?.name : r.personal_assessment_streams.name) : null;
    return { ...r, learner_name: learner?.name || null, learner_email: learner?.email || null, school_id: org.id, school_name: org.name, enrollmentNumber: learner?.enrollmentNumber || null, learner_grade: learner?.grade || null, program_id: learner?.program_id || null, program_name: progName, stream_name: streamName };
  });

  return apiSuccess({ schoolName: org.name, results: enriched }, context.request);
}

async function handleTestConnection(supabase: any, context: AuthenticatedContext, body: any) {
  const { data } = await supabase.from('organizations').select('count').limit(1);
  return apiSuccess({ connected: !!data }, context.request);
}

// ──────────────────────────────────────────────
// Attendance Reports
// ──────────────────────────────────────────────

async function handleFetchAttendance(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId } = body;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);

  // The whole history, read in pages: one request stops at the server's row limit.
  const data = await readAllRows<any>(supabase.from('attendance_records').select('*').is('assessment_id',null).eq('school_id', schoolId).order('date', { ascending: false }).order('id'));
  const learnersData = await readAllRows<any>(supabase.from('learners').select('id, name, roll_number, grade, section').eq('school_id', schoolId).order('id'));
  const markers = await staffNames(supabase, data.map((record: any) => record.marked_by));

  const learnerMap = new Map();
  learnersData.forEach((s: any) => learnerMap.set(s.id, s));

  const records = data.map((record: any) => {
    const learner = learnerMap.get(record.learner_id);
    return { id: record.id, learnerId: record.learner_id, learnerName: learner?.name || 'Unknown', rollNumber: learner?.roll_number || 'N/A', class: learner?.grade || 'N/A', section: learner?.section || 'N/A', date: record.date, status: record.status, timeIn: record.time_in, timeOut: record.time_out, remarks: record.remarks, teacher: record.marked_by ? markers[record.marked_by] ?? 'Unknown' : 'Not recorded', source: record.mode || 'manual' };
  });

  return apiSuccess(records, context.request);
}

async function handleFetchAttendanceLearners(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId } = body;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);

  const { data, error } = await supabase.from('learners').select('id, roll_number, name, grade, section, email, contactNumber').eq('school_id', schoolId);
  if (error) throw error;

  const learners = (data || []).map((s: any) => ({ id: s.id, rollNumber: s.roll_number || 'N/A', name: s.name, class: s.grade || 'N/A', section: s.section || 'N/A', email: s.email, phone: s.contactNumber || 'N/A' }));
  return apiSuccess(learners, context.request);
}

// ──────────────────────────────────────────────
// Browse Courses
// ──────────────────────────────────────────────

async function handleFetchBrowseCourses(supabase: any, context: AuthenticatedContext, body: any) {
  const { data, error } = await supabase.from('courses').select(COURSE_CATALOG_SELECT).in('status', ['Active', 'Upcoming']).is('deleted_at', null).order('created_at', { ascending: false });
  if (error) throw error;
  return apiSuccess((data || []).map(presentCatalogCourse), context.request);
}

// ──────────────────────────────────────────────
// Learner Reports
// ──────────────────────────────────────────────

async function handleFetchLearnerReports(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId } = body;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);

  const { data: learnersData, error: learnersError } = await supabase.from('learners').select('id, name, roll_number, grade, section, extended:learner_management_records(enrollment_number)').eq('school_id', schoolId);
  if (learnersError) throw learnersError;

  const enriched = await Promise.all((learnersData || []).map(async (learner: any) => {
    const { data: assessments } = await supabase.from('skill_assessments').select('score, max_score').eq('learner_id', learner.id).eq('school_id', schoolId);
    const avgScore = assessments && assessments.length > 0 ? assessments.reduce((sum: number, a: any) => sum + (a.score / a.max_score * 100), 0) / assessments.length : 0;
    return { id: learner.id, name: learner.name, rollNumber: learner.roll_number || 'N/A', class: learner.grade || 'N/A', section: learner.section || 'N/A', enrollmentNumber: learner.extended?.enrollment_number || 'N/A', assessmentCount: assessments?.length || 0, averageScore: avgScore };
  }));

  return apiSuccess(enriched, context.request);
}

// ──────────────────────────────────────────────
// Lesson Plan Approvals
// ──────────────────────────────────────────────

async function handleFetchPendingLessonPlans(supabase: any, context: AuthenticatedContext, body: any) {
  const classes = await supabase.from('school_classes').select('id').eq('school_id', body.schoolId);
  if (classes.error) return apiDbError(classes.error, context.request);
  const classIds = (classes.data || []).map((row: any) => row.id);
  if (!classIds.length) return apiSuccess([], context.request);
  const { data, error } = await supabase.from('lesson_plans').select('*, teachers!inner(first_name, last_name)').in('class_id', classIds).in('status', ['submitted', 'revision_required']).order('submitted_at', { ascending: true });
  if (error) throw error;

  const formatted = (data || []).map((lp: any) => ({ ...lp, teacher_name: `${lp.teachers.first_name} ${lp.teachers.last_name}` }));
  return apiSuccess(formatted, context.request);
}

async function handleApproveLessonPlan(supabase: any, context: AuthenticatedContext, body: any) {
  const { planId, reviewComments } = body;
  const user = getContextUser(context);
  if (!planId) return apiError(400, 'VALIDATION_ERROR', 'planId is required', context.request);

  const { error } = await supabase.from('lesson_plans').update({ status: 'approved', reviewed_by: user.id, reviewed_at: new Date().toISOString(), review_comments: reviewComments || 'Approved' }).eq('id', planId).eq('class_id', body.authorizedClassId);
  if (error) throw error;
  return apiSuccess({ success: true }, context.request);
}

async function handleRejectLessonPlan(supabase: any, context: AuthenticatedContext, body: any) {
  const { planId, reviewComments } = body;
  const user = getContextUser(context);
  if (!planId) return apiError(400, 'VALIDATION_ERROR', 'planId is required', context.request);
  if (!reviewComments?.trim()) return apiError(400, 'VALIDATION_ERROR', 'reviewComments required for rejection', context.request);

  const { error } = await supabase.from('lesson_plans').update({ status: 'rejected', reviewed_by: user.id, reviewed_at: new Date().toISOString(), review_comments: reviewComments }).eq('id', planId).eq('class_id', body.authorizedClassId);
  if (error) throw error;
  return apiSuccess({ success: true }, context.request);
}

async function handleRequestLessonPlanRevision(supabase: any, context: AuthenticatedContext, body: any) {
  const { planId, reviewComments } = body;
  const user = getContextUser(context);
  if (!planId) return apiError(400, 'VALIDATION_ERROR', 'planId is required', context.request);
  if (!reviewComments?.trim()) return apiError(400, 'VALIDATION_ERROR', 'reviewComments required for revision', context.request);

  const { error } = await supabase.from('lesson_plans').update({ status: 'revision_required', reviewed_by: user.id, reviewed_at: new Date().toISOString(), review_comments: reviewComments }).eq('id', planId).eq('class_id', body.authorizedClassId);
  if (error) throw error;
  return apiSuccess({ success: true }, context.request);
}

// ──────────────────────────────────────────────
// Library
// ──────────────────────────────────────────────

async function handleFetchLibraryData(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId } = body;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);

  const { data: booksData, error: booksError } = await supabase
    .from('library_books_school')
    .select('*')
    .eq('school_id', schoolId)
    .order('created_at', { ascending: false });
  if (booksError) throw booksError;

  const { data: issuesData, error: issuesError } = await supabase
    .from('library_book_issues_school')
    .select('*, book:library_books_school(*)')
    .eq('school_id', schoolId)
    .order('issue_date', { ascending: false });
  if (issuesError) throw issuesError;

  const { data: categoriesData } = await supabase
    .from('library_categories_school')
    .select('*')
    .eq('school_id', schoolId)
    .order('name');

  const books = booksData || [];
  const issues = issuesData || [];
  const now = Date.now();
  const stats = {
    total_books: books.length,
    total_copies: books.reduce((sum: number, b: any) => sum + (b.total_copies || 0), 0),
    available_copies: books.reduce((sum: number, b: any) => sum + (b.available_copies || 0), 0),
    currently_issued: issues.filter((i: any) => i.status === 'issued' && !i.return_date).length,
    overdue_count: issues.filter((i: any) => !i.return_date && i.due_date && new Date(i.due_date).getTime() < now).length,
    total_pending_fines: issues.reduce((sum: number, i: any) => sum + (i.fine_paid ? 0 : (i.fine_amount || 0)), 0),
  };

  return apiSuccess({ books, issues, stats, categories: categoriesData || [] }, context.request);
}

// ──────────────────────────────────────────────
// Skill Badges
// ──────────────────────────────────────────────

async function handleFetchSkillBadges(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId } = body;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);

  const { data: compsData } = await supabase.from('skill_competitions').select('id, name, category, level, date, status, participant_count').eq('school_id', schoolId).order('date', { ascending: false });

  const { count: certCount } = await supabase.from('skill_certificates').select('*', { count: 'exact', head: true }).eq('school_id', schoolId);

  const { data: certsData } = await supabase.from('skill_certificates').select('id, learner_id, badge_name, issue_date, expiry_date, status, credential_url').eq('school_id', schoolId).order('issue_date', { ascending: false });

  const { data: registrations } = await supabase.from('skill_registrations').select('id, learner_id, competition_id, status, registered_at').eq('school_id', schoolId).order('registered_at', { ascending: false });

  const { data: existingResults } = await supabase.from('skill_results').select('competition_id, learner_id').eq('school_id', schoolId);

  const { data: competitionCerts } = await supabase.from('skill_certificates').select('id, learner_id, badge_name, issue_date').eq('school_id', schoolId).eq('type', 'competition');

  return apiSuccess({ competitions: compsData || [], certCount: certCount || 0, certificates: certsData || [], registrations: registrations || [], existingResults: existingResults || [], competitionCerts: competitionCerts || [] }, context.request);
}

// The Competition Certificates page's "Certificates" tab reads this — the real table
// that `saveCertificates` (and competition-results certificate generation) writes to.
// `skill_certificates` above is a separate, unrelated legacy table.
async function handleFetchCompetitionCertificates(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId } = body;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);

  const { data, error } = await supabase
    .from('club_certificates')
    .select('*, learners(name, grade, section), competitions(name, category)')
    .eq('school_id', schoolId)
    .eq('certificate_type', 'competition')
    .order('created_at', { ascending: false });

  if (error) throw error;
  return apiSuccess(data || [], context.request);
}

async function handleSaveSkillBadgeCerts(supabase: any, context: AuthenticatedContext, body: any) {
  const user = getContextUser(context);
  const { schoolId, certs } = body;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);

  // Delete existing certs, then insert new ones
  const { error: delError } = await supabase.from('skill_certificates').delete().eq('school_id', schoolId).eq('type', 'competition');
  if (delError) throw delError;

  if (certs && certs.length > 0) {
    const { data: inserted } = await supabase.from('skill_certificates').insert(certs.map((c: any) => ({ ...c, school_id: schoolId, created_by: user.id, updated_by: user.id }))).select();
    return apiSuccess(inserted || [], context.request);
  }

  return apiSuccess([], context.request);
}

// ──────────────────────────────────────────────
// Skill Curricular
// ──────────────────────────────────────────────

async function handleFetchSkillCurricular(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId } = body;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);

  const { data: skillData, error } = await supabase.from('skill_curriculums').select('*').eq('school_id', schoolId).order('created_at', { ascending: false });
  if (error) throw error;

  return apiSuccess(skillData || [], context.request);
}

// ──────────────────────────────────────────────
// Communication School Data
// ──────────────────────────────────────────────

async function handleFetchCommunicationSchoolData(supabase: any, context: AuthenticatedContext, body: any) {
  return apiSuccess({ schoolId: body.schoolId }, context.request);
}

// ──────────────────────────────────────────────
// Learner / Educator Conversations
// ──────────────────────────────────────────────

async function handleFetchActiveLearnerConversations(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId } = body;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);

  const { data, error } = await supabase
    .from('conversations')
    .select(`
      *,
      learner:learners(id, name, email, school_id, university, branch_field)
    `)
    .eq('school_id', schoolId)
    .eq('conversation_type', 'learner_admin')
    .eq('deleted_by_admin', false)
    .order('last_message_at', { ascending: false, nullsFirst: false });

  if (error) throw error;
  return apiSuccess(data || [], context.request);
}

async function handleFetchArchivedLearnerConversations(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId } = body;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);

  const { data, error } = await supabase
    .from('conversations')
    .select(`
      *,
      learner:learners(id, name, email, school_id, university, branch_field)
    `)
    .eq('school_id', schoolId)
    .eq('conversation_type', 'learner_admin')
    .eq('status', 'archived')
    .order('last_message_at', { ascending: false, nullsFirst: false });

  if (error) throw error;
  return apiSuccess(data || [], context.request);
}

async function handleFetchActiveEducatorConversations(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId } = body;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);

  // Get conversations
  const { data: conversations, error } = await supabase
    .from('conversations')
    .select('*')
    .eq('school_id', schoolId)
    .eq('conversation_type', 'educator_admin')
    .eq('deleted_by_admin', false)
    .order('last_message_at', { ascending: false, nullsFirst: false });

  if (error) throw error;
  if (!conversations || conversations.length === 0) {
    return apiSuccess([], context.request);
  }

  // Get educator IDs and fetch their details
  const educatorIds = conversations.map((c: any) => c.educator_id).filter(Boolean);
  if (educatorIds.length === 0) {
    return apiSuccess(conversations, context.request);
  }

  const { data: educators, error: educatorError } = await supabase
    .from('school_educators')
    .select('id, first_name, last_name, email, phone_number, photo_url, user_id')
    .eq('school_id', schoolId).in('id', educatorIds);

  if (educatorError) throw educatorError;

  // Merge the data
  const conversationsWithEducators = conversations.map((conv: any) => ({
    ...conv,
    school_educators: educators?.find((edu: any) => edu.id === conv.educator_id) || null
  }));

  return apiSuccess(conversationsWithEducators, context.request);
}

async function handleFetchArchivedEducatorConversations(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId } = body;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);

  // Get conversations
  const { data: conversations, error } = await supabase
    .from('conversations')
    .select('*')
    .eq('school_id', schoolId)
    .eq('conversation_type', 'educator_admin')
    .eq('status', 'archived')
    .order('last_message_at', { ascending: false, nullsFirst: false });

  if (error) throw error;
  if (!conversations || conversations.length === 0) {
    return apiSuccess([], context.request);
  }

  // Get educator IDs and fetch their details
  const educatorIds = conversations.map((c: any) => c.educator_id).filter(Boolean);
  if (educatorIds.length === 0) {
    return apiSuccess(conversations, context.request);
  }

  const { data: educators, error: educatorError } = await supabase
    .from('school_educators')
    .select('id, first_name, last_name, email, phone_number, photo_url, user_id')
    .eq('school_id', schoolId).in('id', educatorIds);

  if (educatorError) throw educatorError;

  // Merge the data
  const conversationsWithEducators = conversations.map((conv: any) => ({
    ...conv,
    school_educators: educators?.find((edu: any) => edu.id === conv.educator_id) || null
  }));

  return apiSuccess(conversationsWithEducators, context.request);
}

async function handleGetEducatorUserId(supabase: any, context: AuthenticatedContext, body: any) {
  const { educatorId } = body;
  if (!educatorId) return apiError(400, 'VALIDATION_ERROR', 'educatorId is required', context.request);

  const { data: educator, error } = await supabase
    .from('school_educators')
    .select('user_id')
    .eq('id', educatorId).eq('school_id', body.schoolId)
    .maybeSingle();

  if (error) throw error;
  return apiSuccess({ user_id: educator?.user_id || null }, context.request);
}

// ──────────────────────────────────────────────
// Library Management
// ──────────────────────────────────────────────

async function handleGetLibraryCategories(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId } = body;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);

  const { data, error } = await supabase
    .from('library_categories_school')
    .select('*')
    .eq('school_id', schoolId)
    .order('name');

  if (error) throw error;
  return apiSuccess(data || [], context.request);
}

async function handleAddLibraryBook(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId, bookData } = body;
  if (!schoolId || !bookData) return apiError(400, 'VALIDATION_ERROR', 'Missing required fields', context.request);

  const { data, error } = await supabase
    .from('library_books_school')
    .insert({
      ...Object.fromEntries(['title', 'author', 'isbn', 'total_copies', 'status', 'category', 'publisher', 'publication_year', 'description', 'location_shelf'].filter(key => Object.hasOwn(bookData, key)).map(key => [key, bookData[key]])),
      school_id: schoolId,
      available_copies: bookData.total_copies
    })
    .select();

  if (error) throw error;
  return apiSuccess(data?.[0] || {}, context.request);
}

async function handleUpdateLibraryBook(supabase: any, context: AuthenticatedContext, body: any) {
  const { bookId, schoolId, bookData } = body;
  if (!bookId || !schoolId || !bookData) return apiError(400, 'VALIDATION_ERROR', 'Missing required fields', context.request);

  const { data, error } = await supabase
    .from('library_books_school')
    .update(Object.fromEntries(['title', 'author', 'isbn', 'total_copies', 'available_copies', 'status', 'category', 'publisher', 'publication_year', 'description', 'location_shelf'].filter(key => Object.hasOwn(bookData, key)).map(key => [key, bookData[key]])))
    .eq('id', bookId)
    .eq('school_id', schoolId)
    .select();

  if (error) throw error;
  return apiSuccess(data?.[0] || {}, context.request);
}

async function handleDeleteLibraryBook(supabase: any, context: AuthenticatedContext, body: any) {
  const { bookId, schoolId } = body;
  if (!bookId || !schoolId) return apiError(400, 'VALIDATION_ERROR', 'Missing required fields', context.request);

  const { error } = await supabase
    .from('library_books_school')
    .delete()
    .eq('id', bookId)
    .eq('school_id', schoolId);

  if (error) throw error;
  return apiSuccess({ success: true }, context.request);
}

async function handleGetLibraryHistory(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId } = body;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);

  const { data, error } = await supabase
    .from('library_book_issues_school')
    .select('*, book:library_books_school(*)')
    .eq('school_id', schoolId)
    .order('issue_date', { ascending: false });

  if (error) throw error;
  return apiSuccess(data || [], context.request);
}

async function handleGetOverdueBooks(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId } = body;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);

  const { data, error } = await supabase
    .from('library_book_issues_school')
    .select('*, book:library_books_school(*)')
    .eq('school_id', schoolId)
    .lt('due_date', new Date().toISOString())
    .is('return_date', null)
    .order('due_date');

  if (error) throw error;
  return apiSuccess(data || [], context.request);
}

async function handleIssueBook(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId, issueData } = body;
  if (!schoolId || !issueData) return apiError(400, 'VALIDATION_ERROR', 'Missing required fields', context.request);

  const { data, error } = await supabase
    .from('library_book_issues_school')
    .insert({
      ...Object.fromEntries(['book_id', 'learner_id', 'learner_name', 'roll_number', 'class', 'academic_year', 'issue_date', 'due_date', 'remarks'].filter(key => Object.hasOwn(issueData, key)).map(key => [key, issueData[key]])),
      school_id: schoolId
    })
    .select();

  if (error) throw error;
  return apiSuccess(data?.[0] || {}, context.request);
}

async function handleRenewBook(supabase: any, context: AuthenticatedContext, body: any) {
  const { issueId, schoolId, newDueDate } = body;
  if (!issueId || !schoolId || !newDueDate) return apiError(400, 'VALIDATION_ERROR', 'Missing required fields', context.request);

  const { data, error } = await supabase
    .from('library_book_issues_school')
    .update({ due_date: newDueDate })
    .eq('id', issueId)
    .eq('school_id', schoolId)
    .select();

  if (error) throw error;
  return apiSuccess(data?.[0] || {}, context.request);
}

async function handleReturnBook(supabase: any, context: AuthenticatedContext, body: any) {
  const { issueId, schoolId, returnDate } = body;
  if (!issueId || !schoolId || !returnDate) return apiError(400, 'VALIDATION_ERROR', 'Missing required fields', context.request);

  const { data, error } = await supabase
    .from('library_book_issues_school')
    .update({
      return_date: returnDate,
      status: 'returned'
    })
    .eq('id', issueId)
    .eq('school_id', schoolId)
    .select();

  if (error) throw error;
  return apiSuccess(data?.[0] || {}, context.request);
}

async function handleMarkBookOverdue(supabase: any, context: AuthenticatedContext, body: any) {
  const { issueId, schoolId, fineAmount } = body;
  if (!issueId || !schoolId) return apiError(400, 'VALIDATION_ERROR', 'Missing required fields', context.request);

  const { data, error } = await supabase
    .from('library_book_issues_school')
    .update({
      status: 'overdue',
      fine_amount: fineAmount || 0
    })
    .eq('id', issueId)
    .eq('school_id', schoolId)
    .select();

  if (error) throw error;
  return apiSuccess(data?.[0] || {}, context.request);
}

// ──────────────────────────────────────────────
// Skill Badges - Competition Management
// ──────────────────────────────────────────────

// `competition_registrations` and `competition_results` are keyed by `comp_id` only —
// neither table has a `school_id` or `competition_id` column. School-scoping for these
// two handlers is enforced by verifying the competition itself belongs to `schoolId`.
async function verifyCompetitionOwnership(supabase: any, competitionId: string, schoolId: string): Promise<boolean> {
  const { data } = await supabase.from('competitions').select('comp_id').eq('comp_id', competitionId).eq('school_id', schoolId).maybeSingle();
  return !!data;
}

async function handleGetCompetitionRegistrations(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId, competitionId } = body;
  if (!schoolId || !competitionId) return apiError(400, 'VALIDATION_ERROR', 'schoolId and competitionId are required', context.request);
  if (!(await verifyCompetitionOwnership(supabase, competitionId, schoolId))) {
    return apiError(403, 'AUTH_ERROR', 'Competition does not belong to this school', context.request);
  }

  const { data, error } = await supabase
    .from('competition_registrations')
    .select('*')
    .eq('comp_id', competitionId)
    .order('registration_date', { ascending: false });

  if (error) throw error;

  // competition_registrations.learner_email has no FK to learners, so PostgREST can't
  // embed it automatically — fetch learner names/grades separately and attach them,
  // since the frontend reads reg.learners?.name/grade to display each participant.
  const learnerEmails = [...new Set((data || []).map((r: any) => r.learner_email).filter(Boolean))];
  let learnerByEmail: Record<string, any> = {};
  if (learnerEmails.length > 0) {
    const { data: learnersData } = await supabase.from('learners').select('email, name, grade').in('email', learnerEmails);
    learnerByEmail = Object.fromEntries((learnersData || []).map((l: any) => [l.email, l]));
  }
  const withLearners = (data || []).map((r: any) => ({ ...r, learners: learnerByEmail[r.learner_email] || null }));

  return apiSuccess(withLearners, context.request);
}

async function handleGetCompetitionResults(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId, competitionId } = body;
  if (!schoolId || !competitionId) return apiError(400, 'VALIDATION_ERROR', 'schoolId and competitionId are required', context.request);
  if (!(await verifyCompetitionOwnership(supabase, competitionId, schoolId))) {
    return apiError(403, 'AUTH_ERROR', 'Competition does not belong to this school', context.request);
  }

  const { data, error } = await supabase
    .from('competition_results')
    .select('*')
    .eq('comp_id', competitionId)
    .order('recorded_at', { ascending: false });

  if (error) throw error;
  return apiSuccess(data || [], context.request);
}

async function resolveCompetitionWriteSchool(supabase: any, context: AuthenticatedContext, requestedSchoolId: unknown): Promise<Awaited<ReturnType<typeof resolveCurricularScope>> | Response> {
  try {
    const scope = await resolveCurricularScope(supabase, context);
    if (requestedSchoolId !== scope.schoolId) {
      return apiError(403, 'FORBIDDEN', 'You cannot save results or certificates for another school.', context.request);
    }
    return scope;
  } catch (error) {
    if (error instanceof CurricularAccessError) return apiError(error.status, error.code, error.message, context.request);
    return apiDbError(error, context.request);
  }
}

async function handleSaveCompetitionResults(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId: requestedSchoolId, competitionId, results } = body;
  if (!requestedSchoolId || !competitionId || !results) return apiError(400, 'VALIDATION_ERROR', 'Missing required fields', context.request);
  if (!Array.isArray(results) || results.length === 0 || results.some(r => !isValidCompetitionScore(r?.score))) {
    return apiError(400, 'VALIDATION_ERROR', COMPETITION_SCORE_ERROR, context.request);
  }
  const scope = await resolveCompetitionWriteSchool(supabase, context, requestedSchoolId);
  if (scope instanceof Response) return scope;
  const schoolId = scope.schoolId;
  const { data: competition, error: competitionError } = await supabase.from('competitions')
    .select('competition_date,status').eq('comp_id', competitionId).eq('school_id', schoolId).maybeSingle();
  if (competitionError) return apiDbError(competitionError, context.request);
  if (!competition) return apiError(403, 'AUTH_ERROR', 'Competition does not belong to this school', context.request);
  if (competition.status === 'cancelled') {
    return apiError(400, 'VALIDATION_ERROR', 'Results cannot be saved because this competition is cancelled.', context.request);
  }
  // Fast feedback only: the RPC rechecks the date under its row lock before
  // writing results. Completion and certificates still run as separate steps.
  const scheduleError = validateCompetitionSchedule(competition.competition_date, 'completed');
  if (scheduleError) return apiError(400, 'VALIDATION_ERROR', `Results cannot be saved: ${scheduleError}`, context.request);

  const updates = results.filter((r: any) => r.result_id != null);
  const resultIds = updates.map((r: any) => r.result_id);
  if (resultIds.some((id: unknown) => typeof id !== 'string' || !id.trim()) || new Set(resultIds).size !== resultIds.length) {
    return apiError(400, 'VALIDATION_ERROR', 'Result IDs must be non-empty and unique.', context.request);
  }
  const previousResults = new Map<string, any>();
  // Validate the whole batch before writing, including updates mixed with new results.
  if (resultIds.length > 0) {
    const { data: existing, error: lookupError } = await supabase.from('competition_results')
      .select('result_id, registration_id, learner_email').eq('comp_id', competitionId).in('result_id', resultIds);
    if (lookupError) return apiDbError(lookupError, context.request);
    for (const row of existing || []) previousResults.set(row.result_id, row);
    const ownedIds = new Set((existing || []).map((r: any) => r.result_id));
    if (resultIds.some((id: string) => !ownedIds.has(id))) {
      return apiError(403, 'FORBIDDEN', 'One or more results do not belong to this competition.', context.request);
    }
  }

  const validatedLearners = new Set<string>();
  // Validate every effective learner, including updates that omit learner_email.
  // Check registration links against the effective learner, including partial updates.
  for (const result of results) {
    const previous = previousResults.get(result.result_id);
    const registrationId = result.registration_id !== undefined ? result.registration_id : previous?.registration_id;
    const learnerEmail = result.learner_email !== undefined ? result.learner_email : previous?.learner_email;
    if (typeof learnerEmail !== 'string' || !learnerEmail.trim()) {
      return apiError(400, 'VALIDATION_ERROR', 'Learner email is required for every result.', context.request);
    }
    if (!validatedLearners.has(learnerEmail)) {
      const learner = await supabase.from('learners').select('id')
        .eq('email', learnerEmail).eq('school_id', schoolId).eq('is_deleted', false).maybeSingle();
      if (learner.error) return apiDbError(learner.error, context.request);
      if (!learner.data) return apiError(403, 'FORBIDDEN', 'Result learner must belong to your school.', context.request);
      validatedLearners.add(learnerEmail);
    }
    if (registrationId != null) {
      if (typeof registrationId !== 'string' || !registrationId.trim()) return apiError(400, 'VALIDATION_ERROR', 'Invalid registration ID.', context.request);
      const registration = await supabase.from('competition_registrations').select('registration_id, learner_email')
        .eq('comp_id', competitionId).eq('registration_id', registrationId).maybeSingle();
      if (registration.error) return apiDbError(registration.error, context.request);
      if (!registration.data || registration.data.learner_email !== learnerEmail) {
        return apiError(403, 'FORBIDDEN', 'Registration must belong to this competition and learner.', context.request);
      }
    }
  }
  const recorder = scope.type === 'educator'
    ? { recorded_by_type: 'educator', recorded_by_educator_id: scope.id, recorded_by_admin_id: null }
    : { recorded_by_type: 'admin', recorded_by_educator_id: null, recorded_by_admin_id: context.data.user.sub };
  const allowedFields = ['registration_id', 'learner_email', 'rank', 'score', 'award', 'category',
    'performance_notes'];
  const payload = (result: any) => ({
    ...Object.fromEntries(allowedFields.filter(key => Object.prototype.hasOwnProperty.call(result, key))
      .map(key => [key, result[key]])),
    comp_id: competitionId,
    ...recorder,
  });
  const { data, error: saveError } = await supabase.rpc('save_competition_results_batch', {
    p_school_id: schoolId,
    p_comp_id: competitionId,
    p_results: results.map((result: any) => ({
      ...payload(result),
      ...(result.result_id != null ? { result_id: result.result_id } : {}),
    })),
  });
  if (saveError?.code === 'P2001') {
    return apiError(400, 'VALIDATION_ERROR', 'Results cannot be saved because this competition is cancelled.', context.request);
  }
  if (saveError?.code === '40001') {
    return apiError(409, 'CONFLICT', 'Competition schedule changed. Refresh and try saving results again.', context.request);
  }
  if (saveError) return apiDbError(saveError, context.request);

  // Fire-and-forget, same pattern as competitions.ts's register/delete-registration
  // notifications — never blocks or fails the save response itself. A learner with no
  // linked user_id yet (not onboarded to SSO) simply gets no recipient resolved.
  if (data && data.length > 0) {
    context.waitUntil((async () => {
      const learnerEmails = [...new Set(data.map((r: any) => r.learner_email).filter(Boolean))];
      if (learnerEmails.length === 0) return;
      const [{ data: competition }, { data: learners }] = await Promise.all([
        supabase.from('competitions').select('name').eq('comp_id', competitionId).maybeSingle(),
        supabase.from('learners').select('email, user_id').eq('school_id', schoolId).eq('is_deleted', false).in('email', learnerEmails),
      ]);
      const userIdByEmail = Object.fromEntries((learners || []).filter((l: any) => l.user_id).map((l: any) => [l.email, l.user_id]));
      await Promise.all(
        learnerEmails.map((email) => {
          const userId = userIdByEmail[email];
          if (!userId) return;
          return publishErpNotification(supabase, context.env, 'competition_results_published', {
            recipient_id: userId,
            competition_name: competition?.name || 'a competition',
          });
        })
      );
    })());
  }

  return apiSuccess(data || [], context.request);
}

async function handleUpdateCompetitionStatus(supabase: any, context: AuthenticatedContext, body: any) {
  const { competitionId, schoolId, status } = body;
  if (!competitionId || !schoolId || !status) return apiError(400, 'VALIDATION_ERROR', 'Missing required fields', context.request);

  const { data: competition, error: lookupError } = await supabase.from('competitions')
    .select('competition_date').eq('comp_id', competitionId).eq('school_id', schoolId).maybeSingle();
  if (lookupError) return apiDbError(lookupError, context.request);
  if (!competition) return apiError(404, 'NOT_FOUND', 'Competition not found', context.request);
  const scheduleError = validateCompetitionSchedule(competition.competition_date, status);
  if (scheduleError) return apiError(400, 'VALIDATION_ERROR', scheduleError, context.request);

  const { data, error } = await supabase
    .from('competitions')
    .update({ status })
    .eq('comp_id', competitionId)
    .eq('school_id', schoolId)
    .eq('competition_date', competition.competition_date)
    .select()
    .maybeSingle();

  if (error) throw error;
  if (!data) return apiError(409, 'CONFLICT', 'Competition changed. Refresh and try again.', context.request);
  return apiSuccess(data, context.request);
}

async function handleGenerateCompetitionCertificates(supabase: any, context: AuthenticatedContext, body: any, legacyResponse = false) {
  const { schoolId, competitionId } = body;
  if (!schoolId || !competitionId) return apiError(400, 'VALIDATION_ERROR', 'schoolId and competitionId are required', context.request);
  const scope = await resolveCompetitionWriteSchool(supabase, context, schoolId);
  if (scope instanceof Response) return scope;
  const { data, error } = await supabase.rpc('generate_competition_certificates_with_summary', {
    p_school_id: scope.schoolId, p_comp_id: competitionId, p_issuer_type: scope.type,
    p_issuer_id: scope.type === 'educator' ? scope.id : context.data.user.sub,
  });
  if (error?.code === '40001') return apiError(409, 'CONFLICT', 'Competition changed. Refresh before retrying certificates.', context.request);
  if (error?.code === '22023') return apiError(400, 'VALIDATION_ERROR', 'Valid saved results are required before generating certificates.', context.request);
  if (error) return apiDbError(error, context.request);
  const certificates = data?.certificates || [];
  const skippedLearners = data?.skippedLearners || [];
  // The RPC returns only newly issued certificates, so retries do not send duplicate alerts.
  if (certificates.length) context.waitUntil((async () => {
    const emails = [...new Set(certificates.map((cert: any) => cert.learner_email))];
    const [{ data: learners }, { data: competition }] = await Promise.all([
      supabase.from('learners').select('email,user_id').eq('school_id', scope.schoolId).eq('is_deleted', false).in('email', emails),
      supabase.from('competitions').select('name').eq('comp_id', competitionId).eq('school_id', scope.schoolId).maybeSingle(),
    ]);
    const recipients = new Map((learners || []).map((learner: any) => [learner.email, learner.user_id]));
    await Promise.all(certificates.map((cert: any) => {
      const recipient = recipients.get(cert.learner_email);
      if (!recipient) return;
      return publishErpNotification(supabase, context.env, 'certificate_issued', {
        recipient_id: String(recipient), competition_name: competition?.name || 'a competition', certificate_title: cert.title,
      });
    }));
  })());
  return apiSuccess(legacyResponse ? certificates : { created: certificates.length, skippedLearners }, context.request);
}

async function handleSaveCertificates(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId: requestedSchoolId, certs } = body;
  if (!requestedSchoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);
  if (!Array.isArray(certs) || certs.some(c => !c || typeof c !== 'object' || Array.isArray(c) ||
    typeof c.certificate_type !== 'string' || !c.certificate_type.trim() ||
    (c.metadata != null && (typeof c.metadata !== 'object' || Array.isArray(c.metadata))))) {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid certificate data.', context.request);
  }
  if (certs.some(c => (c.certificate_type === 'competition' || c.related_comp_id) && !isValidCompetitionScore(c.metadata?.score))) {
    return apiError(400, 'VALIDATION_ERROR', COMPETITION_SCORE_ERROR, context.request);
  }
  const scope = await resolveCompetitionWriteSchool(supabase, context, requestedSchoolId);
  if (scope instanceof Response) return scope;
  const schoolId = scope.schoolId;

  const allowedFields = ['learner_email', 'title', 'description', 'certificate_type', 'issuer',
    'issued_date', 'valid_until', 'related_club_id', 'related_comp_id', 'related_badge_id', 'template_used', 'metadata'];
  const issuer = scope.type === 'educator'
    ? { issued_by_type: 'educator', issued_by_educator_id: scope.id, issued_by_admin_id: null }
    : { issued_by_type: 'admin', issued_by_educator_id: null, issued_by_admin_id: context.data.user.sub };
  const certsData = certs.map((cert: any) => ({
    ...Object.fromEntries(allowedFields.filter(key => Object.hasOwn(cert, key)).map(key => [key, cert[key]])),
    school_id: schoolId,
    ...issuer,
  }));
  const checkedLearners = new Set<string>();
  const checkedReferences = new Set<string>();
  // Validate the entire batch before deleting any existing certificates.
  for (const cert of certsData) {
    if (typeof cert.learner_email !== 'string' || !cert.learner_email.trim() ||
      typeof cert.title !== 'string' || !cert.title.trim() ||
      typeof cert.issued_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(cert.issued_date) ||
      !['course_completion', 'skill_achievement', 'competition', 'workshop', 'leadership', 'participation', 'excellence'].includes(cert.certificate_type) ||
      (cert.certificate_type === 'competition' && !cert.related_comp_id)) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid certificate data.', context.request);
    }
    if (!checkedLearners.has(cert.learner_email)) {
      const learner = await supabase.from('learners').select('id').eq('email', cert.learner_email)
        .eq('school_id', schoolId).eq('is_deleted', false).maybeSingle();
      if (learner.error) return apiDbError(learner.error, context.request);
      if (!learner.data) return apiError(403, 'FORBIDDEN', 'Certificate learner must belong to your school.', context.request);
      checkedLearners.add(cert.learner_email);
    }
    for (const [field, table, key] of [
      ['related_comp_id', 'competitions', 'comp_id'],
      ['related_club_id', 'clubs', 'club_id'],
      ['related_badge_id', 'skill_badges', 'badge_id'],
    ]) {
      const id = cert[field];
      if (id == null) continue;
      if (typeof id !== 'string' || !id.trim()) return apiError(400, 'VALIDATION_ERROR', 'Invalid certificate reference.', context.request);
      const reference = `${table}:${id}`;
      if (checkedReferences.has(reference)) continue;
      const found = await supabase.from(table).select(key).eq(key, id).eq('school_id', schoolId).maybeSingle();
      if (found.error) return apiDbError(found.error, context.request);
      if (!found.data) return apiError(403, 'FORBIDDEN', 'Certificate reference must belong to your school.', context.request);
      checkedReferences.add(reference);
    }
  }
  const compIds = [...new Set(certsData.map((cert: any) => cert.related_comp_id).filter(Boolean))];
  if (compIds.length > 0) {
    // Older clients also use the retry-safe operation; never delete competition certificates.
    if (compIds.length !== 1 || certsData.some((cert: any) => cert.certificate_type !== 'competition' || cert.related_comp_id !== compIds[0])) {
      return apiError(400, 'VALIDATION_ERROR', 'Submit one competition certificate batch at a time.', context.request);
    }
    return handleGenerateCompetitionCertificates(supabase, context, { schoolId, competitionId: compIds[0] }, true);
  }

  const { data, error } = await supabase
    .from('club_certificates')
    .insert(certsData)
    .select();

  if (error) throw error;

  // Fire-and-forget, same pattern as competitions.ts's register notification — never
  // blocks or fails the save response itself, and fires once per certificate actually
  // created (not once per competition), since each certificate is a distinct learner-
  // facing event. A learner with no linked user_id yet gets no recipient resolved.
  if (data && data.length > 0) {
    context.waitUntil((async () => {
      const learnerEmails = [...new Set(data.map((c: any) => c.learner_email).filter(Boolean))];
      const certCompIds = [...new Set(data.map((c: any) => c.related_comp_id).filter(Boolean))];
      const [{ data: learners }, { data: competitions }] = await Promise.all([
        learnerEmails.length > 0
          ? supabase.from('learners').select('email, user_id').eq('school_id', schoolId).eq('is_deleted', false).in('email', learnerEmails)
          : Promise.resolve({ data: [] as any[] }),
        certCompIds.length > 0
          ? supabase.from('competitions').select('comp_id, name').eq('school_id', schoolId).in('comp_id', certCompIds)
          : Promise.resolve({ data: [] as any[] }),
      ]);
      const userIdByEmail = Object.fromEntries((learners || []).filter((l: any) => l.user_id).map((l: any) => [l.email, l.user_id]));
      const nameByCompId = Object.fromEntries((competitions || []).map((c: any) => [c.comp_id, c.name]));
      await Promise.all(
        data.map((cert: any) => {
          const userId = userIdByEmail[cert.learner_email];
          if (!userId) return;
          return publishErpNotification(supabase, context.env, 'certificate_issued', {
            recipient_id: userId,
            competition_name: nameByCompId[cert.related_comp_id] || 'a competition',
            certificate_title: cert.title,
          });
        })
      );
    })());
  }

  return apiSuccess(data || [], context.request);
}

async function handleDeleteCertificate(supabase: any, context: AuthenticatedContext, body: any) {
  const { certId, schoolId } = body;
  if (!certId || !schoolId) return apiError(400, 'VALIDATION_ERROR', 'Missing required fields', context.request);

  const { error } = await supabase
    .from('club_certificates')
    .delete()
    .eq('certificate_id', certId)
    .eq('school_id', schoolId);

  if (error) throw error;
  return apiSuccess({ success: true }, context.request);
}

// ──────────────────────────────────────────────
// Skill Curricular - Additional handlers
// ──────────────────────────────────────────────

async function handleGetEducatorAndSchool(supabase: any, context: AuthenticatedContext, body: any) {
  const { educatorId, schoolId } = body;
  if (!educatorId || !schoolId) return apiError(400, 'VALIDATION_ERROR', 'Missing required fields', context.request);

  const { data: educatorData } = await supabase
    .from('school_educators')
    .select('*')
    .eq('id', educatorId)
    .eq('school_id', schoolId)
    .single();

  const { data: orgData } = await supabase
    .from('organizations')
    .select('*')
    .eq('id', schoolId)
    .single();

  return apiSuccess({ educator: educatorData, school: orgData }, context.request);
}

async function handleGetCurricularLearners(supabase: any, context: AuthenticatedContext, body: any) {
  try {
    const scope = await resolveCurricularScope(supabase, context);
    if (body.schoolId !== undefined && body.schoolId !== scope.schoolId) {
      return apiError(403, 'FORBIDDEN', 'Learner school is outside the active school', context.request);
    }
    const data = await readAllRows(supabase.from('learners')
      .select('email,name,grade,section,roll_number,school_id').eq('school_id', scope.schoolId)
      .eq('is_deleted', false).order('id'));
    return apiSuccess(data, context.request);
  } catch (error) {
    if (error instanceof CurricularAccessError) return apiError(error.status, error.code, error.message, context.request);
    throw error;
  }
}
