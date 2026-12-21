import { readAllRows } from '../../../lib/read-all-rows';
﻿import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../../lib/types';
import { getServiceClient } from '../../../lib/supabase';
import { apiSuccess, apiDbError, apiError } from '../../../lib/response';

const getSub = (context: AuthenticatedContext) => getServiceClient(context.env as any);

export async function handleGetEducatorAssignedClassIds(params: any, context: AuthenticatedContext, startTime: number) {
const supabase = getSub(context);
  const { educatorId } = params;
  if (!educatorId) return apiError(400, 'VALIDATION_ERROR', 'Missing educatorId', context.request, { startTime });
  const data = await readAllRows(supabase.from('school_educator_class_assignments').select('class_id').eq('educator_id', educatorId).in('class_id', params.authorizedSchoolClassIds).order('class_id'));
  return apiSuccess((data || []).map((a: any) => a.class_id), context.request, { startTime });
}

export async function handleCreateAssignment(params: any, context: AuthenticatedContext, startTime: number) {
const supabase = getSub(context);
  const { assignmentData } = params;
  if (!assignmentData) return apiError(400, 'VALIDATION_ERROR', 'Missing assignmentData', context.request, { startTime });
  const { data, error } = await supabase.from('assignments').insert([{
    title: assignmentData.title, description: assignmentData.description,
    instructions: assignmentData.instructions, course_name: assignmentData.course_name,
    course_code: assignmentData.course_code, educator_id: assignmentData.educator_id,
    educator_name: assignmentData.educator_name, total_points: assignmentData.total_points || 100,
    assignment_type: assignmentData.assignment_type, skill_outcomes: assignmentData.skill_outcomes,
    assign_classes: assignmentData.assign_classes, school_class_id: assignmentData.school_class_id || null,
    document_pdf: assignmentData.document_pdf, due_date: assignmentData.due_date,
    available_from: assignmentData.available_from,
    allow_late_submission: assignmentData.allow_late_submission ?? true,
  }]).select().single();
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess(data, context.request, { startTime });
}

export async function handleCreateAssignmentsForClasses(params: any, context: AuthenticatedContext, startTime: number) {
 const supabase = getSub(context);
  const { baseData, classIds } = params;
  if (!baseData || !classIds?.length) return apiError(400, 'VALIDATION_ERROR', 'Missing baseData or classIds', context.request, { startTime });
  const toInsert = classIds.map((classId: string) => ({
    title: baseData.title, description: baseData.description, instructions: baseData.instructions,
    course_name: baseData.course_name, course_code: baseData.course_code,
    educator_id: baseData.educator_id, educator_name: baseData.educator_name,
    total_points: baseData.total_points || 100, assignment_type: baseData.assignment_type,
    skill_outcomes: baseData.skill_outcomes, assign_classes: classId, school_class_id: classId,
    document_pdf: baseData.document_pdf, due_date: baseData.due_date,
    available_from: baseData.available_from, allow_late_submission: baseData.allow_late_submission ?? true,
  }));
  const { data, error } = await supabase.from('assignments').insert(toInsert).select();
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess(data || [], context.request, { startTime });
}

export async function handleGetAssignmentsByEducator(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { educatorId } = params;
  if (!educatorId) return apiError(400, 'VALIDATION_ERROR', 'Missing educatorId', context.request, { startTime });
  const data = await readAllRows(supabase.from('assignments').select('*, school_classes (id, name, grade, section)')
    .eq('educator_id', educatorId).in('assignment_id', params.authorizedAssignmentIds).eq('is_deleted', false).order('created_date', { ascending: false }).order('assignment_id'));
  const files = await readAllRows(supabase.from('assignment_attachments').select('*').in('attachment_id', params.authorizedAttachmentIds).in('assignment_id', data.map(row => row.assignment_id)).order('attachment_id'));
  return apiSuccess((data ?? []).map(row => ({ ...row, assignment_attachments: files.filter(file => file.assignment_id === row.assignment_id) })), context.request, { startTime });
}

export async function handleGetAssignmentById(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { assignmentId } = params;
  if (!assignmentId) return apiError(400, 'VALIDATION_ERROR', 'Missing assignmentId', context.request, { startTime });
  const { data, error } = await supabase.from('assignments').select('*').eq('assignment_id', assignmentId)
    .in('assignment_id', params.authorizedAssignmentIds).eq('is_deleted', false).single();
  if (error) return apiDbError(error, context.request, { startTime });
  if (!data) return apiError(404, 'NOT_FOUND', 'Assignment not found', context.request, { startTime });
  const files = await readAllRows(supabase.from('assignment_attachments').select('*').eq('assignment_id', assignmentId).in('attachment_id', params.authorizedAttachmentIds).order('attachment_id'));
  return apiSuccess({ ...data, assignment_attachments: files }, context.request, { startTime });
}

export async function handleUpdateAssignment(params: any, context: AuthenticatedContext, startTime: number) {
 const supabase = getSub(context);
  const { assignmentId, updates } = params;
  if (!assignmentId || !updates) return apiError(400, 'VALIDATION_ERROR', 'Missing assignmentId or updates', context.request, { startTime });
  const { data, error } = await supabase.from('assignments').update({
    ...updates, updated_date: new Date().toISOString(),
  }).eq('assignment_id', assignmentId).eq('educator_id', params.authorizedAssignmentOwnerId).eq('is_deleted', false).select().single();
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess(data, context.request, { startTime });
}

export async function handleDeleteAssignment(params: any, context: AuthenticatedContext, startTime: number) {
 const supabase = getSub(context);
  const { assignmentId } = params;
  if (!assignmentId) return apiError(400, 'VALIDATION_ERROR', 'Missing assignmentId', context.request, { startTime });
  const { error } = await supabase.from('assignments').update({
    is_deleted: true, updated_date: new Date().toISOString(),
  }).eq('assignment_id', assignmentId).eq('educator_id', params.authorizedAssignmentOwnerId).eq('is_deleted', false);
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess({ deleted: true }, context.request, { startTime });
}

export async function handleAddAssignmentAttachment(params: any, context: AuthenticatedContext, startTime: number) {
 const supabase = getSub(context);
  const { assignmentId, attachmentData } = params;
  if (!assignmentId || !attachmentData) return apiError(400, 'VALIDATION_ERROR', 'Missing assignmentId or attachmentData', context.request, { startTime });
  const { data, error } = await supabase.from('assignment_attachments').insert([{
    assignment_id: assignmentId, file_name: attachmentData.file_name,
    file_type: attachmentData.file_type, file_size: attachmentData.file_size,
    file_url: attachmentData.file_url,
  }]).select().single();
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess(data, context.request, { startTime });
}

export async function handleRemoveAssignmentAttachment(params: any, context: AuthenticatedContext, startTime: number) {
 const supabase = getSub(context);
  const { attachmentId } = params;
  if (!attachmentId) return apiError(400, 'VALIDATION_ERROR', 'Missing attachmentId', context.request, { startTime });
  const { error } = await supabase.from('assignment_attachments').delete().eq('attachment_id', attachmentId).eq('assignment_id', params.assignmentId).in('attachment_id', params.authorizedAttachmentIds);
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess({ deleted: true }, context.request, { startTime });
}

export async function handleAssignToLearners(params: any, context: AuthenticatedContext, startTime: number) {
 const supabase = getSub(context);
  const { assignmentId, learnerIds } = params;
  if (!assignmentId || !learnerIds?.length) return apiError(400, 'VALIDATION_ERROR', 'Missing assignmentId or learnerIds', context.request, { startTime });

  const recipients: string[] = params.authorizedRecipientUserIds;
  const existing = await readAllRows(supabase.from('learner_assignments').select('learner_id').eq('assignment_id', assignmentId).in('learner_id', recipients).order('learner_assignment_id'));
  const existingIds = new Set((existing ?? []).map(row => row.learner_id));
  const newIds = recipients.filter(id => !existingIds.has(id));
  if (!newIds.length) return apiSuccess([], context.request, { startTime });
  const mapped = newIds.map(userId => ({ assignment_id: assignmentId, learner_id: userId, status: 'todo', priority: 'medium' }));
  const { data, error } = await supabase.from('learner_assignments').insert(mapped).select();
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess(data || [], context.request, { startTime });
}

export async function handleGetAssignmentLearners(params: any, context: AuthenticatedContext, startTime: number) {
 const supabase = getSub(context);
  const { assignmentId } = params;
  if (!assignmentId) return apiError(400, 'VALIDATION_ERROR', 'Missing assignmentId', context.request, { startTime });
  const data = await readAllRows(supabase
    .from('learner_assignments')
    .select('*, learners!inner(id, name, email, university, branch_field, college_school_name, registration_number)')
    .eq('assignment_id', assignmentId).in('learner_id', params.authorizedLearnerUserIds).eq('is_deleted', false)
    .order('assigned_date', { ascending: false }).order('learner_assignment_id'));
  return apiSuccess(data || [], context.request, { startTime });
}

export async function handleGradeAssignment(params: any, context: AuthenticatedContext, startTime: number) {
 const supabase = getSub(context);
  const { learnerAssignmentId, gradingData } = params;
  if (!learnerAssignmentId || !gradingData) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerAssignmentId or gradingData', context.request, { startTime });

  const gradedBy = context.data.user?.sub;
  if (!gradedBy) return apiError(401, 'UNAUTHORIZED', 'Authenticated educator identity is required', context.request, { startTime });

  // Scope lookup to the authorized assignment and learner set, and enforce gradable status
  const { data: laRow, error: laError } = await supabase.from('learner_assignments')
    .select('assignment_id, status, assignments(total_points)')
    .eq('learner_assignment_id', learnerAssignmentId)
    .eq('assignment_id', params.assignmentId)
    .in('learner_id', params.authorizedLearnerUserIds)
    .eq('is_deleted', false)
    .maybeSingle();
  if (laError) return apiDbError(laError, context.request, { startTime });
  if (!laRow) return apiError(404, 'NOT_FOUND', 'Learner assignment not found', context.request, { startTime });
  if (!['submitted', 'graded'].includes(laRow.status)) {
    return apiError(400, 'VALIDATION_ERROR', 'Only submitted or graded assignments can be graded', context.request, { startTime });
  }

  let totalPoints = (laRow.assignments as any)?.total_points;
  if (totalPoints == null) {
    const { data: assignmentRow, error: assignmentError } = await supabase.from('assignments')
      .select('total_points')
      .eq('assignment_id', params.assignmentId)
      .eq('is_deleted', false)
      .maybeSingle();
    if (assignmentError) return apiDbError(assignmentError, context.request, { startTime });
    if (!assignmentRow) return apiError(404, 'NOT_FOUND', 'Assignment not found', context.request, { startTime });
    totalPoints = assignmentRow.total_points;
  }

  if (typeof totalPoints !== 'number' || !Number.isFinite(totalPoints) || totalPoints <= 0) {
    return apiError(400, 'VALIDATION_ERROR', 'Assignment total_points must be a positive number', context.request, { startTime });
  }
  if (typeof gradingData.grade_received !== 'number' || !Number.isFinite(gradingData.grade_received) || gradingData.grade_received < 0 || gradingData.grade_received > totalPoints) {
    return apiError(400, 'VALIDATION_ERROR', 'Grade is outside assignment points', context.request, { startTime });
  }

  const gradePercentage = Math.round((gradingData.grade_received / totalPoints) * 100 * 10) / 10;

  const { data, error } = await supabase.from('learner_assignments').update({
    grade_received: gradingData.grade_received,
    grade_percentage: gradePercentage,
    instructor_feedback: gradingData.instructor_feedback,
    graded_by: gradedBy, graded_date: new Date().toISOString(),
    feedback_date: new Date().toISOString(), status: 'graded', updated_date: new Date().toISOString(),
  }).eq('learner_assignment_id', learnerAssignmentId).eq('assignment_id', params.assignmentId).in('learner_id', params.authorizedLearnerUserIds).eq('is_deleted', false).in('status', ['submitted', 'graded']).select().maybeSingle();
  if (error) return apiDbError(error, context.request, { startTime });
  if (!data) return apiError(409, 'CONFLICT', 'Learner assignment status changed and could not be graded', context.request, { startTime });
  return apiSuccess(data, context.request, { startTime });
}

export async function handleGetAssignmentStatistics(params: any, context: AuthenticatedContext, startTime: number) {
 const supabase = getSub(context);
  const { assignmentId } = params;
  if (!assignmentId) return apiError(400, 'VALIDATION_ERROR', 'Missing assignmentId', context.request, { startTime });
  const data = await readAllRows(supabase
    .from('learner_assignments')
    .select('status, grade_percentage, is_late')
    .eq('assignment_id', assignmentId).in('learner_id', params.authorizedLearnerUserIds).eq('is_deleted', false).order('learner_assignment_id'));
  const items = data || [];
  const grades = items.filter((a: any) => a.grade_percentage !== null).map((a: any) => a.grade_percentage);
  return apiSuccess({
    total: items.length,
    todo: items.filter((a: any) => a.status === 'todo').length,
    inProgress: items.filter((a: any) => a.status === 'in-progress').length,
    submitted: items.filter((a: any) => a.status === 'submitted').length,
    graded: items.filter((a: any) => a.status === 'graded').length,
    lateSubmissions: items.filter((a: any) => a.is_late).length,
    averageGrade: grades.length > 0 ? Math.round(grades.reduce((s: number, g: number) => s + g, 0) / grades.length) : 0,
  }, context.request, { startTime });
}

export async function handleGetAssignmentAttachments(params: any, context: AuthenticatedContext, startTime: number) {
 const supabase = getSub(context);
  const { assignmentId, fileNamePattern } = params;
  if (!assignmentId) return apiError(400, 'VALIDATION_ERROR', 'Missing assignmentId', context.request, { startTime });
  let query = supabase.from('assignment_attachments').select('*').eq('assignment_id', assignmentId).in('attachment_id', params.authorizedAttachmentIds);
  if (fileNamePattern) {
    if (fileNamePattern.startsWith('LEARNER:')) {
      query = query.like('file_name', fileNamePattern);
    } else {
      query = query.not('file_name', 'like', 'LEARNER:%');
    }
  }
  if (fileNamePattern?.startsWith('LEARNER:') && fileNamePattern.split(':').length > 2) {
    const learnerLaId = fileNamePattern.split(':')[1];
    query = query.like('file_name', `LEARNER:${learnerLaId}:%`);
  }
  const data = await readAllRows(query.order('uploaded_date', { ascending: false }).order('attachment_id'));
  return apiSuccess(data || [], context.request, { startTime });
}

export async function handleGetAttachmentById(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { attachmentId } = params;
  if (!attachmentId) return apiError(400, 'VALIDATION_ERROR', 'Missing attachmentId', context.request, { startTime });
  const { data, error } = await supabase.from('assignment_attachments').select('file_url, file_name').eq('attachment_id', attachmentId).eq('assignment_id', params.assignmentId).in('attachment_id', params.authorizedAttachmentIds).single();
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess(data, context.request, { startTime });
}

export const handleGetAssignmentWithAttachments = handleGetAssignmentById;
