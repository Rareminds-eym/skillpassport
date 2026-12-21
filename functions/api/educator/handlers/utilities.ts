import { resolveEducatorLearners, authorizeEducatorProfileWrite, EducatorAccessError } from '../../../lib/educator-data-access';
import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../../lib/types';
import { notifyRealtime } from '../../../lib/realtime';
import { apiDbError, apiError, apiSuccess  } from '../../../lib/response';
import { getServiceClient } from '../../../lib/supabase';

const getSub = (context: AuthenticatedContext) => getServiceClient(context.env as any);

const resolveString = (primary: unknown, fallback: unknown): string => {
  if (typeof primary === 'string') return primary;
  if (typeof fallback === 'string') return fallback;
  return '';
};


export async function handleFetchCourseEnrollments(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { courseId } = params;
  if (!courseId) return apiError(400, 'VALIDATION_ERROR', 'Missing courseId', context.request, { startTime });
  const { data, error } = await supabase.from('course_enrollments').select('*').eq('course_id', courseId).order('enrolled_at', { ascending: false });
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess(data || [], context.request, { startTime });
}

export async function handleFetchLearnerCourseProgress(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { courseId } = params;
  if (!courseId) return apiError(400, 'VALIDATION_ERROR', 'Missing courseId', context.request, { startTime });
  const { data, error } = await supabase.from('learner_course_progress').select('*').eq('course_id', courseId);
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess(data || [], context.request, { startTime });
}

export async function handleListConversations(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { filters, select } = params;
  if (!filters?.educator_id) return apiError(400, 'VALIDATION_ERROR', 'Missing educator_id', context.request, { startTime });
  let query = supabase
    .from('conversations')
    .select(select || '*');
  if (filters.educator_id) query = query.eq('educator_id', filters.educator_id);
  if (filters.conversation_type) query = query.eq('conversation_type', filters.conversation_type);
  if (filters.deleted_by_educator !== undefined) query = query.eq('deleted_by_educator', filters.deleted_by_educator);
  if (filters.status) query = query.eq('status', filters.status);
  if (filters.last_message_at?.order) query = query.order('last_message_at', { ascending: filters.last_message_at.order === 'asc' });
  const { data, error } = await query;
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess(data || [], context.request, { startTime });
}

export async function handleFetchEducatorConversations(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { userId, collegeId, userType, includeArchived } = params;
  if (!userId || !collegeId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId or collegeId', context.request, { startTime });

  let query = supabase
    .from('conversations')
    .select('*, college:organizations!conversations_college_id_fkey(id, name, admin_id)')
    .eq('conversation_type', 'college_educator_admin')
    .eq('college_id', collegeId);

  if (userType === 'college_educator') {
    query = query.eq('educator_id', userId).eq('deleted_by_college_educator', false);
  } else {
    query = query.eq('deleted_by_college_admin', false);
  }

  if (includeArchived) {
    query = query.eq('status', 'archived');
  } else {
    query = query.neq('status', 'archived');
  }

  const { data, error } = await query.order('last_message_at', { ascending: false, nullsFirst: false });
  if (error && (error.message?.includes('college_educator_admin') || error.code === 'PGRST200')) {
    return apiSuccess([], context.request, { startTime });
  }
  if (error) return apiDbError(error, context.request, { startTime });

  const educatorIds = [...new Set((data || []).map((c: any) => c.educator_id).filter(Boolean))];
  let educatorMap: Record<string, any> = {};
  if (educatorIds.length > 0) {
    const { data: educators } = await supabase.from('college_lecturers').select('id, first_name, last_name, email, department, specialization, user_id, metadata').in('id', educatorIds);
    if (educators) {
      educatorMap = Object.fromEntries(educators.map((e: any) => {
        const meta = typeof e.metadata === 'object' && e.metadata !== null && !Array.isArray(e.metadata) ? e.metadata : {};
        const { first_name, last_name, department, ...rest } = e;
        return [e.id, {
          ...rest,
          first_name: resolveString(e.first_name, meta.first_name),
          last_name: resolveString(e.last_name, meta.last_name),
          department: resolveString(e.department, meta.department),
        }];
      }));
    }
  }

  return apiSuccess((data || []).map((c: any) => ({ ...c, college_educator: educatorMap[c.educator_id] || null })), context.request, { startTime });
}

export async function handleCreateCourseNotification(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { schoolId, type, courseTitle, educatorName, env } = params;
  if (!schoolId || !type || !courseTitle || !educatorName)
    return apiError(400, 'VALIDATION_ERROR', 'Missing required fields', context.request, { startTime });
  const { data: learners } = await supabase.from('learners').select('user_id').eq('school_id', schoolId);
  if (learners?.length) {
    const { data: insertedNotifications, error } = await supabase.from('notifications').insert(
      learners.map((l: any) => ({
        recipient_id: l.user_id, type,
        title: type === 'course_added' ? `New Course: ${courseTitle}` : `Course Updated: ${courseTitle}`,
        message: type === 'course_added'
          ? `${educatorName} has added a new course "${courseTitle}"`
          : `${educatorName} has updated the course "${courseTitle}"`,
        read: false,
      }))
    ).select();
    if (error) return apiDbError(error, context.request, { startTime });

    if (insertedNotifications) {
      insertedNotifications.forEach(notification => {
    context.waitUntil(notifyRealtime(env as any, 'notifications', 'INSERT', notification));
   });
    }
  }
  return apiSuccess({ sent: true }, context.request, { startTime });
}

export async function handleDbSelect(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { table, select, filters } = params;
  if (!['learners', 'projects', 'trainings', 'certificates'].includes(table)) throw new EducatorAccessError('Table not allowed', 400);
  if (select !== undefined && (typeof select !== 'string' || !/^(\*|[a-zA-Z_][a-zA-Z_0-9]*(?:\s*,\s*[a-zA-Z_][a-zA-Z_0-9]*)*)$/.test(select))) throw new EducatorAccessError('Invalid column selection', 400);
  const scope = await resolveEducatorLearners(supabase, context);
  if (filters?.school_id?.eq !== undefined && (scope.college || filters.school_id.eq !== scope.orgId)) throw new EducatorAccessError('School scope mismatch');
  if (filters?.college_id?.eq !== undefined && (!scope.college || filters.college_id.eq !== scope.orgId)) throw new EducatorAccessError('College scope mismatch');
  const ids = scope.learners.map(row => row.id);
  let query = supabase.from(table).select(select || '*').in(table === 'learners' ? 'id' : 'learner_id', ids);
  if (filters?.school_class_id?.in !== undefined) {
    if (!Array.isArray(filters.school_class_id.in)) throw new EducatorAccessError('Invalid class filter', 400);
    query = query.in('school_class_id', filters.school_class_id.in);
  }
  if (filters?.learner_id?.in !== undefined) {
    if (!Array.isArray(filters.learner_id.in) || filters.learner_id.in.some((id: unknown) => typeof id !== 'string' || !ids.includes(id))) throw new EducatorAccessError('Learner scope mismatch');
    query = query.in(table === 'learners' ? 'id' : 'learner_id', filters.learner_id.in);
  }
  if (filters?.learner_id?.eq !== undefined) {
    if (!ids.includes(filters.learner_id.eq)) throw new EducatorAccessError('Learner scope mismatch');
    query = query.eq(table === 'learners' ? 'id' : 'learner_id', filters.learner_id.eq);
  }
  const { data, error } = await query;
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess(data || [], context.request, { startTime });
}

export async function handleDbUpdate(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { table, values, filters } = params;
  if (!['projects', 'trainings', 'certificates'].includes(table)) throw new EducatorAccessError('Table not allowed', 400);
  if (!values || typeof values !== 'object' || Array.isArray(values) || !filters?.id?.eq) throw new EducatorAccessError('Invalid activity update', 400);
  if (Object.keys(values).some(key => !['approval_status', 'approval_notes', 'updated_at'].includes(key)) || !['sent_to_admin', 'rejected'].includes(values.approval_status)) throw new EducatorAccessError('Invalid educator approval fields', 400);
  const scope = await resolveEducatorLearners(supabase, context);
  const ids = scope.learners.map(row => row.id);
  const target = await supabase.from(table).select('learner_id').eq('id', filters.id.eq).in('learner_id', ids).maybeSingle();
  if (target.error) return apiDbError(target.error, context.request, { startTime });
  if (!target.data) throw new EducatorAccessError('Activity is outside the educator scope');
  const { data, error } = await supabase.from(table).update({ ...values, updated_at: new Date().toISOString() }).eq('id', filters.id.eq).in('learner_id', ids).select().maybeSingle();
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess(data, context.request, { startTime });
}

export async function handleUpdateEducatorTable(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  await authorizeEducatorProfileWrite(supabase, context, params, 'update-educator-table');
  const { table, values, id, idField } = params;
  const allowedTables2 = ['school_educators', 'college_lecturers'];
  if (!table || !allowedTables2.includes(table)) return apiError(400, 'VALIDATION_ERROR', `Table not allowed: ${table}`, context.request, { startTime });
  if (!values || !id || !idField) return apiError(400, 'VALIDATION_ERROR', 'Missing values, id, or idField', context.request, { startTime });
  const tsField = table === 'college_lecturers' ? 'updatedAt' : 'updated_at';
  const updateValues: Record<string, unknown> = { ...values, [tsField]: new Date().toISOString() };
  const { data, error } = await supabase.from(String(table)).update(updateValues).eq(String(idField), id).eq('user_id', context.data.user.sub).select().maybeSingle();
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess(data || null, context.request, { startTime });
}

export async function handleUpdateCollegeAssignment(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { assignmentId, updateData } = params;
  if (!assignmentId || !updateData) {
    return apiError(400, 'VALIDATION_ERROR', 'Missing assignmentId or updateData', context.request, { startTime });
  }
  const { error } = await supabase
    .from('college_assignments')
    .update(updateData)
    .eq('assignment_id', assignmentId);
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess({ updated: true }, context.request, { startTime });
}

export async function handleDeleteCollegeAssignment(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { assignmentId } = params;
  if (!assignmentId) {
    return apiError(400, 'VALIDATION_ERROR', 'Missing assignmentId', context.request, { startTime });
  }
  const { error } = await supabase
    .from('college_assignments')
    .delete()
    .eq('assignment_id', assignmentId);
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess({ deleted: true }, context.request, { startTime });
}

export async function handleGetAssignedLearners(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { assignmentId } = params;
  if (!assignmentId) {
    return apiError(400, 'VALIDATION_ERROR', 'Missing assignmentId', context.request, { startTime });
  }
  const { data, error } = await supabase
    .from('college_learner_assignments')
    .select('learner_id')
    .eq('assignment_id', assignmentId);
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess((data || []).map((a: any) => a.learner_id), context.request, { startTime });
}

export async function handleCheckClubMembership(params: any, context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const { clubId, learnerEmail } = params;
  if (!clubId || !learnerEmail) return apiError(400, 'VALIDATION_ERROR', 'Missing required parameters', context.request, { startTime });

  try {
    const { data, error } = await supabase
      .from('club_memberships')
      .select('*')
      .eq('club_id', clubId)
      .eq('learner_email', learnerEmail)
      .eq('status', 'active')
      .single();

    if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
    return apiSuccess(data || null, context.request, { startTime });
  } catch (error) {
    return apiDbError(error, context.request, { startTime });
  }
}

export async function handleGetClubParticipationReport(context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  try {
    const { data, error } = await supabase
      .from('club_participation_report')
      .select('*');

    if (error) return apiDbError(error, context.request, { startTime });
    return apiSuccess(data || [], context.request, { startTime });
  } catch (error) {
    return apiDbError(error, context.request, { startTime });
  }
}

export async function handleGetCompetitionPerformanceReport(context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  try {
    const { data, error } = await supabase
      .from('competition_performance_report')
      .select('*');

    if (error) return apiDbError(error, context.request, { startTime });
    return apiSuccess(data || [], context.request, { startTime });
  } catch (error) {
    return apiDbError(error, context.request, { startTime });
  }
}






