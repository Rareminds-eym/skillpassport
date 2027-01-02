import { z } from 'zod';
import { getContextUser, withAuth } from '../../../lib/auth';
import { certificateAvailability, certificateInput, isOwnCertificateLink, resolveCertificateTemplate } from '../../../lib/certificate-templates';
import { courseProgressOwner } from '../../../lib/course-progress-access';
import { getServiceClient } from '../../../lib/supabase';
import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../../lib/types';
import { apiSuccess, apiDbError, apiError } from '../../../lib/response';

export const onRequestPost = withAuth(async (context: AuthenticatedContext) => {
  const env = context.env as Record<string, string>;
  const supabase = getServiceClient(env as any);

  let body: Record<string, any>;
  try { body = await context.request.json() as any; } catch { return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON', context.request); }

  const { action, ...params } = body;
  if (!action) return apiError(400, 'VALIDATION_ERROR', 'Missing action', context.request);

  const startTime = Date.now();

  try {
    switch (action) {

      case 'get-courses': {
        let query = supabase
          .from('courses')
          .select('*')
          .order('created_at', { ascending: false });

        if (params.category) {
          query = query.eq('category', params.category);
        }
        if (params.skillType) {
          query = query.eq('skillType', params.skillType);
        }
        if (params.status) {
          query = query.eq('status', params.status);
        }
        if (params.search) {
          query = query.or(
            `title.ilike.%${params.search}%,description.ilike.%${params.search}%,code.ilike.%${params.search}%`
          );
        }

        const { data, error } = await query;
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'get-active-courses': {
        const { data, error } = await supabase
          .from('courses')
          .select('*')
          .eq('status', 'Active')
          .order('title', { ascending: true });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'get-user-enrollments': {
        const { userId } = params;
        if (!userId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId', context.request, { startTime });
        const { data, error } = await supabase
          .from('course_enrollments')
          .select('*')
          .eq('learner_id', userId)
          .order('enrolled_at', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'is-user-enrolled': {
        const { userId, courseId } = params;
        if (!userId || !courseId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId or courseId', context.request, { startTime });
        const { data, error } = await supabase
          .from('course_enrollments')
          .select('id')
          .eq('learner_id', userId)
          .eq('course_id', courseId)
          .maybeSingle();
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        return apiSuccess({ enrolled: data !== null }, context.request, { startTime });
      }

      case 'get-course-progress': {
        const { userId, courseId } = params;
        if (!userId || !courseId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId or courseId', context.request, { startTime });
        const { data, error } = await supabase
          .from('learner_course_progress')
          .select('*')
          .eq('learner_id', userId)
          .eq('course_id', courseId)
          .maybeSingle();
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      case 'get-user-course-progress': {
        const { userId } = params;
        if (!userId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId', context.request, { startTime });
        const { data, error } = await supabase
          .from('learner_course_progress')
          .select('*')
          .eq('learner_id', userId)
          .order('last_accessed', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'get-course-analytics': {
        const { courseId } = params;
        if (!courseId) return apiError(400, 'VALIDATION_ERROR', 'Missing courseId', context.request, { startTime });
        const { data, error } = await supabase
          .from('course_analytics')
          .select('*')
          .eq('courseId', courseId)
          .maybeSingle();
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      case 'get-educator-by-email': {
        const { email } = params;
        if (!email) return apiError(400, 'VALIDATION_ERROR', 'Missing email', context.request, { startTime });
        const { data, error } = await supabase
          .from('school_educators')
          .select('id')
          .eq('email', email)
          .maybeSingle();
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      case 'get-lesson-plans': {
        const { teacherId } = params;
        if (!teacherId) return apiError(400, 'VALIDATION_ERROR', 'Missing teacherId', context.request, { startTime });
        const { data, error } = await supabase
          .from('lesson_plans')
          .select('*')
          .eq('teacher_id', teacherId)
          .order('date', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'get-course-modules': {
        const { courseId } = params;
        if (!courseId) return apiError(400, 'VALIDATION_ERROR', 'Missing courseId', context.request, { startTime });
        const { data, error } = await supabase
          .from('course_modules')
          .select('*')
          .eq('courseId', courseId)
          .order('order', { ascending: true });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'get-course-module': {
        const { moduleId } = params;
        if (!moduleId) return apiError(400, 'VALIDATION_ERROR', 'Missing moduleId', context.request, { startTime });
        const { data, error } = await supabase
          .from('course_modules')
          .select('*')
          .eq('id', moduleId)
          .maybeSingle();
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      case 'create-course': {
        const { courseData } = params;
        if (!courseData) return apiError(400, 'VALIDATION_ERROR', 'Missing courseData', context.request, { startTime });
        const { data, error } = await supabase
          .from('courses')
          .insert(courseData)
          .select()
          .single();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data, context.request, { startTime });
      }

      case 'update-course': {
        const { courseId, courseData } = params;
        if (!courseId || !courseData) return apiError(400, 'VALIDATION_ERROR', 'Missing courseId or courseData', context.request, { startTime });
        const { data, error } = await supabase
          .from('courses')
          .update(courseData)
          .eq('id', courseId)
          .select()
          .single();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data, context.request, { startTime });
      }

      case 'update-course-status': {
        const { courseId, status } = params;
        if (!courseId || !status) return apiError(400, 'VALIDATION_ERROR', 'Missing courseId or status', context.request, { startTime });
        const { data, error } = await supabase
          .from('courses')
          .update({ status })
          .eq('id', courseId)
          .select()
          .single();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data, context.request, { startTime });
      }

      case 'enroll-in-course': {
        const { userId, courseId } = params;
        if (!userId || !courseId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId or courseId', context.request, { startTime });
        const { data, error } = await supabase
          .from('course_enrollments')
          .insert({
            learner_id: userId,
            course_id: courseId,
            enrolled_at: new Date().toISOString(),
            status: 'active',
          })
          .select()
          .single();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data, context.request, { startTime });
      }

      case 'unenroll-from-course': {
        const { userId, courseId } = params;
        if (!userId || !courseId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId or courseId', context.request, { startTime });
        const { error } = await supabase
          .from('course_enrollments')
          .update({ status: 'dropped' })
          .eq('learner_id', userId)
          .eq('course_id', courseId);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ success: true }, context.request, { startTime });
      }

      case 'complete-course': {
        const { userId, courseId } = params;
        if (!userId || !courseId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId or courseId', context.request, { startTime });
        // Only the logged-in learner's own enrollment: save-certificate trusts this status.
        const ownerId = await courseProgressOwner(supabase, getContextUser(context).id, userId, context.request);
        if (ownerId instanceof Response) return ownerId;
        const { error } = await supabase
          .from('course_enrollments')
          .update({
            status: 'completed',
            completed_at: new Date().toISOString(),
          })
          .eq('learner_id', ownerId)
          .eq('course_id', courseId);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ success: true }, context.request, { startTime });
      }

      case 'update-course-progress': {
        const { userId, courseId, completedLessons, totalLessons, progressPercentage } = params;
        if (!userId || !courseId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId or courseId', context.request, { startTime });
        // Only the logged-in learner's own enrollment: save-certificate trusts this progress.
        const ownerId = await courseProgressOwner(supabase, getContextUser(context).id, userId, context.request);
        if (ownerId instanceof Response) return ownerId;
        const { error } = await supabase
          .from('course_enrollments')
          .update({
            completed_lessons: completedLessons,
            total_lessons: totalLessons,
            progress: progressPercentage,
            last_accessed: new Date().toISOString(),
          })
          .eq('learner_id', ownerId)
          .eq('course_id', courseId);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ success: true }, context.request, { startTime });
      }

      case 'get-certificate-availability':
      case 'get-certificate-template': {
        const courseId = z.string().uuid().safeParse(params.courseId);
        if (action === 'get-certificate-template' && !courseId.success) return apiError(400, 'VALIDATION_ERROR', 'A valid courseId is required', context.request, { startTime });

        // The learner comes from the login, never from the request body.
        const user = getContextUser(context);
        const { data: learner, error: learnerError } = await supabase
          .from('learners')
          .select('learner_type')
          .eq('user_id', user.id)
          .not('is_deleted', 'is', true)
          .maybeSingle();
        if (learnerError) return apiDbError(learnerError, context.request, { startTime });
        if (!learner) return apiError(403, 'FORBIDDEN', 'Learner account required', context.request, { startTime });

        const certificateLearner = { learnerType: learner.learner_type };
        if (!courseId.success || action === 'get-certificate-availability') {
          return apiSuccess(await certificateAvailability(supabase, certificateLearner), context.request, { startTime });
        }

        const template = await resolveCertificateTemplate(supabase, { ...certificateLearner, courseId: courseId.data });
        if (!template) return apiError(404, 'TEMPLATE_NOT_FOUND', 'No certificate template for this course', context.request, { startTime });
        return apiSuccess(template, context.request, { startTime });
      }

      case 'save-certificate': {
        const { certificateData, learnerId, courseId } = params;
        if (!certificateData || !learnerId || !courseId) return apiError(400, 'VALIDATION_ERROR', 'Missing required fields', context.request, { startTime });

        const user = getContextUser(context);
        const certificate = certificateInput.safeParse(certificateData);
        if (!certificate.success || !z.string().uuid().safeParse(courseId).success
          || !isOwnCertificateLink(certificate.data.link, user.id, context.request)) {
          return apiError(400, 'VALIDATION_ERROR', 'Invalid certificate data', context.request, { startTime });
        }

        // A learner can only save a certificate for their own learner record.
        const ownerId = await courseProgressOwner(supabase, user.id, learnerId, context.request);
        if (ownerId instanceof Response) return ownerId;

        // Only for a finished course (set by /courses/course-complete), and only once per course (claimed below).
        const { data: enrollment, error: enrollmentReadError } = await supabase
          .from('course_enrollments')
          .select('status, progress, certificate_url')
          .eq('learner_id', ownerId)
          .eq('course_id', courseId)
          .maybeSingle();
        if (enrollmentReadError) return apiDbError(enrollmentReadError, context.request, { startTime });
        if (!enrollment || (enrollment.status !== 'completed' && (enrollment.progress ?? 0) < 100)) {
          return apiError(403, 'COURSE_NOT_COMPLETED', 'Complete the course to get its certificate', context.request, { startTime });
        }
        // The design must be the one this learner gets for this course, not any design the browser names.
        const designMismatch = async (): Promise<Response | null> => {
          const { data: learnerRow, error: learnerTypeError } = await supabase
            .from('learners').select('learner_type').eq('id', ownerId).maybeSingle();
          if (learnerTypeError) return apiDbError(learnerTypeError, context.request, { startTime });
          const design = await resolveCertificateTemplate(supabase, { learnerType: learnerRow?.learner_type ?? null, courseId });
          return !design || design.id !== certificate.data.template_id
            ? apiError(409, 'TEMPLATE_CHANGED', 'The certificate design was changed. Please try again.', context.request, { startTime })
            : null;
        };
        // Saves the certificate row for this link. (learner_id, link) is unique, so a second save of the
        // same link (a parallel request, or a repair) is not an error.
        const saveCertificateRow = async (link: string) => {
          const { error } = await supabase.from('certificates').insert({
            ...certificate.data,
            link,
            document_url: link,
            learner_id: ownerId,
            status: 'active',
            approval_status: 'approved',
            enabled: true,
          });
          return error?.code === '23505' ? null : error;
        };

        let certificateUrl: string | null = enrollment.certificate_url;
        if (!certificateUrl) {
          const mismatch = await designMismatch();
          if (mismatch) return mismatch;

          // Claim the course first: only one request can fill an empty certificate_url, so a double-click
          // or a retry cannot save a second certificate.
          const { data: claimed, error: claimError } = await supabase
            .from('course_enrollments')
            .update({ certificate_url: certificate.data.link })
            .eq('learner_id', ownerId)
            .eq('course_id', courseId)
            .is('certificate_url', null)
            .select('certificate_url');
          if (claimError) return apiDbError(claimError, context.request, { startTime });

          if (claimed?.length) {
            const certificateError = await saveCertificateRow(certificate.data.link);
            if (certificateError) {
              // Free the course again so the learner can retry.
              const { error: releaseError } = await supabase
                .from('course_enrollments')
                .update({ certificate_url: null })
                .eq('learner_id', ownerId)
                .eq('course_id', courseId)
                .eq('certificate_url', certificate.data.link);
              if (releaseError) console.error('[course/actions] save-certificate: could not free the course after a failed save', releaseError.code);
              return apiDbError(certificateError, context.request, { startTime });
            }
            return apiSuccess({ success: true, certificate_url: certificate.data.link }, context.request, { startTime });
          }

          // Another request claimed it first: use that certificate.
          const { data: saved, error: savedError } = await supabase
            .from('course_enrollments')
            .select('certificate_url')
            .eq('learner_id', ownerId)
            .eq('course_id', courseId)
            .maybeSingle();
          if (savedError) return apiDbError(savedError, context.request, { startTime });
          if (!saved?.certificate_url) return apiError(409, 'CONFLICT', 'Please try again.', context.request, { startTime });
          certificateUrl = saved.certificate_url as string;
        }

        // The course already has a certificate link (saved earlier, or by a parallel request). Make sure its
        // certificate row exists too: if a save was cut off after the claim, this finishes it, so the learner
        // is never stuck. Only for this learner's own certificate files.
        if (isOwnCertificateLink(certificateUrl, user.id, context.request)) {
          const { data: existing, error: existingError } = await supabase
            .from('certificates').select('id').eq('learner_id', ownerId).eq('link', certificateUrl).maybeSingle();
          if (existingError) return apiDbError(existingError, context.request, { startTime });
          if (!existing) {
            const mismatch = await designMismatch();
            if (mismatch) return mismatch;
            const repairError = await saveCertificateRow(certificateUrl);
            if (repairError) return apiDbError(repairError, context.request, { startTime });
          }
        }
        return apiSuccess({ success: true, certificate_url: certificateUrl }, context.request, { startTime });
      }

      case 'mark-lesson-complete': {
        const { userId, courseId, lessonId } = params;
        if (!userId || !courseId || !lessonId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId, courseId, or lessonId', context.request, { startTime });
        // Only the logged-in learner's own lesson progress.
        const ownerId = await courseProgressOwner(supabase, getContextUser(context).id, userId, context.request);
        if (ownerId instanceof Response) return ownerId;
        const { error } = await supabase
          .from('learner_course_progress')
          .upsert({
            learner_id: ownerId,
            course_id: courseId,
            lesson_id: lessonId,
            status: 'completed',
            completed_at: new Date().toISOString(),
          }, { onConflict: 'learner_id,course_id,lesson_id' });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ success: true }, context.request, { startTime });
      }

      case 'create-course-module': {
        const { moduleData } = params;
        if (!moduleData) return apiError(400, 'VALIDATION_ERROR', 'Missing moduleData', context.request, { startTime });
        const { data, error } = await supabase
          .from('course_modules')
          .insert(moduleData)
          .select()
          .single();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data, context.request, { startTime });
      }

      case 'update-course-module': {
        const { moduleId, moduleData } = params;
        if (!moduleId || !moduleData) return apiError(400, 'VALIDATION_ERROR', 'Missing moduleId or moduleData', context.request, { startTime });
        const { data, error } = await supabase
          .from('course_modules')
          .update(moduleData)
          .eq('id', moduleId)
          .select()
          .single();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data, context.request, { startTime });
      }

      case 'delete-course-module': {
        const { moduleId } = params;
        if (!moduleId) return apiError(400, 'VALIDATION_ERROR', 'Missing moduleId', context.request, { startTime });
        const { error } = await supabase
          .from('course_modules')
          .delete()
          .eq('id', moduleId);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ success: true }, context.request, { startTime });
      }

      default:
        return apiError(400, 'VALIDATION_ERROR', `Unknown action: ${action}`, context.request, { startTime });
    }
  } catch (error: any) {
    console.error(`[course/actions] action=${action}:`, error?.message || error);
    return apiDbError(error, context.request, { startTime });
  }
});
