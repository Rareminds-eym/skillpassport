import { withAuth, getContextUser } from '../../lib/auth';
import { getServiceClient } from '../../lib/supabase';
import { apiError, apiDbError } from '../../lib/response';
import { schoolLearnerClass } from '../../lib/school-learner-curriculum';
import { R2Client } from '../storage/utils/r2-client';

export const onRequestGet = withAuth(async context => {
  const db = getServiceClient(context.env);
  const url = new URL(context.request.url);
  const planId = url.searchParams.get('planId');
  const resourceId = url.searchParams.get('resourceId');
  if (!planId || !/^[0-9a-f-]{36}$/i.test(planId) || !resourceId || resourceId.length > 100)
    return apiError(400, 'VALIDATION_ERROR', 'Select a lesson resource.', context.request);
  try {
    const actor = getContextUser(context);
    let schoolClass = await schoolLearnerClass(db, actor.id);
    if (!schoolClass) {
      const plan = await db.from('lesson_plans').select('class_id,subject').eq('id', planId).eq('status', 'approved').maybeSingle();
      if (plan.error) return apiDbError(plan.error, context.request);
      if (plan.data) {
        const classResult = await db.from('school_classes').select('id,school_id,grade,academic_year')
          .eq('id', plan.data.class_id).eq('account_status', 'active').maybeSingle();
        if (classResult.error) return apiDbError(classResult.error, context.request);
        const candidate = classResult.data;
        if (candidate && (!actor.org_id || actor.org_id === candidate.school_id)) {
          const teachers = await db.from('school_educators').select('id').eq('user_id', actor.id)
            .eq('school_id', candidate.school_id).eq('account_status', 'active').in('role', ['subject_teacher', 'class_teacher']);
          if (teachers.error) return apiDbError(teachers.error, context.request);
          if (teachers.data?.length) {
            const assignments = await db.from('school_educator_class_assignments').select('id')
              .in('educator_id', teachers.data.map(item => item.id)).eq('class_id', candidate.id)
              .eq('subject', plan.data.subject).eq('academic_year', candidate.academic_year).limit(1);
            if (assignments.error) return apiDbError(assignments.error, context.request);
            if (assignments.data?.length) schoolClass = candidate;
          }
        }
      }
    }
    if (!schoolClass) return apiError(403, 'FORBIDDEN', 'School class access required.', context.request);
    const result = await db.from('lesson_plans').select('chapter_id,subject,resource_files').eq('id', planId)
      .eq('class_id', schoolClass.id).eq('status', 'approved').maybeSingle();
    if (result.error) return apiDbError(result.error, context.request);
    const plan = result.data;
    if (!plan?.chapter_id) return apiError(404, 'NOT_FOUND', 'Approved lesson not found.', context.request);
    const chapter = await db.from('curriculum_chapters').select('id,curriculums!inner(id)')
      .eq('id', plan.chapter_id).eq('curriculums.school_id', schoolClass.school_id)
      .eq('curriculums.class', schoolClass.grade).eq('curriculums.academic_year', schoolClass.academic_year)
      .eq('curriculums.subject', plan.subject).eq('curriculums.status', 'approved').maybeSingle();
    if (chapter.error) return apiDbError(chapter.error, context.request);
    if (!chapter.data) return apiError(403, 'FORBIDDEN', 'Resource is not part of your approved curriculum.', context.request);
    const subjects = await db.from('curriculum_subjects').select('school_id,class_ids').eq('is_active', true)
      .eq('name', plan.subject).or(`school_id.is.null,school_id.eq.${schoolClass.school_id}`);
    if (subjects.error) return apiDbError(subjects.error, context.request);
    const subject = subjects.data?.find(s => s.school_id === schoolClass.school_id) || subjects.data?.find(s => s.school_id === null);
    if (!subject || (subject.school_id !== null && !subject.class_ids.includes(schoolClass.id)))
      return apiError(403, 'FORBIDDEN', 'This subject is not assigned to your class.', context.request);
    const files = Array.isArray(plan.resource_files) ? plan.resource_files : [];
    const file = files.find((item: any) => item.id === resourceId) as { url?: string; name?: string } | undefined;
    const key = file?.url ? R2Client.extractKeyFromUrl(file.url) : null;
    const uploaderId = key?.match(/^uploads\/([0-9a-f-]{36})\//i)?.[1];
    if (!key || key.includes('..') || !uploaderId) return apiError(404, 'NOT_FOUND', 'Resource upload not found.', context.request);
    const [school, staff] = await Promise.all([
      db.from('organizations').select('id').eq('id', schoolClass.school_id).eq('admin_id', uploaderId).maybeSingle(),
      db.from('school_educators').select('id').eq('school_id', schoolClass.school_id).eq('user_id', uploaderId).eq('account_status', 'active').maybeSingle(),
    ]);
    if (school.error || staff.error) return apiDbError(school.error || staff.error, context.request);
    if (!school.data && !staff.data) return apiError(403, 'FORBIDDEN', 'Resource does not belong to school teaching staff.', context.request);
    const response = await new R2Client(context.env).getObject(key);
    const headers = new Headers(response.headers);
    headers.set('Cache-Control', 'private, no-store'); headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file?.name || 'resource')}`);
    return new Response(response.body, { status: response.status, headers });
  } catch (error) {
    if (error instanceof Error && error.message.includes('404')) return apiError(404, 'NOT_FOUND', 'File not found in storage.', context.request);
    return apiDbError(error, context.request);
  }
});
