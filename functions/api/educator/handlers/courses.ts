import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../../lib/types';
import { withEducatorCourseAccess } from '../../../lib/educator-course-access';
import { apiSuccess, apiDbError, apiError } from '../../../lib/response';
import { COURSE_CATALOG_SELECT, presentCatalogCourse } from '../../../lib/course-catalog';
import { getServiceClient } from '../../../lib/supabase';
import { ROLE_CATEGORIES } from '../../../lib/roleCategories';

/** Resource Studio is a learning catalog, separate from course management grants. */
export async function handleBrowseCourses(params: any, context: AuthenticatedContext, startTime: number) {
  const user = context.data.user;
  if (!user?.sub || !ROLE_CATEGORIES.educator.some(role => user.roles?.includes(role))) {
    return apiError(403, 'FORBIDDEN', 'Educator access is required', context.request, { startTime });
  }
  const { page = 1, pageSize = 6, search = '', filterStatus = 'all', sortBy = 'created_at' } = params;
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000 ||
      !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 50 ||
      typeof search !== 'string' || search.length > 200 ||
      !['all', 'Active', 'Upcoming'].includes(filterStatus) ||
      !['created_at', 'title', 'enrollment_count'].includes(sortBy)) {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid catalog pagination or filters', context.request, { startTime });
  }
  const db = getServiceClient(context.env);
  let query = db
    .from('courses')
    .select(COURSE_CATALOG_SELECT, { count: 'exact' })
    .is('school_id', null)
    .is('deleted_at', null)
    .in('status', filterStatus === 'all' ? ['Active', 'Upcoming'] : [filterStatus]);
  if (search.trim()) {
    // Quote the PostgREST filter value and treat SQL wildcard characters literally.
    const pattern = search.trim()
      .replace(/[\\%_]/g, char => `\\${char}`)
      .replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    query = query.or(['title', 'code', 'description'].map(field => `${field}.ilike."%${pattern}%"`).join(','));
  }
  const offset = (page - 1) * pageSize;
  const { data, error, count } = await query
    .order(sortBy, { ascending: sortBy === 'title', nullsFirst: false })
    .order('course_id', { ascending: true })
    .range(offset, offset + pageSize - 1);
  if (error) return apiDbError(error, context.request, { startTime });
  const ownerIds = [...new Set((data || []).map(course => course.educator_id).filter(Boolean))];
  const names = new Map<string, string>();
  if (ownerIds.length) {
    const owners = await db.from('users').select('id,firstName,lastName').in('id', ownerIds);
    if (owners.error) return apiDbError(owners.error, context.request, { startTime });
    for (const owner of owners.data || []) names.set(owner.id, `${owner.firstName || ''} ${owner.lastName || ''}`.trim());
  }
  return apiSuccess({ courses: (data || []).map(course => ({
    ...presentCatalogCourse(course), educator_name: names.get(course.educator_id) || null,
  })), total: count ?? 0 }, context.request, { startTime });
}

export const handleGetAllCourses = withEducatorCourseAccess("list", async (params: any, context: AuthenticatedContext, startTime: number, access) => {
  const supabase = access.db;
  const { status } = params;
  if (!access.courseIds.length) return apiSuccess([], context.request, { startTime });
  let coursesQuery = supabase.from('courses').select(COURSE_CATALOG_SELECT).in('course_id', access.courseIds).is('deleted_at', null);
  if (status?.in) {
    coursesQuery = coursesQuery.in('status', status.in);
  }
  const { data, error } = await coursesQuery.order('created_at', { ascending: false });
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess((data || []).map(presentCatalogCourse), context.request, { startTime });
});

export const handleGetCoursesBySchool = withEducatorCourseAccess("school", async (params: any, context: AuthenticatedContext, startTime: number, access) => {
  const supabase = access.db;
  const { schoolId } = params;
  if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'Missing schoolId', context.request, { startTime });
  if (!access.courseIds.length) return apiSuccess([], context.request, { startTime });
  const { data, error } = await supabase
    .from('courses')
    .select('*')
    .in('course_id', access.courseIds)
    .eq('school_id', schoolId)
    .is('deleted_at', null)
    .order('created_at', { ascending: false });
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess(data || [], context.request, { startTime });
});

export const handleGetCoursesByEducator = withEducatorCourseAccess("educator", async (params: any, context: AuthenticatedContext, startTime: number, access) => {
  const supabase = access.db;
  const { educatorId } = params;
  if (!educatorId) return apiError(400, 'VALIDATION_ERROR', 'Missing educatorId', context.request, { startTime });
  if (!access.courseIds.length) return apiSuccess([], context.request, { startTime });
  const { data, error } = await supabase
    .from('courses')
    .select('*')
    .in('course_id', access.courseIds)
    .eq('educator_id', educatorId)
    .is('deleted_at', null)
    .order('created_at', { ascending: false });
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess(data || [], context.request, { startTime });
});

export const handleGetCourseFullData = withEducatorCourseAccess("courses", async (params: any, context: AuthenticatedContext, startTime: number, access) => {
  const supabase = access.db;
  const { courseIds } = params;
  if (!courseIds || !Array.isArray(courseIds) || courseIds.length === 0)
    return apiError(400, 'VALIDATION_ERROR', 'Missing courseIds array', context.request, { startTime });
  const [skillsResult, classesResult, modulesResult, coEducatorsResult] = await Promise.all([
    supabase.from('course_skills').select('course_id, skill_name').in('course_id', courseIds),
    supabase.from('course_classes').select('course_id, class_name').in('course_id', courseIds),
    supabase.from('course_modules').select('*, lessons(*, lesson_resources(*))').in('course_id', courseIds).order('order_index', { ascending: true }),
    supabase.from('course_co_educators').select('course_id, educator_name').in('course_id', courseIds),
  ]);
  for (const result of [skillsResult, classesResult, modulesResult, coEducatorsResult]) {
    if (result.error) return apiDbError(result.error, context.request, { startTime });
  }
  return apiSuccess({
    skills: skillsResult.data || [],
    classes: classesResult.data || [],
    modules: modulesResult.data || [],
    coEducators: coEducatorsResult.data || [],
  }, context.request, { startTime });
});

export const handleGetCourse = withEducatorCourseAccess("course", async (params: any, context: AuthenticatedContext, startTime: number, access) => {
  const supabase = access.db;
  const { courseId } = params;
  if (!courseId) return apiError(400, 'VALIDATION_ERROR', 'Missing courseId', context.request, { startTime });
  const { data, error } = await supabase.rpc('get_course_full_details', { course_uuid: courseId });
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess(data, context.request, { startTime });
});

export const handleFetchCourseSchoolId = withEducatorCourseAccess("course", async (params: any, context: AuthenticatedContext, startTime: number, access) => {
  const supabase = access.db;
  const { courseId } = params;
  if (!courseId) return apiError(400, 'VALIDATION_ERROR', 'Missing courseId', context.request, { startTime });
  const { data, error } = await supabase.from('courses').select('school_id').eq('course_id', courseId).single();
  if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
  return apiSuccess(data || null, context.request, { startTime });
});

export const handleCreateCourse = withEducatorCourseAccess("create", async (params: any, context: AuthenticatedContext, startTime: number, access) => {
  const supabase = access.db;
  const { courseData, educatorId, educatorName } = params;
  if (!courseData || !educatorId) return apiError(400, 'VALIDATION_ERROR', 'Missing courseData or educatorId', context.request, { startTime });

  const finalSchoolId = access.schoolId;

  const { data: courseRow, error: courseError } = await supabase.from('courses').insert({
    title: courseData.title, code: courseData.code, description: courseData.description,
    thumbnail: courseData.thumbnail, status: courseData.status, duration: courseData.duration,
    skills_mapped: courseData.skillsMapped, total_skills: courseData.totalSkills,
    target_outcomes: courseData.targetOutcomes, educator_id: educatorId,
    educator_name: educatorName, school_id: finalSchoolId,
  }).select().single();
  if (courseError) return apiDbError(courseError, context.request, { startTime });

  if (courseData.skillsCovered?.length > 0) {
    const { error } = await supabase.from('course_skills').insert(courseData.skillsCovered.map((s: string) => ({ course_id: courseRow.course_id, skill_name: s })));
    if (error) return apiDbError(error, context.request, { startTime });
  }
  if (courseData.linkedClasses?.length > 0) {
    const { error } = await supabase.from('course_classes').insert(courseData.linkedClasses.map((c: string) => ({ course_id: courseRow.course_id, class_name: c })));
    if (error) return apiDbError(error, context.request, { startTime });
  }
  if (courseData.modules?.length > 0) {
    for (const mod of courseData.modules) {
      const { data: modRow, error: modErr } = await supabase.from('course_modules').insert({
        course_id: courseRow.course_id, title: mod.title, description: mod.description,
        order_index: mod.order, skill_tags: mod.skillTags, activities: mod.activities,
      }).select().single();
      if (modErr) return apiDbError(modErr, context.request, { startTime });
      if (mod.lessons?.length > 0) {
        for (const les of mod.lessons) {
          const { data: lesRow, error: lessonError } = await supabase.from('lessons').insert({
            module_id: modRow.module_id, title: les.title, description: les.description,
            content: les.content, duration: les.duration, order_index: les.order,
          }).select().single();
          if (lessonError) return apiDbError(lessonError, context.request, { startTime });
          if (lesRow && les.resources?.length > 0) {
            const { error } = await supabase.from('lesson_resources').insert(les.resources.map((r: any, i: number) => ({
              lesson_id: lesRow.lesson_id, name: r.name, type: r.type, url: r.url,
              file_size: r.size, thumbnail_url: r.thumbnailUrl, embed_url: r.embedUrl, order_index: i,
            })));
            if (error) return apiDbError(error, context.request, { startTime });
          }
        }
      }
    }
  }

  return apiSuccess(courseRow, context.request, { startTime });
});

export const handleUpdateCourse = withEducatorCourseAccess("course", async (params: any, context: AuthenticatedContext, startTime: number, access) => {
  const supabase = access.db;
  const { courseId, updates } = params;
  if (!courseId || !updates) return apiError(400, 'VALIDATION_ERROR', 'Missing courseId or updates', context.request, { startTime });
  const updatePayload: Record<string, any> = {};
  if (updates.title !== undefined) updatePayload.title = updates.title;
  if (updates.code !== undefined) updatePayload.code = updates.code;
  if (updates.description !== undefined) updatePayload.description = updates.description;
  if (updates.thumbnail !== undefined) updatePayload.thumbnail = updates.thumbnail;
  if (updates.status !== undefined) updatePayload.status = updates.status;
  if (updates.duration !== undefined) updatePayload.duration = updates.duration;
  if (updates.skillsMapped !== undefined) updatePayload.skills_mapped = updates.skillsMapped;
  if (updates.totalSkills !== undefined) updatePayload.total_skills = updates.totalSkills;
  if (updates.targetOutcomes !== undefined) updatePayload.target_outcomes = updates.targetOutcomes;
  if (updates.enrollmentCount !== undefined) updatePayload.enrollment_count = updates.enrollmentCount;
  if (updates.completionRate !== undefined) updatePayload.completion_rate = updates.completionRate;
  if (updates.evidencePending !== undefined) updatePayload.evidence_pending = updates.evidencePending;

  if (Object.keys(updatePayload).length > 0) {
    const { error } = await supabase.from('courses').update(updatePayload).eq('course_id', courseId);
    if (error) return apiDbError(error, context.request, { startTime });
  }

  if (updates.skillsCovered) {
    const removed = await supabase.from('course_skills').delete().eq('course_id', courseId);
    if (removed.error) return apiDbError(removed.error, context.request, { startTime });
    if (updates.skillsCovered.length > 0) {
      const { error } = await supabase.from('course_skills').insert(updates.skillsCovered.map((s: string) => ({ course_id: courseId, skill_name: s })));
      if (error) return apiDbError(error, context.request, { startTime });
    }
  }
  if (updates.linkedClasses) {
    const removed = await supabase.from('course_classes').delete().eq('course_id', courseId);
    if (removed.error) return apiDbError(removed.error, context.request, { startTime });
    if (updates.linkedClasses.length > 0) {
      const { error } = await supabase.from('course_classes').insert(updates.linkedClasses.map((c: string) => ({ course_id: courseId, class_name: c })));
      if (error) return apiDbError(error, context.request, { startTime });
    }
  }

  return apiSuccess({ updated: true }, context.request, { startTime });
});

export const handleDeleteCourse = withEducatorCourseAccess("delete-course", async (params: any, context: AuthenticatedContext, startTime: number, access) => {
  const supabase = access.db;
  const { courseId } = params;
  if (!courseId) return apiError(400, 'VALIDATION_ERROR', 'Missing courseId', context.request, { startTime });
  const { error } = await supabase.from('courses').update({ deleted_at: new Date().toISOString() }).eq('course_id', courseId);
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess({ deleted: true }, context.request, { startTime });
});

export const handleAddModule = withEducatorCourseAccess("course", async (params: any, context: AuthenticatedContext, startTime: number, access) => {
  const supabase = access.db;
  const { courseId, moduleData } = params;
  if (!courseId || !moduleData) return apiError(400, 'VALIDATION_ERROR', 'Missing courseId or moduleData', context.request, { startTime });
  const { data, error } = await supabase.from('course_modules').insert({
    course_id: courseId, title: moduleData.title, description: moduleData.description,
    order_index: moduleData.order, skill_tags: moduleData.skillTags, activities: moduleData.activities,
  }).select().single();
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess(data, context.request, { startTime });
});

export const handleAddLesson = withEducatorCourseAccess("module", async (params: any, context: AuthenticatedContext, startTime: number, access) => {
  const supabase = access.db;
  const { moduleId, lessonData } = params;
  if (!moduleId || !lessonData) return apiError(400, 'VALIDATION_ERROR', 'Missing moduleId or lessonData', context.request, { startTime });
  const { data, error } = await supabase.from('lessons').insert({
    module_id: moduleId, title: lessonData.title, description: lessonData.description,
    content: lessonData.content, duration: lessonData.duration, order_index: lessonData.order,
  }).select().single();
  if (error) return apiDbError(error, context.request, { startTime });
  const resources = lessonData.resources?.length > 0
    ? await supabase.from('lesson_resources').insert(lessonData.resources.map((r: any, i: number) => ({
        lesson_id: data.lesson_id, name: r.name, type: r.type, url: r.url,
        file_size: r.size, thumbnail_url: r.thumbnailUrl, embed_url: r.embedUrl, order_index: i,
      }))).select()
    : { data: [] };
  if ('error' in resources && resources.error) return apiDbError(resources.error, context.request, { startTime });
  return apiSuccess({ lesson: data, resources: resources.data || [] }, context.request, { startTime });
});

export const handleUpdateLesson = withEducatorCourseAccess("lesson", async (params: any, context: AuthenticatedContext, startTime: number, access) => {
  const supabase = access.db;
  const { lessonId, updates } = params;
  if (!lessonId || !updates) return apiError(400, 'VALIDATION_ERROR', 'Missing lessonId or updates', context.request, { startTime });
  const { error } = await supabase.from('lessons').update({
    title: updates.title, description: updates.description, content: updates.content,
    duration: updates.duration, order_index: updates.order,
  }).eq('lesson_id', lessonId);
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess({ updated: true }, context.request, { startTime });
});

export const handleDeleteLesson = withEducatorCourseAccess("lesson", async (params: any, context: AuthenticatedContext, startTime: number, access) => {
  const supabase = access.db;
  const { lessonId } = params;
  if (!lessonId) return apiError(400, 'VALIDATION_ERROR', 'Missing lessonId', context.request, { startTime });
  const { error } = await supabase.from('lessons').delete().eq('lesson_id', lessonId);
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess({ deleted: true }, context.request, { startTime });
});

export const handleAddResource = withEducatorCourseAccess("lesson", async (params: any, context: AuthenticatedContext, startTime: number, access) => {
  const supabase = access.db;
  const { lessonId, resourceData } = params;
  if (!lessonId || !resourceData) return apiError(400, 'VALIDATION_ERROR', 'Missing lessonId or resourceData', context.request, { startTime });
  const { data, error } = await supabase.from('lesson_resources').insert({
    lesson_id: lessonId, name: resourceData.name, type: resourceData.type, url: resourceData.url,
    file_size: resourceData.size, thumbnail_url: resourceData.thumbnailUrl, embed_url: resourceData.embedUrl,
  }).select().single();
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess(data, context.request, { startTime });
});

export const handleDeleteResource = withEducatorCourseAccess("resource", async (params: any, context: AuthenticatedContext, startTime: number, access) => {
  const supabase = access.db;
  const { resourceId } = params;
  if (!resourceId) return apiError(400, 'VALIDATION_ERROR', 'Missing resourceId', context.request, { startTime });
  const { error } = await supabase.from('lesson_resources').delete().eq('resource_id', resourceId);
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess({ deleted: true }, context.request, { startTime });
});

export const handleUpdateCourseField = withEducatorCourseAccess("course", async (params: any, context: AuthenticatedContext, startTime: number, access) => {
  const supabase = access.db;
  const { courseId, field, value } = params;
  if (!courseId || !field) return apiError(400, 'VALIDATION_ERROR', 'Missing courseId or field', context.request, { startTime });
  // This endpoint serves the two existing course-statistics setters. It must
  // never become a general column writer for ownership or tenant identifiers.
  if (!['enrollment_count', 'completion_rate'].includes(field) || typeof value !== 'number' || !Number.isFinite(value)) {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid course statistics update', context.request, { startTime });
  }
  const { error } = await supabase.from('courses').update({ [field]: value }).eq('course_id', courseId);
  if (error) return apiDbError(error, context.request, { startTime });
  return apiSuccess({ updated: true }, context.request, { startTime });
});





