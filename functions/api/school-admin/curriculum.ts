import type { AuthenticatedPagesContext as AuthenticatedContext, PagesEnv } from '../../lib/types';
import { getContextUser, withAuth } from '../../lib/auth';
import { apiError, apiSuccess } from '../../lib/response';
import { getServiceClient } from '../../lib/supabase';
import { SchoolCurriculumError, schoolCurriculumActions, schoolCurriculumAction, resolveCurriculumSchool } from '../../lib/school-curriculum';
import { requireSubscriptionAccess } from '../../shared/lib/subscription-access';

export const onRequestPost = withAuth(async (context: AuthenticatedContext) => {
  const user = getContextUser(context);
  const supabase = getServiceClient(context.env);

  // Feature Gate: Lock Curriculum Builder
  const orgId = (user as { org_id?: string }).org_id;
  const access = await requireSubscriptionAccess({ env: context.env as PagesEnv, request: context.request, actorId: user.id,
    subject: orgId ? { kind: 'organization', id: orgId } : { kind: 'user', id: user.id },
    mode: 'read', feature: { key: 'curriculum_builder' } });
  if (access instanceof Response) {
    if (access.status === 403) return apiError(403, 'FEATURE_ACCESS_DENIED', 'Curriculum Builder requires an active plan or Curriculum Builder add-on.', context.request);
    return access;
  }
  let body: any;
  try {
    body = await context.request.json();
  } catch {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON body', context.request);
  }

  const { action } = body;
  try {
    if (schoolCurriculumActions.has(action)) return apiSuccess(await schoolCurriculumAction(supabase, user, body), context.request);
    const scope = await resolveCurriculumSchool(supabase, user);
    if (body.schoolId && body.schoolId !== scope.schoolId) return apiError(403, 'FORBIDDEN', 'School access denied.', context.request);
    body.schoolId = scope.schoolId;
    if (body.organizationId && body.organizationId !== scope.schoolId) return apiError(403, 'FORBIDDEN', 'School access denied.', context.request);
    if (body.curriculumId) {
      const { data: target, error } = await supabase.from('curriculums').select('id,school_id,created_by,status')
        .eq('id', body.curriculumId).eq('school_id', scope.schoolId).maybeSingle();
      if (error) throw error;
      if (!target) return apiError(404, 'NOT_FOUND', 'Curriculum not found in your school.', context.request);
      if (action === 'deleteCurriculum' && (!scope.isAdmin && (target.created_by !== user.id || target.status === 'approved' || target.status === 'pending_approval'))) {
        return apiError(403, 'FORBIDDEN', 'You cannot delete this curriculum.', context.request);
      }
    }
    switch (action) {
      case 'initUser': return handleInitUser(supabase, context, body);
      case 'getClassesBySchool': return handleGetClassesBySchool(supabase, context, body);
      case 'getAvailableCurriculums': return handleGetAvailableCurriculums(supabase, context, body);
      case 'getCurriculumPreview': return handleGetCurriculumPreview(supabase, context, body);
      case 'checkExistingCurriculum': return handleCheckExistingCurriculum(supabase, context, body);
      case 'deleteCurriculum': return handleDeleteCurriculum(supabase, context, body);
      case 'getCopiedCurriculum': return handleGetCopiedCurriculum(supabase, context, body);
      case 'getOrganizationName': return handleGetOrganizationName(supabase, context, body);
      case 'getAvailableClasses': return handleGetClassesBySchool(supabase, context, body);
      default:
        return apiError(400, 'VALIDATION_ERROR', `Unknown action: ${action}`, context.request);
    }
  } catch (error) {
    if (error instanceof SchoolCurriculumError) return apiError(error.status, 'VALIDATION_ERROR', error.message, context.request);
    console.error('[SchoolAdmin/Curriculum] Error:', error);
    return apiError(500, 'INTERNAL_ERROR', error instanceof Error ? error.message : 'Unknown error', context.request);
  }
});

async function handleInitUser(supabase: any, context: AuthenticatedContext, _body: any) {
  const user = getContextUser(context);
  const scope = await resolveCurriculumSchool(supabase, user);
  const { data: educator, error } = await supabase.from('school_educators').select('id, school_id')
    .eq('user_id', user.id).eq('school_id', scope.schoolId).maybeSingle();
  if (error) throw error;
  return apiSuccess({ userId: user.id, isSchoolAdmin: scope.isAdmin,
    educatorData: educator || { id: user.id, school_id: scope.schoolId },
  }, context.request);
}

async function handleGetClassesBySchool(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId } = body;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);

  const { data, error } = await supabase.from('school_classes').select('grade, academic_year').eq('school_id', schoolId).eq('account_status', 'active').order('grade');
  if (error) throw error;
  return apiSuccess(data || [], context.request);
}

async function handleGetAvailableCurriculums(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId, academicYear, classGrade, subject } = body;
  if (!schoolId || !academicYear || !classGrade || !subject) {
    return apiError(400, 'VALIDATION_ERROR', 'schoolId, academicYear, classGrade, and subject are required', context.request);
  }

  const { data, error } = await supabase
    .from('curriculums')
    .select('id, subject, class, academic_year, status, last_modified, curriculum_chapters(id, name, order_number)')
    .eq('school_id', schoolId)
    .eq('academic_year', academicYear)
    .eq('class', classGrade)
    .eq('subject', subject)
    .in('status', ['approved', 'draft'])
    .order('last_modified', { ascending: false });

  if (error) throw error;
  return apiSuccess(data || [], context.request);
}

async function handleGetCurriculumPreview(supabase: any, context: AuthenticatedContext, body: any) {
  const { curriculumId } = body;
  if (!curriculumId) return apiError(400, 'VALIDATION_ERROR', 'curriculumId is required', context.request);

  const { data, error } = await supabase
    .from('curriculums')
    .select('id, subject, class, academic_year, curriculum_chapters(id, name, description, order_number, curriculum_learning_outcomes(id, outcome))')
    .eq('id', curriculumId)
    .maybeSingle();

  if (error) throw error;
  return apiSuccess(data, context.request);
}

async function handleCheckExistingCurriculum(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId, subject, classGrade, academicYear } = body;
  if (!schoolId || !subject || !classGrade || !academicYear) {
    return apiError(400, 'VALIDATION_ERROR', 'schoolId, subject, classGrade, academicYear are required', context.request);
  }

  const { data, error } = await supabase
    .from('curriculums')
    .select('id, status')
    .eq('school_id', schoolId)
    .eq('subject', subject)
    .eq('class', classGrade)
    .eq('academic_year', academicYear)
    .maybeSingle();

  if (error) throw error;
  return apiSuccess(data, context.request);
}

async function handleDeleteCurriculum(supabase: any, context: AuthenticatedContext, body: any) {
  const { curriculumId } = body;
  if (!curriculumId) return apiError(400, 'VALIDATION_ERROR', 'curriculumId is required', context.request);

  const { error } = await supabase.from('curriculums').delete().eq('id', curriculumId);
  if (error) throw error;
  return apiSuccess({ success: true }, context.request);
}

async function handleGetCopiedCurriculum(supabase: any, context: AuthenticatedContext, body: any) {
  const { curriculumId } = body;
  if (!curriculumId) return apiError(400, 'VALIDATION_ERROR', 'curriculumId is required', context.request);

  const { data, error } = await supabase
    .from('curriculums')
    .select('id, subject, class, academic_year, status, curriculum_chapters(id, name, code, description, order_number, estimated_duration, duration_unit, curriculum_learning_outcomes(id, outcome, bloom_level, outcome_assessment_mappings(id, assessment_type_id, weightage, assessment_types(id, name))))')
    .eq('id', curriculumId)
    .maybeSingle();

  if (error) throw error;
  return apiSuccess(data, context.request);
}

async function handleGetOrganizationName(supabase: any, context: AuthenticatedContext, body: any) {
  const { organizationId } = body;
  if (!organizationId) return apiError(400, 'VALIDATION_ERROR', 'organizationId is required', context.request);

  const { data, error } = await supabase.from('organizations').select('name').eq('id', organizationId).maybeSingle();
  if (error) throw error;
  return apiSuccess(data?.name || '', context.request);
}
