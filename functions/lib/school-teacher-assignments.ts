import type { AuthenticatedContext } from '@rareminds-eym/auth-core';
import { getContextUser } from './auth';
import { getServiceClient } from './supabase';
import { apiError, apiSuccess, apiDbError } from './response';
import { resolveCurriculumSchool, SchoolCurriculumError } from './school-curriculum';

export async function schoolTeacherAssignmentAction(context: AuthenticatedContext, action: string, params: Record<string, unknown>) {
  const db = getServiceClient(context.env);
  try {
    const actor = getContextUser(context);
    const scope = await resolveCurriculumSchool(db, actor);
    if (!scope.isAdmin) return apiError(403, 'FORBIDDEN', 'School administrator access is required.', context.request);
    let classId = params.classId;
    if (action === 'remove-assignment') {
      const result = await db.from('school_educator_class_assignments').select('class_id').eq('id', params.assignmentId).maybeSingle();
      if (result.error) throw result.error;
      classId = result.data?.class_id;
    }
    if (typeof classId !== 'string') return apiError(400, 'VALIDATION_ERROR', 'Select a class.', context.request);
    const { data: schoolClass, error } = await db.from('school_classes')
      .select('id, name, academic_year, account_status').eq('id', classId).eq('school_id', scope.schoolId).maybeSingle();
    if (error) throw error;
    if (!schoolClass) return apiError(404, 'NOT_FOUND', 'Class not found in your school.', context.request);
    if (action === 'assignment-configuration' || action === 'fetch-assignments') {
      const assignments = await db.from('school_educator_class_assignments')
        .select('*, school_educators(id, first_name, last_name, email)').eq('class_id', classId).order('subject');
      if (assignments.error) throw assignments.error;
      if (action === 'fetch-assignments') return apiSuccess(assignments.data, context.request);
      const [subjects, educators] = await Promise.all([
        db.from('curriculum_subjects').select('id, name, subject_code, subject_type, class_ids')
          .eq('school_id', scope.schoolId).eq('is_active', true).order('name'),
        db.from('school_educators').select('id, first_name, last_name, email')
          .eq('school_id', scope.schoolId).eq('account_status', 'active').in('role', ['subject_teacher', 'class_teacher']).order('first_name'),
      ]);
      if (subjects.error) throw subjects.error;
      if (educators.error) throw educators.error;
      return apiSuccess({ schoolClass, subjects: subjects.data, educators: educators.data, assignments: assignments.data }, context.request);
    }
    if (action === 'remove-assignment') {
      const result = await db.from('school_educator_class_assignments').delete()
        .eq('id', params.assignmentId).eq('class_id', classId);
      if (result.error) throw result.error;
      return apiSuccess({ deleted: true }, context.request);
    }
    if (action === 'link-assignment-subject') {
      if (typeof params.subjectId !== 'string' || !params.subjectId)
        return apiError(400, 'VALIDATION_ERROR', 'Select a subject.', context.request);
      const result = await db.rpc('link_school_assignment_subject', {
        p_school_id: scope.schoolId, p_class_id: classId, p_subject_id: params.subjectId,
      });
      if (result.error) throw result.error;
      return apiSuccess(result.data, context.request);
    }
    if (typeof params.subjectId !== 'string' || !params.subjectId || typeof params.educatorId !== 'string' || !params.educatorId)
      return apiError(400, 'VALIDATION_ERROR', 'Select a subject and teacher.', context.request);
    const result = await db.rpc('save_school_teacher_assignment', {
      p_school_id: scope.schoolId, p_class_id: classId, p_subject_id: params.subjectId,
      p_educator_id: params.educatorId, p_assigned_by: actor.id,
      p_assignment_id: params.assignmentId || null, p_is_primary: params.isPrimary === true,
    });
    if (result.error) throw result.error;
    return apiSuccess(result.data, context.request);
  } catch (error: unknown) {
    if (error instanceof SchoolCurriculumError) return apiError(error.status, 'FORBIDDEN', error.message, context.request);
    const failure = error as { code?: string; message?: string };
    if (['22023', '22P02', '23505', '40001'].includes(failure.code || ''))
      return apiError(['23505', '40001'].includes(failure.code || '') ? 409 : 400, 'VALIDATION_ERROR', failure.message || 'Unable to save assignment.', context.request);
    return apiDbError(error, context.request);
  }
}
