import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../lib/types';
import { getContextUser, withAuth } from '../../lib/auth';
import { apiError, apiSuccess } from '../../lib/response';
import { resolveUserOrganization } from '../../lib/resolve-organization';
import { getServiceClient } from '../../lib/supabase';
import { resolveCurriculumSchool, SchoolCurriculumError } from '../../lib/school-curriculum';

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
    const academicActions = ['createAcademicYear','fetchSchoolClasses','fetchSubjects','createClass','updateClass','deleteClass','createSubject','updateSubject','deleteSubject'];
    if (academicActions.includes(action)) {
      const scope = await resolveCurriculumSchool(supabase, getContextUser(context));
      if (!scope.isAdmin) return apiError(403, 'FORBIDDEN', 'School administrator access is required.', context.request);
      if (body.schoolId && body.schoolId !== scope.schoolId) return apiError(403, 'FORBIDDEN', 'School access denied.', context.request);
      body.schoolId = scope.schoolId;
    }
    switch (action) {
      case 'fetchCurrentSchool': return handleFetchCurrentSchool(supabase, context, body);
      case 'fetchSchoolEducators': return handleFetchSchoolEducators(supabase, context, body);
      case 'fetchSchoolClasses': return handleFetchSchoolClasses(supabase, context, body);
      case 'fetchAcademicYears': return handleFetchAcademicYears(supabase, context, body);
      case 'fetchSubjects': return handleFetchSubjects(supabase, context, body);
      case 'fetchRolePermissions': return handleFetchRolePermissions(supabase, context, body);
      case 'saveRolePermissions': return handleSaveRolePermissions(supabase, context, body);
      case 'fetchNotificationSettings': return handleFetchNotificationSettings(supabase, context, body);
      case 'saveNotificationSettings': return handleSaveNotificationSettings(supabase, context, body);
      case 'updateOrganization': return handleUpdateOrganization(supabase, context, body);
      case 'updateEducator': return handleUpdateEducator(supabase, context, body);
      case 'toggleUserStatus': return handleToggleUserStatus(supabase, context, body);
      case 'createAcademicYear': return handleCreateAcademicYear(supabase, context, body);
      case 'updateAcademicYear': return handleUpdateAcademicYear(supabase, context, body);
      case 'deleteAcademicYear': return handleDeleteAcademicYear(supabase, context, body);
      case 'activateAcademicYear': return handleActivateAcademicYear(supabase, context, body);
      case 'createClass': return handleCreateClass(supabase, context, body);
      case 'updateClass': return handleUpdateClass(supabase, context, body);
      case 'deleteClass': return handleDeleteClass(supabase, context, body);
      case 'createSubject': return handleCreateSubject(supabase, context, body);
      case 'updateSubject': return handleUpdateSubject(supabase, context, body);
      case 'deleteSubject': return handleDeleteSubject(supabase, context, body);
      case 'deactivateAllAcademicYears': return handleDeactivateAllAcademicYears(supabase, context, body);
      default:
        return apiError(400, 'VALIDATION_ERROR', `Unknown action: ${action}`, context.request);
    }
  } catch (error: any) {
    if (error instanceof SchoolCurriculumError) return apiError(error.status, 'FORBIDDEN', error.message, context.request);
    if (['22023','22P02','23505'].includes(error?.code)) return apiError(error.code === '23505' ? 409 : 400, 'VALIDATION_ERROR', error.message, context.request);
    console.error('[SchoolAdmin/Settings] Error:', error);
    return apiError(500, 'INTERNAL_ERROR', error instanceof Error ? error.message : 'Unknown error', context.request);
  }
});

async function handleFetchCurrentSchool(supabase: any, context: AuthenticatedContext, body: any) {
  const user = getContextUser(context);

  // Resolves the current user's school using the shared org resolution helper.
  // Authorization is enforced separately from the verified JWT.
  const resolved = await resolveUserOrganization(supabase, {
    userId: user.id,
    email: user.email,
    orgType: 'school',
  });

  const schoolId = resolved?.organizationId || null;

  if (!schoolId) return apiSuccess({ schoolId: null, systemConfig: null }, context.request);

  const { data: org } = await supabase.from('organizations').select('*').eq('id', schoolId).maybeSingle();

  return apiSuccess({
    schoolId,
    systemConfig: org ? {
      schoolName: org.name || '',
      schoolCode: org.code || '',
      address: org.address || '',
      phone: org.phone || '',
      email: org.email || '',
      sessionTimeout: 30,
      maxLoginAttempts: 3,
      passwordExpiryDays: 90,
      enableMFA: false,
      enableBiometric: false,
    } : null,
  }, context.request);
}

async function handleFetchSchoolEducators(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId } = body;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);

  const { data, error } = await supabase.from('school_educators').select('id, user_id, first_name, last_name, email, role, account_status, created_at, metadata').eq('school_id', schoolId).order('created_at', { ascending: false });
  if (error) throw error;
  return apiSuccess(data || [], context.request);
}

async function handleFetchSchoolClasses(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId } = body;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);

  const { data, error } = await supabase.from('school_classes').select('*').eq('school_id', schoolId).eq('account_status', 'active').order('grade', { ascending: true });
  if (error) throw error;
  return apiSuccess(data || [], context.request);
}

async function handleFetchAcademicYears(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId } = body;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);

  const { data, error } = await supabase.from('curriculum_academic_years').select('*').eq('school_id', schoolId).eq('is_active', true).order('year', { ascending: false });
  if (error) throw error;
  return apiSuccess(data || [], context.request);
}

async function handleFetchSubjects(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId } = body;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);

  const { data, error } = await supabase.from('curriculum_subjects').select('*').or(`school_id.eq.${schoolId},school_id.is.null`).eq('is_active', true).order('display_order', { ascending: true });
  if (error) throw error;

  return apiSuccess((data || []).map((subject: any) => ({ ...subject,
    classIds: subject.class_ids || [], type: subject.subject_type, is_shared: subject.school_id === null,
  })), context.request);
}

async function handleFetchRolePermissions(supabase: any, context: AuthenticatedContext, body: any) {
  const user = getContextUser(context);

  const { data, error } = await supabase.from('user_settings').select('privacy_settings').eq('user_id', user.id).maybeSingle();
  if (error) throw error;
  return apiSuccess(data?.privacy_settings?.rolePermissions || null, context.request);
}

async function handleSaveRolePermissions(supabase: any, context: AuthenticatedContext, body: any) {
  const user = getContextUser(context);
  const { permissions } = body;
  if (!permissions) return apiError(400, 'VALIDATION_ERROR', 'permissions is required', context.request);

  const { data: existing } = await supabase.from('user_settings').select('id, privacy_settings').eq('user_id', user.id).maybeSingle();

  const updatedPrivacySettings = { ...(existing?.privacy_settings || {}), rolePermissions: permissions };

  if (existing) {
    const { error } = await supabase.from('user_settings').update({ privacy_settings: updatedPrivacySettings, updated_at: new Date().toISOString(), updated_by: user.id }).eq('user_id', user.id);
    if (error) throw error;
  } else {
    const { error } = await supabase.from('user_settings').insert({ user_id: user.id, privacy_settings: updatedPrivacySettings, notification_preferences: {}, ui_preferences: {}, communication_preferences: {}, updated_by: user.id });
    if (error) throw error;
  }

  return apiSuccess({ success: true }, context.request);
}

async function handleFetchNotificationSettings(supabase: any, context: AuthenticatedContext, body: any) {
  const user = getContextUser(context);

  const { data, error } = await supabase.from('user_settings').select('notification_preferences').eq('user_id', user.id).maybeSingle();
  if (error) throw error;
  return apiSuccess(data?.notification_preferences?.notificationSettings || null, context.request);
}

async function handleSaveNotificationSettings(supabase: any, context: AuthenticatedContext, body: any) {
  const user = getContextUser(context);
  const { settings } = body;
  if (!settings) return apiError(400, 'VALIDATION_ERROR', 'settings is required', context.request);

  const { data: existing } = await supabase.from('user_settings').select('id, notification_preferences').eq('user_id', user.id).maybeSingle();

  const updatedPreferences = { ...(existing?.notification_preferences || {}), notificationSettings: settings };

  if (existing) {
    const { error } = await supabase.from('user_settings').update({ notification_preferences: updatedPreferences, updated_at: new Date().toISOString(), updated_by: user.id }).eq('user_id', user.id);
    if (error) throw error;
  } else {
    const { error } = await supabase.from('user_settings').insert({ user_id: user.id, notification_preferences: updatedPreferences, privacy_settings: {}, ui_preferences: {}, communication_preferences: {}, updated_by: user.id });
    if (error) throw error;
  }

  return apiSuccess({ success: true }, context.request);
}

async function handleUpdateOrganization(supabase: any, context: AuthenticatedContext, body: any) {
  const { id, name, address, phone, email } = body;
  if (!id) return apiError(400, 'VALIDATION_ERROR', 'id is required', context.request);

  // Update Skillpassport DB (app-specific fields: address, phone, email, etc.)
  const { error } = await supabase
    .from('organizations')
    .update({ name, address, phone, email, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('organization_type', 'school');
  
  if (error) throw error;

  // If name changed, sync to SSO DB (source of truth for auth-related org data)
  // SSO stores minimal org data (id, name, slug) for auth contexts like org switcher
  if (name && context.env.SSO_SERVICE) {
    try {
      await context.env.SSO_SERVICE.updateOrganization({ id, name });
      console.log(`[settings] Synced org name to SSO: ${id} -> "${name}"`);
    } catch (syncError) {
      // Don't fail request if SSO sync fails - Skillpassport update succeeded
      console.error('[settings] Failed to sync org name to SSO:', syncError);
    }
  }

  return apiSuccess({ success: true }, context.request);
}

async function handleUpdateEducator(supabase: any, context: AuthenticatedContext, body: any) {
  const { id, firstName, lastName, email, role, accountStatus, permissions } = body;
  if (!id) return apiError(400, 'VALIDATION_ERROR', 'id is required', context.request);

  const { error } = await supabase.from('school_educators').update({ first_name: firstName, last_name: lastName, email, role, account_status: accountStatus, metadata: { permissions }, updated_at: new Date().toISOString() }).eq('id', id);
  if (error) throw error;
  return apiSuccess({ success: true }, context.request);
}

async function handleToggleUserStatus(supabase: any, context: AuthenticatedContext, body: any) {
  const { id, accountStatus } = body;
  if (!id) return apiError(400, 'VALIDATION_ERROR', 'id is required', context.request);

  const { error } = await supabase.from('school_educators').update({ account_status: accountStatus, updated_at: new Date().toISOString() }).eq('id', id);
  if (error) throw error;
  return apiSuccess({ success: true }, context.request);
}

function academicYearError(value: unknown): string | null {
  if (typeof value !== 'string' || !/^[1-9][0-9]{3}-[1-9][0-9]{3}$/.test(value.trim())) {
    return 'Use two four-digit years in YYYY-YYYY format, for example 2026-2027.';
  }
  const year = value.trim();
  return Number(year.slice(5)) === Number(year.slice(0, 4)) + 1
    ? null : 'Academic years must be consecutive, for example 2026-2027.';
}

async function handleCreateAcademicYear(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId, year, startDate, endDate } = body;
  if (!schoolId || !year || !startDate || !endDate) {
    return apiError(400, 'VALIDATION_ERROR', 'schoolId, year, startDate, endDate are required', context.request);
  }
  const validationError = academicYearError(year);
  if (validationError) return apiError(400, 'VALIDATION_ERROR', validationError, context.request);

  const { data, error } = await supabase.from('curriculum_academic_years').insert({ school_id: schoolId, year: year.trim(), start_date: startDate, end_date: endDate, is_active: true, is_current: false }).select().single();
  if (error) throw error;
  return apiSuccess(data, context.request);
}

async function handleUpdateAcademicYear(supabase: any, context: AuthenticatedContext, body: any) {
  const { id, year, startDate, endDate } = body;
  if (!id) return apiError(400, 'VALIDATION_ERROR', 'id is required', context.request);
  const validationError = academicYearError(year);
  if (validationError) return apiError(400, 'VALIDATION_ERROR', validationError, context.request);

  const { error } = await supabase.from('curriculum_academic_years').update({ year: year.trim(), start_date: startDate, end_date: endDate, updated_at: new Date().toISOString() }).eq('id', id);
  if (error) throw error;
  return apiSuccess({ success: true }, context.request);
}

async function handleDeleteAcademicYear(supabase: any, context: AuthenticatedContext, body: any) {
  const { id } = body;
  if (!id) return apiError(400, 'VALIDATION_ERROR', 'id is required', context.request);

  const { error } = await supabase.from('curriculum_academic_years').delete().eq('id', id);
  if (error) throw error;
  return apiSuccess({ success: true }, context.request);
}

async function handleActivateAcademicYear(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId, yearId } = body;
  if (!schoolId || !yearId) return apiError(400, 'VALIDATION_ERROR', 'schoolId and yearId are required', context.request);

  const { error: deactivateError } = await supabase.from('curriculum_academic_years').update({ is_current: false }).eq('school_id', schoolId);
  if (deactivateError) throw deactivateError;

  const { error } = await supabase.from('curriculum_academic_years').update({ is_current: true }).eq('id', yearId);
  if (error) throw error;
  return apiSuccess({ success: true }, context.request);
}

async function handleDeactivateAllAcademicYears(supabase: any, context: AuthenticatedContext, body: any) {
  const { schoolId } = body;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'schoolId is required', context.request);

  const { error } = await supabase.from('curriculum_academic_years').update({ is_current: false }).eq('school_id', schoolId);
  if (error) throw error;
  return apiSuccess({ success: true }, context.request);
}

async function handleCreateClass(supabase: any, context: AuthenticatedContext, body: any) {
  const { data, error } = await supabase.rpc('save_school_class_configuration', {
    p_school_id: body.schoolId, p_id: null, p_data: body.classConfig,
  });
  if (error) throw error;
  return apiSuccess(data, context.request);
}

async function handleUpdateClass(supabase: any, context: AuthenticatedContext, body: any) {
  if (!body.id) return apiError(400, 'VALIDATION_ERROR', 'Class is required.', context.request);
  const { data, error } = await supabase.rpc('save_school_class_configuration', {
    p_school_id: body.schoolId, p_id: body.id, p_data: body.classConfig,
  });
  if (error) throw error;
  return apiSuccess(data, context.request);
}

async function handleDeleteClass(supabase: any, context: AuthenticatedContext, body: any) {
  if (!body.id) return apiError(400, 'VALIDATION_ERROR', 'Class is required.', context.request);
  const { data, error } = await supabase.rpc('delete_school_class_configuration', { p_school_id: body.schoolId, p_id: body.id });
  if (error) throw error;
  return apiSuccess(data, context.request);
}

async function saveSubject(supabase: any, context: AuthenticatedContext, body: any, update: boolean) {
  if (update && !body.id) return apiError(400, 'VALIDATION_ERROR', 'Subject is required.', context.request);
  const { data, error } = await supabase.rpc('save_school_subject_configuration', {
    p_school_id: body.schoolId, p_id: update ? body.id : null,
    p_data: { name: body.name, code: body.code, type: body.type, classes: body.classes, description: body.description },
  });
  if (error) throw error;
  return apiSuccess(data, context.request);
}
async function handleCreateSubject(supabase: any, context: AuthenticatedContext, body: any) { return saveSubject(supabase, context, body, false); }
async function handleUpdateSubject(supabase: any, context: AuthenticatedContext, body: any) { return saveSubject(supabase, context, body, true); }

async function handleDeleteSubject(supabase: any, context: AuthenticatedContext, body: any) {
  const { id } = body;
  if (!id) return apiError(400, 'VALIDATION_ERROR', 'id is required', context.request);

  const subject = await supabase.from('curriculum_subjects').select('name').eq('id', id).eq('school_id', body.schoolId).maybeSingle();
  if (subject.error) throw subject.error;
  if (!subject.data) return apiError(404, 'NOT_FOUND', 'Subject not found in your school.', context.request);
  const used = await supabase.from('curriculums').select('id').eq('school_id', body.schoolId).eq('subject', subject.data.name).limit(1);
  if (used.error) throw used.error;
  if (used.data?.length) return apiError(409, 'VALIDATION_ERROR', 'This subject has a curriculum. Remove its curriculum before deactivating it.', context.request);
  const { error } = await supabase.from('curriculum_subjects').update({ is_active: false, updated_at: new Date().toISOString() }).eq('id', id).eq('school_id', body.schoolId).select('id').maybeSingle();
  if (error) throw error;
  return apiSuccess({ success: true }, context.request);
}
