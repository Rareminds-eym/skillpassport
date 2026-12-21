import { withEducatorCourseAccess } from '../../../lib/educator-course-access';
import { EducatorAccessError } from '../../../lib/educator-data-access';
﻿import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../../lib/types';
import { getServiceClient } from '../../../lib/supabase';
import { apiSuccess, apiDbError, apiError } from '../../../lib/response';

const getSub = (context: AuthenticatedContext) => getServiceClient(context.env as any);


export const handleGetUserById = withEducatorCourseAccess('list', async (params, context, startTime, access) => {
  if (!Array.isArray(params.ids) || !params.ids.length || params.ids.some(id => typeof id !== 'string')) return apiError(400, 'VALIDATION_ERROR', 'Missing or invalid user identifiers', context.request, { startTime });
  const projection = 'id,firstName,lastName';
  if (params.select !== undefined && (typeof params.select !== 'string' || params.select.replace(/\s/g, '') !== projection)) throw new EducatorAccessError('Only public educator names may be selected', 400);
  const courses = await access.db.from('courses').select('educator_id').in('course_id', access.courseIds).is('deleted_at', null);
  if (courses.error) return apiDbError(courses.error, context.request, { startTime });
  const owners = new Set((courses.data ?? []).map(row => row.educator_id));
  owners.add(context.data.user.sub);
  if (params.ids.some(id => !owners.has(id))) throw new EducatorAccessError('User is outside the authorized course catalogue');
  const { data, error } = await access.db.from('users').select(projection).in('id', params.ids);
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess(data || [], context.request, { startTime });
});

export async function handleGetLearnersByEmails(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { emails } = params;
  if (!emails || !Array.isArray(emails) || emails.length === 0) {
    return apiError(400, 'VALIDATION_ERROR', 'Missing emails array', context.request, { startTime });
  }
  const { data, error } = await supabase
    .from('learners')
    .select('id, user_id, email')
    .in('email', emails).in('id', params.authorizedLearnerIds);
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess(data || [], context.request, { startTime });
}

export async function handleFetchLearnerProjects(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { learnerId } = params;
  if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
  const { data, error } = await supabase.from('projects').select('*').eq('learner_id', learnerId);
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess(data || [], context.request, { startTime });
}

export async function handleFetchLearnerCertificates(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { learnerId } = params;
  if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
  const { data, error } = await supabase.from('certificates').select('*').eq('learner_id', learnerId);
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess(data || [], context.request, { startTime });
}

export async function handleFetchLearnersByIds(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { ids } = params;
  if (!ids?.length) return apiError(400, 'VALIDATION_ERROR', 'Missing ids', context.request, { startTime });
  const { data, error } = await supabase.from('learners').select('*').in('id', ids).in('id', params.authorizedLearnerIds);
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess(data || [], context.request, { startTime });
}

export async function handleFetchLearnersWithFilters(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { filters } = params;
  let query = supabase.from('learners').select('*').in('id', params.authorizedLearnerIds);
  if (filters) {
    if (filters.school_id) query = query.eq('school_id', filters.school_id);
    if (Array.isArray(filters.school_class_id)) query = query.in('school_class_id', filters.school_class_id);
    else if (filters.school_class_id) query = query.eq('school_class_id', filters.school_class_id);
    if (filters.branch_field) query = query.eq('branch_field', filters.branch_field);
    if (filters.grade) query = query.eq('grade', filters.grade);
    if (filters.search) query = query.or(`name.ilike.%${filters.search}%,email.ilike.%${filters.search}%`);
    if (filters.limit) query = query.limit(filters.limit);
  }
  const { data, error } = await query.order('name', { ascending: true });
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess(data || [], context.request, { startTime });
}

export async function handleFetchClassesByIds(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { ids } = params;
  if (!ids?.length) return apiError(400, 'VALIDATION_ERROR', 'Missing ids', context.request, { startTime });
  const { data, error } = await supabase.from('school_classes').select('id, name, grade, section').in('id', ids).in('id', params.authorizedSchoolClassIds);
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess(data || [], context.request, { startTime });
}

export async function handleGetAssignedLearnerIds(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { assignmentId } = params;
  if (!assignmentId) return apiError(400, 'VALIDATION_ERROR', 'Missing assignmentId', context.request, { startTime });
  const { data, error } = await supabase.from('learner_assignments').select('learner_id').eq('assignment_id', assignmentId).in('assignment_id', params.authorizedAssignmentIds).in('learner_id', params.authorizedLearnerUserIds).eq('is_deleted', false);
  if (error) return apiDbError(error, context.request, { startTime });
  const recordIds = new Map<string, string>(params.authorizedLearnerRecords.map((row: { id: string; user_id: string | null }) => [row.user_id, row.id]));
  return apiSuccess((data || []).map((row: { learner_id: string }) => recordIds.get(row.learner_id)), context.request, { startTime });
}

export async function handleFetchLearnerAssignmentSubmissions(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { learnerId } = params;
  if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
  const { data, error } = await supabase
    .from('learner_assignments')
    .select('*, assignments(title, description, course_name, course_code, assignment_type, due_date, total_points, skill_outcomes, educator_name)')
    .in('learner_id', params.authorizedLearnerUserIds).in('assignment_id', params.authorizedAssignmentIds).eq('is_deleted', false);
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess(data || [], context.request, { startTime });
}

export async function handleFetchLearnerProfilesData(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { schoolId, classIds } = params;
  let query = supabase.from('learners').select('profile, grade').in('id', params.authorizedLearnerIds).eq('is_deleted', false);
  if (schoolId) query = query.eq('school_id', schoolId);
  if (classIds?.length) query = query.in('school_class_id', classIds);
  const { data, error } = await query;
  if (error) return apiDbError(error, context.request, { startTime });
  const depts = [...new Set((data || []).map((s: any) => s.profile?.department).filter(Boolean))];
  const years = [...new Set((data || []).map((s: any) => s.profile?.year || s.grade).filter(Boolean))];
  return apiSuccess({ departments: depts, years }, context.request, { startTime });
}

export async function handleGetEducatorLearners(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { educatorType, schoolId, collegeId, assignedClassIds } = params;
  if (!educatorType) return apiError(400, 'VALIDATION_ERROR', 'Missing educatorType', context.request, { startTime });

  try {
    let query = supabase.from('learners').select('id, user_id, email, name, grade, section, roll_number, school_id, school_class_id, college_id').in('id', params.authorizedLearnerIds).eq('is_deleted', false);

    if (educatorType === 'school') {
      if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'Missing schoolId for school educator', context.request, { startTime });
      query = query.eq('school_id', schoolId);
      if (assignedClassIds && assignedClassIds.length > 0) {
        query = query.in('school_class_id', assignedClassIds);
      }
    } else if (educatorType === 'college') {
      if (!collegeId) return apiError(400, 'VALIDATION_ERROR', 'Missing collegeId for college educator', context.request, { startTime });
      query = query.eq('college_id', collegeId);
    }

    const { data: learners, error } = await query.order('name');
    if (error) return apiDbError(error, context.request, { startTime });

    const mapped = (learners || []).map((l: any) => ({
      id: l.user_id || l.id,
      user_id: l.user_id,
      email: l.email,
      name: l.name || l.email,
      grade: l.grade || 'N/A',
      section: l.section || '',
      rollNumber: l.roll_number || '',
      school_id: l.school_id || l.college_id || '',
      school_class_id: l.school_class_id
    }));

    return apiSuccess(mapped, context.request, { startTime });
  } catch (error) {
    return apiDbError(error, context.request, { startTime });
  }
}






