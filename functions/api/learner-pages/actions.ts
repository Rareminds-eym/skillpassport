import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../lib/types';
import { getContextUser, withAuth } from '../../lib/auth';
import { apiDbError, apiError, apiSuccess, } from '../../lib/response';
import { getServiceClient } from '../../lib/supabase';
import { COURSE_CATALOG_SELECT, presentCatalogCourse } from '../../lib/course-catalog';


export const onRequestPost = withAuth(async (context: AuthenticatedContext) => {
  const env = context.env as Record<string, string>;
  const supabase = getServiceClient(env as any);
  const startTime = Date.now();

  let body: any;
  try {
    body = await context.request.json();
  } catch {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON body', context.request, { startTime });
  }

  const { action, ...params } = body;
  if (!action) {
    return apiError(400, 'VALIDATION_ERROR', 'Missing action', context.request, { startTime });
  }

  try {
    switch (action) {

      // ───────── Dashboard ─────────

      case 'test-supabase-connectivity': {
        const { data, error, count } = await supabase
          .from('opportunities')
          .select('*', { count: 'exact' });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ data, count }, context.request, { startTime });
      }

      case 'clear-assessment-data': {
        const { learnerId } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'learnerId required', context.request, { startTime });
        const { error: resultsError } = await supabase
          .from('personal_assessment_results')
          .delete()
          .eq('learner_id', learnerId);
        if (resultsError) return apiDbError(resultsError, context.request, { startTime });
        const { error: attemptsError } = await supabase
          .from('personal_assessment_attempts')
          .delete()
          .eq('learner_id', learnerId);
        if (attemptsError) return apiDbError(attemptsError, context.request, { startTime });
        return apiSuccess({ cleared: true }, context.request, { startTime });
      }

      // ───────── Applications ─────────

      case 'fetch-recruiter': {
        const { recruiterId } = params;
        if (!recruiterId) return apiError(400, 'VALIDATION_ERROR', 'recruiterId required', context.request, { startTime });
        const { data, error } = await supabase
          .from('recruiters')
          .select('id, email, name, phone')
          .eq('id', recruiterId)
          .single();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data, context.request, { startTime });
      }

      // ───────── Assessment Results ─────────

      case 'mark-assessment-completed': {
        const { attemptId, percentage, score, totalTimeTaken } = params;
        if (!attemptId) return apiError(400, 'VALIDATION_ERROR', 'attemptId required', context.request, { startTime });
        const { error } = await supabase
          .from('external_assessment_attempts')
          .update({
            status: 'completed',
            score: percentage,
            correct_answers: score,
            completed_at: new Date().toISOString(),
            time_taken: totalTimeTaken,
          })
          .eq('id', attemptId);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ completed: true }, context.request, { startTime });
      }

      // ───────── Assessment Test ─────────

      case 'fetch-learner-by-user-id': {
        const { userId, email } = params;
        const select = params.select || 'id, grade, grade_start_date, school_class_id, school_id, university_college_id, program_id, course_name, school_classes:school_class_id(grade, academic_year), program:program_id(name, code)';
        let { data, error } = await supabase
          .from('learners')
          .select(select)
          .eq('user_id', userId)
          .maybeSingle();
        if (!data && email) {
          const result = await supabase
            .from('learners')
            .select(select)
            .eq('email', email)
            .maybeSingle();
          data = result.data;
          error = result.error;
        }
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      case 'fetch-learner-id': {
        const { userId, email } = params;
        let { data, error } = await supabase
          .from('learners')
          .select('id')
          .eq('user_id', userId)
          .maybeSingle();
        if (!data && email) {
          const result = await supabase
            .from('learners')
            .select('id')
            .eq('email', email)
            .maybeSingle();
          data = result.data;
          error = result.error;
        }
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      case 'fetch-ai-questions': {
        const { learnerId, questionType } = params;
        if (!learnerId || !questionType) return apiError(400, 'VALIDATION_ERROR', 'learnerId and questionType required', context.request, { startTime });
        const { data, error } = await supabase
          .from('career_assessment_ai_questions')
          .select('questions')
          .eq('learner_id', learnerId)
          .eq('question_type', questionType)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      case 'fetch-latest-attempt': {
        const { learnerId } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'learnerId required', context.request, { startTime });
        const { data, error } = await supabase
          .from('personal_assessment_attempts')
          .select('id, stream_id, grade_level')
          .eq('learner_id', learnerId)
          .eq('status', 'in_progress')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      // ───────── Clubs ─────────

      case 'fetch-clubs-data': {
        const { userEmail, schoolId } = params;
        if (!userEmail) return apiError(400, 'VALIDATION_ERROR', 'userEmail required', context.request, { startTime });

        const { data: membershipData, error: membershipError } = await supabase
          .from('club_memberships')
          .select(`
            membership_id, club_id, learner_email, status, enrolled_at,
            total_sessions_attended, total_sessions_held, attendance_percentage, performance_score,
            clubs ( club_id, name, category, description, meeting_day, meeting_time, location, capacity, is_active, mentor_type, mentor_educator_id )
          `)
          .eq('learner_email', userEmail)
          .eq('status', 'active');
        if (membershipError) return apiDbError(membershipError, context.request, { startTime });

        const clubsData = (membershipData || []).map((m: any) => ({
          club_id: m.clubs?.club_id, name: m.clubs?.name, category: m.clubs?.category,
          description: m.clubs?.description || '', meeting_day: m.clubs?.meeting_day,
          meeting_time: m.clubs?.meeting_time, location: m.clubs?.location,
          is_active: m.clubs?.is_active, capacity: m.clubs?.capacity || 30, members: [],
          mentor_type: m.clubs?.mentor_type, mentor_educator_id: m.clubs?.mentor_educator_id,
          membership_id: m.membership_id, enrolled_at: m.enrolled_at,
          total_sessions_attended: m.total_sessions_attended, total_sessions_held: m.total_sessions_held,
          attendance_percentage: m.attendance_percentage, performance_score: m.performance_score,
        }));

        const clubsWithMembers = await Promise.all(
          clubsData.map(async (club: any) => {
            const { count } = await supabase
              .from('club_memberships')
              .select('*', { count: 'exact', head: true })
              .eq('club_id', club.club_id)
              .eq('status', 'active');

            let mentorName: string | null = null;
            if (club.mentor_type === 'educator' && club.mentor_educator_id) {
              const { data: mentor } = await supabase
                .from('school_educators')
                .select('first_name, last_name')
                .eq('id', club.mentor_educator_id)
                .maybeSingle();
              if (mentor) mentorName = `${mentor.first_name || ''} ${mentor.last_name || ''}`.trim() || null;
            }

            return { ...club, memberCount: count || 0, mentor_name: mentorName };
          })
        );

        let resolvedSchoolId = schoolId;
        if (!resolvedSchoolId && clubsData.length > 0 && clubsData[0].club_id) {
          const { data: clubRow } = await supabase
            .from('clubs')
            .select('school_id')
            .eq('club_id', clubsData[0].club_id)
            .single();
          resolvedSchoolId = clubRow?.school_id;
        }

        let competitionsData: any[] = [];
        if (resolvedSchoolId) {
          const { data } = await supabase
            .from('competitions')
            .select('*')
            .eq('school_id', resolvedSchoolId)
            .order('competition_date', { ascending: true });
          competitionsData = data || [];
        }

        const attendanceMap: Record<string, any[]> = {};
        if (membershipData) {
          for (const membership of membershipData) {
            const { data: attendanceIds } = await supabase
              .from('club_attendance')
              .select('attendance_id')
              .eq('club_id', membership.club_id);
            if (attendanceIds && attendanceIds.length > 0) {
              const { data: records } = await supabase
                .from('club_attendance_records')
                .select(`*, club_attendance ( session_date, session_topic )`)
                .eq('learner_email', userEmail)
                .in('attendance_id', attendanceIds.map((a: any) => a.attendance_id));
              attendanceMap[membership.club_id] = records || [];
            }
          }
        }

        const { data: resultsData, error: resultsError } = await supabase
          .from('competition_results')
          .select(`result_id, rank, score, award, performance_notes, competitions ( comp_id, name, level, category, competition_date, status )`)
          .eq('learner_email', userEmail)
          .order('rank', { ascending: true });
        if (resultsError) return apiDbError(resultsError, context.request, { startTime });

        const { data: certificatesData, error: certificatesError } = await supabase
          .from('club_certificates')
          .select(`certificate_id, title, description, certificate_type, issued_date, credential_id, metadata, competitions ( name, level, category )`)
          .eq('learner_email', userEmail)
          .order('issued_date', { ascending: false });
        if (certificatesError) return apiDbError(certificatesError, context.request, { startTime });

        return apiSuccess({
          clubs: clubsWithMembers,
          memberships: membershipData || [],
          competitions: competitionsData,
          attendanceData: attendanceMap,
          achievements: resultsData || [],
          certificates: certificatesData || [],
        }, context.request, { startTime });
      }

      // ───────── Course Player ─────────

      case 'fetch-course-time': {
        const { userId, courseId, lessonId } = params;
        if (!userId || !courseId || !lessonId) return apiError(400, 'VALIDATION_ERROR', 'userId, courseId, lessonId required', context.request, { startTime });
        const { data, error } = await supabase
          .from('learner_course_progress')
          .select('time_spent_seconds')
          .eq('learner_id', userId)
          .eq('course_id', courseId)
          .eq('lesson_id', lessonId)
          .maybeSingle();
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      case 'upsert-course-time': {
        const { userId, courseId, lessonId, timeSpentSeconds, lastAccessed } = params;
        if (!userId || !courseId || !lessonId) return apiError(400, 'VALIDATION_ERROR', 'userId, courseId, lessonId required', context.request, { startTime });
        const { error } = await supabase
          .from('learner_course_progress')
          .upsert({
            learner_id: userId, course_id: courseId, lesson_id: lessonId,
            time_spent_seconds: timeSpentSeconds || 0,
            last_accessed: lastAccessed || new Date().toISOString(),
          }, { onConflict: 'learner_id,course_id,lesson_id' });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ saved: true }, context.request, { startTime });
      }

      case 'mark-lesson-completed': {
        const { userId, courseId, lessonId } = params;
        if (!userId || !courseId || !lessonId) return apiError(400, 'VALIDATION_ERROR', 'userId, courseId, lessonId required', context.request, { startTime });
        const { error } = await supabase
          .from('learner_course_progress')
          .upsert({
            learner_id: userId, course_id: courseId, lesson_id: lessonId,
            status: 'completed', completed_at: new Date().toISOString(),
            last_accessed: new Date().toISOString(),
          }, { onConflict: 'learner_id,course_id,lesson_id' });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ completed: true }, context.request, { startTime });
      }

      case 'count-completed-lessons': {
        const { userId, courseId } = params;
        if (!userId || !courseId) return apiError(400, 'VALIDATION_ERROR', 'userId, courseId required', context.request, { startTime });
        const { count, error } = await supabase
          .from('learner_course_progress')
          .select('*', { count: 'exact', head: true })
          .eq('learner_id', userId)
          .eq('course_id', courseId)
          .eq('status', 'completed');
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ count: count || 0 }, context.request, { startTime });
      }

      case 'update-course-completed-at': {
        const { userId, courseId } = params;
        if (!userId || !courseId) return apiError(400, 'VALIDATION_ERROR', 'userId, courseId required', context.request, { startTime });
        const { error } = await supabase
          .from('course_enrollments')
          .update({ completed_at: new Date().toISOString() })
          .eq('learner_id', userId)
          .eq('course_id', courseId)
          .is('completed_at', null);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ updated: true }, context.request, { startTime });
      }

      case 'get-lesson-progress': {
        const { userId, courseId, lessonId } = params;
        if (!userId || !courseId || !lessonId) return apiError(400, 'VALIDATION_ERROR', 'userId, courseId, lessonId required', context.request, { startTime });
        const { data, error } = await supabase
          .from('learner_course_progress')
          .select('*')
          .eq('learner_id', userId)
          .eq('course_id', courseId)
          .eq('lesson_id', lessonId)
          .maybeSingle();
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      case 'upsert-lesson-progress': {
        const { userId, courseId, lessonId, status, timeSpentSeconds } = params;
        if (!userId || !courseId || !lessonId) return apiError(400, 'VALIDATION_ERROR', 'userId, courseId, lessonId required', context.request, { startTime });
        const payload: any = {
          learner_id: userId, course_id: courseId, lesson_id: lessonId,
          last_accessed: new Date().toISOString(),
        };
        if (status) payload.status = status;
        if (timeSpentSeconds !== undefined) payload.time_spent_seconds = timeSpentSeconds;
        const { error } = await supabase
          .from('learner_course_progress')
          .upsert(payload, { onConflict: 'learner_id,course_id,lesson_id' });
        if (error) {
          if (error.code === '23505') return apiSuccess({ created: false }, context.request, { startTime });
          return apiDbError(error, context.request, { startTime });
        }
        return apiSuccess({ saved: true }, context.request, { startTime });
      }

      case 'fetch-course-full': {
        const { courseId } = params;
        if (!courseId) return apiError(400, 'VALIDATION_ERROR', 'courseId required', context.request, { startTime });
        const { data: courseData, error: courseError } = await supabase
          .from('courses')
          .select('*')
          .eq('course_id', courseId)
          .maybeSingle();
        if (courseError) return apiDbError(courseError, context.request, { startTime });
        if (!courseData) return apiError(404, 'NOT_FOUND', 'Course not found', context.request, { startTime });
        const { data: modulesData, error: modulesError } = await supabase
          .from('course_modules')
          .select('*, lessons!fk_module ( *, lesson_resources!fk_lesson (*) )')
          .eq('course_id', courseId)
          .order('order_index', { ascending: true });
        if (modulesError) return apiDbError(modulesError, context.request, { startTime });
        return apiSuccess({ ...courseData, modules: modulesData || [] }, context.request, { startTime });
      }

      case 'fetch-all-lesson-times': {
        const { userId, courseId } = params;
        if (!userId || !courseId) return apiError(400, 'VALIDATION_ERROR', 'userId, courseId required', context.request, { startTime });
        const { data, error } = await supabase
          .from('learner_course_progress')
          .select('lesson_id, time_spent_seconds')
          .eq('learner_id', userId)
          .eq('course_id', courseId);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-learner-record': {
        const { userId } = params;
        if (!userId) return apiError(400, 'VALIDATION_ERROR', 'userId required', context.request, { startTime });
        const { data, error } = await supabase
          .from('learners')
          .select('id, learner_id, name, users!inner(firstName, lastName)')
          .eq('user_id', userId)
          .single();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data, context.request, { startTime });
      }

      case 'complete-course-enrollment': {
        const { learnerId, courseId, status, progress } = params;
        if (!learnerId || !courseId) return apiError(400, 'VALIDATION_ERROR', 'learnerId, courseId required', context.request, { startTime });
        const { error } = await supabase
          .from('course_enrollments')
          .update({
            status: status || 'completed',
            completed_at: new Date().toISOString(),
            progress: progress || 100,
          })
          .eq('learner_id', learnerId)
          .eq('course_id', courseId);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ completed: true }, context.request, { startTime });
      }

      // ───────── Courses ─────────

      case 'fetch-learner-info': {
        const authUser = getContextUser(context);
        const { email } = params;

        let query = supabase
          .from('learners')
          .select('grade, branch_field, learner_type');

        if (authUser?.id) {
          query = query.eq('user_id', authUser.id);
        } else if (email) {
          query = query.ilike('email', email.trim());
        } else {
          return apiError(400, 'VALIDATION_ERROR', 'email required', context.request, { startTime });
        }

        const { data, error } = await query.maybeSingle();
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      case 'fetch-courses-query': {
        const { filters } = params;

        // ── Server-side visibility enforcement ──────────────────────────
        // Derive authenticated user from withAuth context — no userId from frontend
        const authUser = getContextUser(context);
        if (!authUser?.id) {
          return apiError(401, 'UNAUTHORIZED', 'Missing authenticated user', context.request, { startTime });
        }

        // Parallel Task 1: Fetch learner demo course access
        const learnerAccessPromise = (async () => {
          try {
            const { data: learner, error: learnerError } = await supabase
              .from('learners')
              .select('id')
              .eq('user_id', authUser.id)
              .maybeSingle();

            if (learnerError && learnerError.code !== 'PGRST116') {
              throw learnerError;
            }
            if (!learner?.id) return [];

            const { data: accessRows, error: accessError } = await supabase
              .from('demo_course_access')
              .select('course_id')
              .eq('learner_id', learner.id)
              .eq('is_enabled', true);

            if (accessError) throw accessError;
            return (accessRows || []).map((row: any) => row.course_id);
          } catch (err) {
            console.error('[fetch-courses-query] Error fetching learner demo access:', err);
            return [];
          }
        })();

        // Parallel Task 2: Build and execute course catalog query
        let query = supabase
          .from('courses')
          .select(COURSE_CATALOG_SELECT, { count: 'exact' })
          .is('deleted_at', null);

        // Status filter
        if (filters?.status) {
          if (Array.isArray(filters.status)) {
            query = query.in('status', filters.status);
          } else if (filters.status !== 'all') {
            query = query.eq('status', filters.status);
          }
        } else {
          query = query.in('status', ['Active', 'Upcoming']);
        }

        // Classification filter (middle_school, high_school, higher_secondary, college)
        if (filters?.classification) {
          query = query.or(`classification.eq.${filters.classification},classification.is.null`);
        }

        // Search filter with strict sanitization (strip PostgREST control characters to prevent syntax errors / injection)
        if (filters?.search && typeof filters.search === 'string') {
          const cleanSearch = filters.search.replace(/[,()"\\]/g, ' ').trim();
          if (cleanSearch) {
            query = query.or(`title.ilike.%${cleanSearch}%,description.ilike.%${cleanSearch}%,code.ilike.%${cleanSearch}%`);
          }
        }

        // Categories filter (from advanced filters)
        if (filters?.categories && Array.isArray(filters.categories) && filters.categories.length > 0) {
          query = query.in('category', filters.categories);
        }

        // Skill types filter
        if (filters?.skillTypes && Array.isArray(filters.skillTypes) && filters.skillTypes.length > 0) {
          query = query.in('skill_type', filters.skillTypes);
        }

        // Durations filter
        if (filters?.durations && Array.isArray(filters.durations) && filters.durations.length > 0) {
          query = query.in('duration', filters.durations);
        }

        // Popularity / Enrollment Range filter
        if (filters?.enrollmentRange && typeof filters.enrollmentRange === 'string') {
          switch (filters.enrollmentRange) {
            case '1-25':
              query = query.gte('enrollment_count', 0).lte('enrollment_count', 25);
              break;
            case '26-100':
              query = query.gte('enrollment_count', 26).lte('enrollment_count', 100);
              break;
            case '101-500':
              query = query.gte('enrollment_count', 101).lte('enrollment_count', 500);
              break;
            case '500+':
              query = query.gte('enrollment_count', 500);
              break;
          }
        }

        // Recency / Posted Within filter (days)
        if (filters?.postedWithin && typeof filters.postedWithin === 'string') {
          const days = parseInt(filters.postedWithin, 10);
          if (!isNaN(days) && days > 0) {
            const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
            query = query.gte('created_at', cutoff);
          }
        }

        // Dynamic safe sorting allowlist
        const sortMap: Record<string, { column: string; ascending: boolean }> = {
          title: { column: 'title', ascending: true },
          enrollment_count: { column: 'enrollment_count', ascending: false },
          created_at: { column: 'created_at', ascending: false },
        };
        const sortConfig = (filters?.sortBy && sortMap[filters.sortBy]) || sortMap.created_at;

        const limit = Math.min(Math.max(1, Number(filters?.limit) || 20), 100);
        const page = Math.max(1, Number(filters?.page) || 1);
        const offset = (page - 1) * limit;

        query = query.range(offset, offset + limit - 1).order(sortConfig.column, { ascending: sortConfig.ascending });

        // Execute course catalog query and learner demo access lookup concurrently
        const [coursesResult, serverAllowedCourseIds] = await Promise.all([
          query,
          learnerAccessPromise,
        ]);

        if (coursesResult.error) {
          return apiDbError(coursesResult.error, context.request, { startTime });
        }

        return apiSuccess({
          courses: (coursesResult.data || []).map(presentCatalogCourse),
          total: coursesResult.count || 0,
          assignedCourseIds: serverAllowedCourseIds,
        }, context.request, { startTime });
      }

      // ───────── Messages ─────────

      case 'fetch-school-org-admin': {
        const { schoolId } = params;
        if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId required', context.request, { startTime });
        const { data, error } = await supabase
          .from('organizations')
          .select('admin_id')
          .eq('id', schoolId)
          .eq('organization_type', 'school')
          .single();
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      case 'fetch-college-org-admin': {
        const { collegeId } = params;
        if (!collegeId) return apiError(400, 'VALIDATION_ERROR', 'collegeId required', context.request, { startTime });
        const { data, error } = await supabase
          .from('organizations')
          .select('admin_id')
          .eq('id', collegeId)
          .eq('organization_type', 'college')
          .single();
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      case 'fetch-school-admin-educator': {
        const { schoolId } = params;
        if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId required', context.request, { startTime });
        const { data, error } = await supabase
          .from('school_educators')
          .select('id, user_id')
          .eq('school_id', schoolId)
          .eq('role', 'school_admin')
          .limit(1)
          .maybeSingle();
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        if (data?.user_id) {
          return apiSuccess(data, context.request, { startTime });
        }

        const { data: organization, error: organizationError } = await supabase
          .from('organizations')
          .select('admin_id')
          .eq('id', schoolId)
          .eq('organization_type', 'school')
          .maybeSingle();
        if (organizationError && organizationError.code !== 'PGRST116') return apiDbError(organizationError, context.request, { startTime });

        return apiSuccess(
          organization?.admin_id
            ? { id: null, user_id: organization.admin_id } // id is null intentionally — callers only use user_id
            : null,
          context.request,
          { startTime }
        );
      }

      case 'fetch-college-admin': {
        const { collegeId } = params;
        if (!collegeId) return apiError(400, 'VALIDATION_ERROR', 'collegeId required', context.request, { startTime });
        const { data, error } = await supabase
          .from('college_lecturers')
          .select('id, user_id')
          .eq('collegeId', collegeId)
          .limit(1)
          .maybeSingle();
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      // ───────── My Learning ─────────

      case 'delete-training-cascade': {
        const { trainingId } = params;
        if (!trainingId) return apiError(400, 'VALIDATION_ERROR', 'trainingId required', context.request, { startTime });
        const { error: certError } = await supabase
          .from('certificates')
          .delete()
          .eq('training_id', trainingId);
        if (certError) return apiDbError(certError, context.request, { startTime });
        const { error: skillError } = await supabase
          .from('skills')
          .delete()
          .eq('training_id', trainingId);
        if (skillError) return apiDbError(skillError, context.request, { startTime });
        const { error } = await supabase
          .from('trainings')
          .delete()
          .eq('id', trainingId);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ deleted: true }, context.request, { startTime });
      }

      // ───────── My Class (Assigned Mentor) ─────────

      case 'get-assigned-mentor': {
        const actor = getContextUser(context);
        const learnerFields = 'id, user_id, college_id';

        let learnerRes = await supabase
          .from('learners')
          .select(learnerFields)
          .eq('user_id', actor.id)
          .not('is_deleted', 'is', true)
          .maybeSingle();
        if (learnerRes.error && learnerRes.error.code !== 'PGRST116') {
          return apiDbError(learnerRes.error, context.request, { startTime });
        }

        if (!learnerRes.data && actor.email) {
          learnerRes = await supabase
            .from('learners')
            .select(learnerFields)
            .is('user_id', null)
            .eq('email', actor.email)
            .not('is_deleted', 'is', true)
            .maybeSingle();
          if (learnerRes.error && learnerRes.error.code !== 'PGRST116') {
            return apiDbError(learnerRes.error, context.request, { startTime });
          }
        }

        const learner = learnerRes.data;
        if (!learner) {
          return apiSuccess({ assignments: [] }, context.request, { startTime });
        }

        const { data: allocations, error: allocError } = await supabase
          .from('college_mentor_learner_allocations')
          .select('id, mentor_id, period_id, assigned_date, status, created_at')
          .eq('learner_id', learner.id)
          .in('status', ['active', 'pending'])
          .order('created_at', { ascending: false });

        if (allocError) return apiDbError(allocError, context.request, { startTime });
        if (!allocations || allocations.length === 0) {
          return apiSuccess({ assignments: [] }, context.request, { startTime });
        }

        const mentorIds = Array.from(new Set(allocations.map((a: any) => a.mentor_id).filter(Boolean)));
        const periodIds = Array.from(new Set(allocations.map((a: any) => a.period_id).filter(Boolean)));

        const [mentorsRes, periodsRes] = await Promise.all([
          mentorIds.length > 0
            ? supabase
              .from('college_lecturers')
              .select('id, user_id, employeeId, first_name, last_name, email, phone, department, designation, specialization, qualification, experienceYears, dateOfJoining, metadata')
              .in('id', mentorIds)
            : Promise.resolve({ data: [], error: null }),
          periodIds.length > 0
            ? supabase
              .from('college_mentor_periods')
              .select('id, name, academic_year, start_date, end_date, default_office_location, default_available_hours, is_active')
              .in('id', periodIds)
            : Promise.resolve({ data: [], error: null }),
        ]);

        if (mentorsRes.error) return apiDbError(mentorsRes.error, context.request, { startTime });
        if (periodsRes.error) return apiDbError(periodsRes.error, context.request, { startTime });

        const mentorRows = mentorsRes.data || [];
        const userPhoneMap = new Map<string, string>();
        const userIdsMissingPhone = Array.from(
          new Set(
            mentorRows
              .filter((m: any) => !m.phone && m.user_id)
              .map((m: any) => m.user_id),
          ),
        );

        if (userIdsMissingPhone.length > 0) {
          const usersPhoneRes = await supabase
            .from('users')
            .select('id, phone')
            .in('id', userIdsMissingPhone);
          if (!usersPhoneRes.error && usersPhoneRes.data) {
            for (const u of usersPhoneRes.data as any[]) {
              if (u.id && u.phone) {
                userPhoneMap.set(u.id, u.phone);
              }
            }
          }
        }

        const mentorMap = new Map(mentorRows.map((m: any) => [m.id, m]));
        const periodMap = new Map((periodsRes.data || []).map((p: any) => [p.id, p]));

        const assignments = allocations.map((allocation: any) => {
          const mentor = mentorMap.get(allocation.mentor_id) || null;
          const period = periodMap.get(allocation.period_id) || null;
          const metaPhone =
            mentor?.metadata && typeof mentor.metadata === 'object'
              ? mentor.metadata.phone || mentor.metadata.contactNumber || null
              : null;
          const resolvedPhone =
            mentor?.phone || metaPhone || (mentor?.user_id ? userPhoneMap.get(mentor.user_id) : null) || null;

          return {
            id: allocation.id,
            status: allocation.status,
            assigned_date: allocation.assigned_date,
            mentor: mentor
              ? {
                id: mentor.id,
                employee_id: mentor.employeeId || null,
                first_name: mentor.first_name || '',
                last_name: mentor.last_name || '',
                email: mentor.email || '',
                phone: resolvedPhone,
                department: mentor.department || '',
                designation: mentor.designation || null,
                specialization: mentor.specialization || null,
                qualification: mentor.qualification || null,
                experience_years: mentor.experienceYears ?? null,
                date_of_joining: mentor.dateOfJoining || null,
              }
              : null,
            period: period
              ? {
                id: period.id,
                name: period.name,
                academic_year: period.academic_year,
                start_date: period.start_date,
                end_date: period.end_date,
                office_location: period.default_office_location || null,
                available_hours: period.default_available_hours || null,
                is_active: period.is_active ?? true,
              }
              : null,
          };
        });

        return apiSuccess({ assignments }, context.request, { startTime });
      }

      default:
        return apiError(400, 'VALIDATION_ERROR', `Unknown action: ${action}`, context.request, { startTime });
    }
  } catch (error: any) {
    console.error(`[LearnerPages Actions] action=${action}:`, error?.message || error);
    return apiDbError(error, context.request, { startTime });
  }
});
