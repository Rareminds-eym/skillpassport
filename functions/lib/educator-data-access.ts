import { readAllRows as readScopeRows } from './read-all-rows';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthenticatedPagesContext } from './types';
import { ROLE_CATEGORIES } from './roleCategories';

export class EducatorAccessError extends Error {
  constructor(message: string, public status = 403) { super(message); }
}
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
type ScopedLearner = { id: string; user_id: string | null; email: string | null; school_class_id: string | null };
export function requireEducatorIdentity(context: AuthenticatedPagesContext) {
  const user = context.data.user;
  const roles: readonly string[] = [...ROLE_CATEGORIES.educator, ...ROLE_CATEGORIES.admin];
  if (!user?.sub || !user.roles?.some(role => roles.includes(role))) {
    throw new EducatorAccessError('Educator access is required');
  }
  return user;
}

/** A profile table is selected by verified role, never by a caller's table flag. */
export async function resolveEducatorProfile(db: SupabaseClient, context: AuthenticatedPagesContext) {
  const user = requireEducatorIdentity(context);
  const college = user.roles.includes('college_educator') || user.roles.includes('college_admin');
  const table = college ? 'college_lecturers' : 'school_educators';
  const result = await db.from(table).select('*').eq('user_id', user.sub).maybeSingle();
  if (result.error) throw result.error;
  const row = result.data;
  const orgId = college ? row?.collegeId : row?.school_id;
  if (orgId && user.org_id && orgId !== user.org_id) throw new EducatorAccessError('Educator organization does not match the authenticated context');
  return { user, table, row, orgId, college };
}

export async function resolveEducatorLearners(db: SupabaseClient, context: AuthenticatedPagesContext) {
  const profile = await resolveEducatorProfile(db, context);
  if (!profile.row || !profile.orgId) throw new EducatorAccessError('Academic educator membership is required');
  if (profile.user.org_id !== profile.orgId) throw new EducatorAccessError('Active academic organization is required');
  let query = db.from('learners').select('id,user_id,email,school_id,college_id,school_class_id').eq(profile.college ? 'college_id' : 'school_id', profile.orgId).eq('is_deleted', false);
  let classIds: string[] | null = null;
  const administratorRoles: readonly string[] = ROLE_CATEGORIES.admin;
  if (!profile.college && !profile.user.roles.some(role => administratorRoles.includes(role))) {
    const assigned = await readScopeRows<{ class_id: string }>(db.from('school_educator_class_assignments').select('class_id').eq('educator_id', profile.row.id).order('class_id'));
    classIds = assigned.map(row => row.class_id);
    query = query.in('school_class_id', classIds);
  }
  // Continue until empty, including when the server caps pages below our range.
  const learners = await readScopeRows<ScopedLearner>(query.order('id'));
  return { ...profile, learners, classIds };
}

export const educatorLearnerReads = new Set(['get-learners-by-emails', 'fetch-learner-projects',
  'fetch-learner-certificates', 'fetch-learners-by-ids', 'fetch-learners-with-filters',
  'fetch-classes-by-ids', 'get-assigned-learner-ids', 'fetch-learner-assignment-submissions',
  'fetch-learner-profiles-data', 'get-educator-learners']);

const identifiers = (value: unknown): string[] => {
  if (!Array.isArray(value) || !value.length || value.some(id => typeof id !== 'string' || !id.trim())) throw new EducatorAccessError('Missing or invalid identifiers', 400);
  return value;
};

/** Canonicalize only references belonging to the verified academic scope.
 * Record IDs and user IDs are distinct supported namespaces; an ambiguous
 * reference is rejected rather than selecting one of two learner records.
 */
export async function authorizeEducatorLearnerRead(db: SupabaseClient, context: AuthenticatedPagesContext, params: Record<string, unknown>, action: string) {
  const scope = await resolveEducatorLearners(db, context);
  const reject = () => { throw new EducatorAccessError('Learner data is outside the educator scope'); };
  const resolve = (reference: unknown) => {
    if (typeof reference !== 'string' || !reference.trim()) throw new EducatorAccessError('Invalid learner reference', 400);
    const matches = scope.learners.filter(row => row.id === reference || row.user_id === reference);
    if (matches.length !== 1) return reject();
    return matches[0];
  };
  if (params.schoolId !== undefined && (scope.college || params.schoolId !== scope.orgId)) reject();
  if (params.collegeId !== undefined && (!scope.college || params.collegeId !== scope.orgId)) reject();
  if (params.educatorType !== undefined && params.educatorType !== (scope.college ? 'college' : 'school')) reject();
  if (params.filters !== undefined && !isRecord(params.filters)) throw new EducatorAccessError('Invalid learner filters', 400);
  const filters = isRecord(params.filters) ? { ...params.filters } : {};
  if (filters.search !== undefined && typeof filters.search !== 'string') throw new EducatorAccessError('Invalid learner search', 400);
  if (filters.limit !== undefined && (typeof filters.limit !== 'number' || !Number.isSafeInteger(filters.limit) || filters.limit <= 0)) throw new EducatorAccessError('Invalid learner limit', 400);
  if (filters.school_id !== undefined && (scope.college || filters.school_id !== scope.orgId)) reject();
  if (filters.college_id !== undefined && (!scope.college || filters.college_id !== scope.orgId)) reject();
  params.authorizedLearnerIds = scope.learners.map(row => row.id);
  params.authorizedLearnerUserIds = scope.learners.map(row => row.user_id).filter((id): id is string => typeof id === 'string');
  params.authorizedLearnerRecords = scope.learners;
  if (action === 'fetch-learners-by-ids') params.ids = identifiers(params.ids).map(id => resolve(id).id);
  if (action === 'get-learners-by-emails') {
    const emails = identifiers(params.emails);
    if (emails.some(email => !scope.learners.some(row => row.email === email))) reject();
  }
  if (['fetch-learner-projects', 'fetch-learner-certificates', 'fetch-learner-assignment-submissions'].includes(action)) {
    const learner = resolve(params.learnerId);
    params.learnerId = learner.id;
    params.authorizedLearnerUserIds = learner.user_id ? [learner.user_id] : [];
  }
  const hasClassFilter = (value: unknown) => value !== undefined && (!Array.isArray(value) || value.length > 0);
  const needsSchoolClasses = action === 'fetch-classes-by-ids' || action === 'get-assigned-learner-ids'
    || action === 'fetch-learner-assignment-submissions' || hasClassFilter(filters.school_class_id)
    || hasClassFilter(params.classIds) || hasClassFilter(params.assignedClassIds);
  if (needsSchoolClasses) {
    if (scope.college) reject();
    const classIds = await resolveSchoolClasses(db, scope);
    params.authorizedSchoolClassIds = classIds;
    for (const value of [params.classIds, params.assignedClassIds, filters.school_class_id]) {
      if (value === undefined || (Array.isArray(value) && !value.length)) continue;
      const requested = identifiers(typeof value === 'string' ? [value] : value);
      if (requested.some(id => !classIds.includes(id))) reject();
    }
    if (action === 'fetch-classes-by-ids') {
      const requested = identifiers(params.ids);
      if (requested.some(id => !classIds.includes(id))) reject();
    }
    if (['get-assigned-learner-ids', 'fetch-learner-assignment-submissions'].includes(action)) {
      if (action === 'get-assigned-learner-ids') identifiers([params.assignmentId]);
      const school = await resolveSchoolAssignmentScope(db, scope, classIds);
      const assignmentIds = school.assignments.map(row => row.assignment_id);
      if (action === 'get-assigned-learner-ids' && !assignmentIds.includes(String(params.assignmentId))) reject();
      params.authorizedAssignmentIds = assignmentIds;
    }
  }
  params.filters = filters;
}

type SchoolAssignment = { assignment_id: string; educator_id: string; school_class_id: string | null; total_points: number };

/** Shared ownership source for learner history and school assignment operations. */
async function resolveSchoolClasses(db: SupabaseClient, scope: Awaited<ReturnType<typeof resolveEducatorLearners>>) {
  if (scope.college) throw new EducatorAccessError('School assignment access requires school membership');
  let classesQuery = db.from('school_classes').select('id').eq('school_id', scope.orgId);
  if (scope.classIds !== null) classesQuery = classesQuery.in('id', scope.classIds);
  const classIds = (await readScopeRows<{ id: string }>(classesQuery.order('id'))).map(row => row.id);
  return classIds;
}

async function resolveSchoolAssignmentScope(db: SupabaseClient, scope: Awaited<ReturnType<typeof resolveEducatorLearners>>, classIds: string[]) {
  const adminRoles: readonly string[] = ROLE_CATEGORIES.admin;
  const owners = scope.user.roles.some(role => adminRoles.includes(role))
    ? await readScopeRows<{ id: string }>(db.from('school_educators').select('id').eq('school_id', scope.orgId).order('id'))
    : [{ id: scope.row.id }];
  const assignments = await readScopeRows<SchoolAssignment>(db.from('assignments')
    .select('assignment_id,educator_id,school_class_id,total_points').in('educator_id', owners.map(row => row.id)).eq('is_deleted', false).order('assignment_id'));
  return { classIds, ownerIds: owners.map(row => row.id), assignments: assignments.filter(row => row.school_class_id === null || classIds.includes(row.school_class_id)) };
}

export const educatorAssignmentActions = new Set(['get-educator-assigned-class-ids', 'create-assignment',
  'create-assignments-for-classes', 'get-assignments-by-educator', 'get-assignment-by-id',
  'update-assignment', 'delete-assignment', 'add-assignment-attachment', 'remove-assignment-attachment',
  'assign-to-learners', 'get-assignment-learners', 'grade-assignment', 'get-assignment-statistics',
  'get-assignment-attachments', 'get-attachment-by-id', 'get-assignment-with-attachments']);
const assignmentFields = new Set(('title description instructions course_name course_code educator_name total_points '
  + 'assignment_type skill_outcomes assign_classes school_class_id document_pdf due_date available_from allow_late_submission educator_id').split(' '));

export async function authorizeEducatorAssignment(db: SupabaseClient, context: AuthenticatedPagesContext, params: Record<string, unknown>, action: string) {
  const scope = await resolveEducatorLearners(db, context);
  const school = await resolveSchoolAssignmentScope(db, scope, await resolveSchoolClasses(db, scope));
  const deny = () => { throw new EducatorAccessError('Assignment data is outside the educator scope'); };
  const invalid = (message: string): never => { throw new EducatorAccessError(message, 400); };
  const classReference = (value: unknown) => {
    if (value === undefined || value === null) return;
    if (typeof value !== 'string' || !value.trim()) return invalid('Invalid class reference');
    if (!school.classIds.includes(value)) deny();
  };
  if (params.educatorId !== undefined && !school.ownerIds.includes(String(params.educatorId))) deny();
  params.authorizedSchoolClassIds = school.classIds;
  params.authorizedAssignmentIds = school.assignments.map(row => row.assignment_id);
  params.authorizedLearnerUserIds = scope.learners.map(row => row.user_id).filter((id): id is string => typeof id === 'string');
  const validateFields = (value: unknown, owner: string) => {
    if (!isRecord(value) || Object.keys(value).some(key => !assignmentFields.has(key))) return invalid('Invalid assignment fields');
    if (value.educator_id !== undefined && value.educator_id !== owner) deny();
    classReference(value.school_class_id);
    classReference(value.assign_classes);
    if (value.school_class_id !== undefined && value.assign_classes !== undefined && value.school_class_id !== value.assign_classes) return invalid('Assignment class references must agree');
    if (value.total_points !== undefined && (typeof value.total_points !== 'number' || !Number.isFinite(value.total_points) || value.total_points <= 0)) return invalid('Invalid assignment points');
    return { ...value, educator_id: owner };
  };
  if (['create-assignment', 'create-assignments-for-classes'].includes(action)) {
    const key = action === 'create-assignment' ? 'assignmentData' : 'baseData';
    params[key] = validateFields(params[key], scope.row.id);
    if (action === 'create-assignments-for-classes') identifiers(params.classIds).forEach(classReference);
    return;
  }
  if (['get-educator-assigned-class-ids', 'get-assignments-by-educator'].includes(action)) {
    if (typeof params.educatorId !== 'string' || !params.educatorId) return invalid('Missing educator identifier');
    if (action === 'get-educator-assigned-class-ids') return;
  }
  const needsFiles = ['get-assignments-by-educator', 'get-assignment-by-id', 'get-assignment-with-attachments', 'get-assignment-learners',
    'get-assignment-attachments', 'get-attachment-by-id', 'remove-assignment-attachment'].includes(action);
  // Submission IDs authorize grading and learner-prefixed files, not unrelated writes.
  const submissions = needsFiles || ['grade-assignment', 'add-assignment-attachment'].includes(action) ? await readScopeRows<{ learner_assignment_id: string; assignment_id: string; learner_id: string }>(db.from('learner_assignments')
    .select('learner_assignment_id,assignment_id,learner_id').in('assignment_id', school.assignments.map(row => row.assignment_id))
    .in('learner_id', params.authorizedLearnerUserIds as string[]).eq('is_deleted', false).order('learner_assignment_id')) : [];
  if (action === 'grade-assignment') {
    const submission = submissions.find(row => row.learner_assignment_id === params.learnerAssignmentId);
    if (!submission) return deny();
    params.assignmentId = submission.assignment_id;
  }
  const attachments = needsFiles ? await readScopeRows<{ attachment_id: string; assignment_id: string; file_name: string }>(db.from('assignment_attachments')
    .select('attachment_id,assignment_id,file_name').in('assignment_id', school.assignments.map(row => row.assignment_id)).order('attachment_id')) : [];
  const allowedAttachments = attachments.filter(row => !row.file_name.startsWith('LEARNER:') || submissions.some(submission => submission.learner_assignment_id === row.file_name.split(':')[1] && submission.assignment_id === row.assignment_id));
  params.authorizedAttachmentIds = allowedAttachments.map(row => row.attachment_id);
  if (['remove-assignment-attachment', 'get-attachment-by-id'].includes(action)) {
    const attachment = allowedAttachments.find(row => row.attachment_id === params.attachmentId);
    if (!attachment) return deny();
    params.assignmentId = attachment.assignment_id;
  }
  if (!['get-educator-assigned-class-ids', 'get-assignments-by-educator'].includes(action)) {
    const assignment = school.assignments.find(row => row.assignment_id === params.assignmentId);
    if (!assignment) return deny();
    params.authorizedAssignmentOwnerId = assignment.educator_id;
    if (action === 'update-assignment') params.updates = validateFields(params.updates, assignment.educator_id);
    if (action === 'assign-to-learners') {
      const recipients = identifiers(params.learnerIds).map(id => {
        const learner = scope.learners.find(row => row.id === id);
        if (!learner || (assignment.school_class_id !== null && learner.school_class_id !== assignment.school_class_id)) return deny();
        if (!learner.user_id) return invalid('Learner must have a linked user account');
        return learner.user_id;
      });
      params.authorizedRecipientUserIds = [...new Set(recipients)];
    }
    if (action === 'grade-assignment') {
      const grading = params.gradingData;
      if (!isRecord(grading) || Object.keys(grading).some(key => !['grade_received', 'instructor_feedback', 'graded_by'].includes(key))) return invalid('Invalid grading fields');
      if (grading.graded_by !== undefined && grading.graded_by !== scope.user.sub) return deny();
      if (typeof grading.grade_received !== 'number' || !Number.isFinite(grading.grade_received) || grading.grade_received < 0 || grading.grade_received > assignment.total_points) return invalid('Grade is outside assignment points');
      params.gradingData = { ...grading, graded_by: scope.user.sub };
    }
    if (action === 'add-assignment-attachment') {
      const attachment = params.attachmentData;
      if (!isRecord(attachment) || typeof attachment.file_name !== 'string' || !attachment.file_name) return invalid('Invalid attachment');
      const fileName = attachment.file_name;
      if (fileName.startsWith('LEARNER:') && !submissions.some(row => row.learner_assignment_id === fileName.split(':')[1] && row.assignment_id === assignment.assignment_id)) return deny();
    }
  }
  if (params.fileNamePattern !== undefined && typeof params.fileNamePattern !== 'string') return invalid('Invalid attachment pattern');
}

export const learnerAssignmentActions = new Set(['getAssignmentsByLearnerId', 'getAssignmentsByStatus',
  'getAssignmentsByDateRange', 'getAssignmentStats', 'updateAssignmentStatus', 'getAssignmentWithAttachments',
  'getLearnerAssignment', 'deleteLearnerAssignment', 'submitAssignment', 'updateLearnerAssignment',
  'getLearnerSubmissionFiles', 'getAssignmentWithFiles', 'deleteLearnerSubmissionFile', 'submitAssignmentWithStagedFiles']);

/** The parallel API also serves learners; self-service never grants educator ownership. */
export async function authorizeLearnerAssignment(db: SupabaseClient, context: AuthenticatedPagesContext, params: Record<string, unknown>, action: string) {
  const subject = context.data.user?.sub;
  if (!subject) throw new EducatorAccessError('Learner identity is required');
  const profile = await db.from('learners').select('id,user_id').eq('user_id', subject).eq('is_deleted', false).maybeSingle();
  if (profile.error) throw profile.error;
  if (!profile.data) throw new EducatorAccessError('Learner membership is required');
  if (params.learnerId !== undefined && params.learnerId !== profile.data.id && params.learnerId !== subject) throw new EducatorAccessError('Learner ownership mismatch');
  params.learnerId = ['getAssignmentsByLearnerId', 'getAssignmentStats'].includes(action) ? profile.data.id : subject;
  params.authorizedLearnerUserId = subject;
  if (params.learnerAssignmentId !== undefined || params.assignmentId !== undefined) {
    let query = db.from('learner_assignments').select('learner_assignment_id,assignment_id').eq('learner_id', subject).eq('is_deleted', false);
    if (params.learnerAssignmentId !== undefined) query = query.eq('learner_assignment_id', params.learnerAssignmentId);
    else query = query.eq('assignment_id', params.assignmentId);
    const allocation = await query.maybeSingle();
    if (allocation.error) throw allocation.error;
    if (!allocation.data || (params.assignmentId !== undefined && params.assignmentId !== allocation.data.assignment_id)) throw new EducatorAccessError('Assignment ownership mismatch');
    params.assignmentId = allocation.data.assignment_id;
    params.learnerAssignmentId = allocation.data.learner_assignment_id;
  } else if (!['getAssignmentsByLearnerId', 'getAssignmentsByStatus', 'getAssignmentsByDateRange', 'getAssignmentStats'].includes(action)) {
    throw new EducatorAccessError('Missing assignment reference', 400);
  }
  const editable = new Set(['status', 'priority', 'submission_type', 'submission_content', 'submission_url', 'started_date', 'completed_date']);
  for (const key of ['submissionData', 'updateData']) {
    const value = params[key];
    if (value === undefined) continue;
    if (!isRecord(value) || Object.keys(value).some(field => !editable.has(field))) throw new EducatorAccessError('Invalid learner update fields', 400);
    if (value.status !== undefined && !['todo', 'in-progress', 'submitted'].includes(String(value.status))) throw new EducatorAccessError('Invalid learner status', 400);
  }
  if (action === 'updateAssignmentStatus' && !['todo', 'in-progress', 'submitted'].includes(String(params.newStatus))) throw new EducatorAccessError('Invalid learner status', 400);
  if (params.assignmentId !== undefined) {
    const files = await readScopeRows<{ attachment_id: string; file_name: string }>(db.from('assignment_attachments').select('attachment_id,file_name').eq('assignment_id', params.assignmentId).order('attachment_id'));
    const ownPrefix = `LEARNER:${params.learnerAssignmentId}:`;
    params.authorizedAttachmentIds = files.filter(file => !file.file_name.startsWith('LEARNER:') || file.file_name.startsWith(ownPrefix)).map(file => file.attachment_id);
    if (action === 'deleteLearnerSubmissionFile' && !files.some(file => file.attachment_id === params.attachmentId && file.file_name.startsWith(ownPrefix))) throw new EducatorAccessError('Submission file ownership mismatch');
  }
}

const editableProfileFields = new Set(('first_name last_name phone_number phone address city state country pincode '
  + 'department designation specialization qualification experience_years experienceYears date_of_birth dob gender '
  + 'subject_expertise metadata photo_url resume_url resumeUrl experience_letters_url id_proof_url degree_certificate_url onboarding_status updated_at updatedAt').split(' '));
const mediaFields = new Set(['photo_url', 'resume_url', 'resumeUrl', 'experience_letters_url', 'id_proof_url', 'degree_certificate_url']);

/** Resolve all legacy self-profile references before any privileged write. */
export async function authorizeEducatorProfileWrite(db: SupabaseClient, context: AuthenticatedPagesContext, params: Record<string, unknown>, action: string) {
  const profile = await resolveEducatorProfile(db, context);
  const { user, table, row, college } = profile;
  if (!row) throw new EducatorAccessError('Educator profile not found', 404);
  if (params.table !== undefined && params.table !== table) throw new EducatorAccessError('Profile table does not match the authenticated educator');
  if (params.isCollege !== undefined && params.isCollege !== college) throw new EducatorAccessError('Profile type does not match the authenticated educator');
  if (params.userId !== undefined && params.userId !== user.sub) throw new EducatorAccessError('Profile ownership mismatch');
  if (params.email !== undefined && params.email !== row.email) throw new EducatorAccessError('Profile ownership mismatch');
  if (params.id !== undefined) {
    const field = params.idField ?? 'id';
    if (!['id', 'user_id', 'email'].includes(String(field)) || params.id !== row[String(field)]) throw new EducatorAccessError('Profile ownership mismatch');
  }
  for (const input of [params.values, params.updates]) {
    if (input === undefined) continue;
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !editableProfileFields.has(key))) {
      throw new EducatorAccessError('Invalid profile update fields', 400);
    }
  }
  if (action.includes('media') && !mediaFields.has(String(params.field))) throw new EducatorAccessError('Invalid profile media field', 400);
  if (action === 'update-educator-metadata' && !['photo_url', 'resume_url', 'preferences', 'bio'].includes(String(params.key))) throw new EducatorAccessError('Invalid profile metadata field', 400);
  return profile;
}

export const selfProfileWrites = new Set(['save-educator-profile', 'update-educator-media',
  'remove-educator-media', 'update-educator-metadata', 'remove-experience-letter', 'update-educator-table', 'update-school-educator-by-email']);

/** Staff management is an administrator operation within the active school. */
export async function authorizeEducatorManagement(db: SupabaseClient, context: AuthenticatedPagesContext, params: Record<string, unknown>, action: string) {
  const user = requireEducatorIdentity(context);
  const adminRoles: readonly string[] = ROLE_CATEGORIES.admin;
  if (!user.org_id || !user.roles.some(role => adminRoles.includes(role))) throw new EducatorAccessError('Academic administrator access is required');
  const organization = await db.from('organizations').select('organization_type').eq('id', user.org_id).maybeSingle();
  if (organization.error) throw organization.error;
  if (organization.data?.organization_type !== 'school') throw new EducatorAccessError('An active school organization is required');
  const membership = await db.from('organization_members').select('role').eq('user_id', user.sub).eq('organization_id', user.org_id).eq('status', 'active').maybeSingle();
  if (membership.error) throw membership.error;
  if (!membership.data || !['admin', 'owner'].includes(membership.data.role)) throw new EducatorAccessError('Active administrator membership is required');
  if (action !== 'create-school-educator') {
    const target = await db.from('school_educators').select('school_id').eq('id', params.id).maybeSingle();
    if (target.error) throw target.error;
    if (!target.data || target.data.school_id !== user.org_id) throw new EducatorAccessError('Educator is outside the authenticated school');
  }
  if (action !== 'delete-school-educator') {
    const values = params.values;
    if (!isRecord(values)) throw new EducatorAccessError('Invalid educator values', 400);
    if (Object.keys(values).some(key => ['id', 'created_at'].includes(key))) throw new EducatorAccessError('System profile fields cannot be changed', 400);
    if (values.school_id !== undefined && values.school_id !== user.org_id) throw new EducatorAccessError('School ownership mismatch');
    if (values.user_id !== undefined) {
      const targetMember = await db.from('organization_members').select('user_id').eq('user_id', values.user_id).eq('organization_id', user.org_id).eq('status', 'active').maybeSingle();
      if (targetMember.error) throw targetMember.error;
      if (!targetMember.data) throw new EducatorAccessError('Target user is outside the authenticated school');
    }
    params.values = { ...values, school_id: user.org_id };
  }
}
