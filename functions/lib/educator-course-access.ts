import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthenticatedPagesContext } from './types';
import { getServiceClient } from './supabase';
import { ROLE_CATEGORIES } from './roleCategories';
import { apiDbError, apiError } from './response';

type Target = 'list' | 'school' | 'educator' | 'create' | 'course' | 'courses' | 'module' | 'lesson' | 'resource' | 'delete-course';
interface CourseGrant { course_id: string; educator_id: string; school_id: string | null }
interface CourseAccess { db: SupabaseClient; courseIds: string[]; schoolId: string | null }
type Params = Record<string, unknown>;
type Handler = (params: Params, context: AuthenticatedPagesContext, startTime: number, access: CourseAccess) => Promise<Response>;
const identifier = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

/** Mirror the existing courses RLS owner/co-educator rule for the service client.
 * A caller's body never establishes identity, school membership or ownership.
 */
export function withEducatorCourseAccess(target: Target, handler: Handler) {
  return async (params: Params, context: AuthenticatedPagesContext, startTime: number): Promise<Response> => {
    const user = context.data.user;
    const reject = (message: string) => apiError(403, 'FORBIDDEN', message, context.request, { startTime });
    const invalid = () => apiError(400, 'VALIDATION_ERROR', 'Missing or invalid course identifiers', context.request, { startTime });
    if (!user?.sub || !ROLE_CATEGORIES.educator.some(role => user.roles?.includes(role))) {
      return reject('Educator access is required');
    }
    const db = getServiceClient(context.env);
    const membership = await db.from('school_educators').select('school_id').eq('user_id', user.sub).maybeSingle();
    if (membership.error) return apiDbError(membership.error, context.request, { startTime });
    const schoolId: string | null = membership.data?.school_id ?? null;
    if (user.roles.includes('school_educator') && !schoolId) return reject('School membership is required');
    if (schoolId && user.org_id && schoolId !== user.org_id) return reject('School membership does not match the authenticated organization');
    if (target === 'create' && params.educatorId !== user.sub) return reject('Educator identity does not match the authenticated user');
    if (params.schoolId !== undefined && (!schoolId || params.schoolId !== schoolId)) return reject('School access denied');
    if (target === 'school' && !identifier(params.schoolId)) return invalid();
    if (target === 'educator' && !identifier(params.educatorId)) return invalid();
    if (target === 'create') {
      if (!identifier(params.educatorId) || !params.courseData || typeof params.courseData !== 'object' || Array.isArray(params.courseData)) return invalid();
      return handler(params, context, startTime, { db, courseIds: [], schoolId });
    }

    // Resolve each nested identifier through its actual database parent. Never
    // authorize a caller-supplied courseId alongside an unrelated resourceId.
    let ids: string[];
    if (target === 'courses') {
      if (!Array.isArray(params.courseIds) || !params.courseIds.length || !params.courseIds.every(identifier)) return invalid();
      ids = [...new Set(params.courseIds)];
    } else if (['course', 'delete-course'].includes(target)) {
      if (!identifier(params.courseId)) return invalid();
      ids = [params.courseId];
    } else if (['module', 'lesson', 'resource'].includes(target)) {
      const field = target === 'module' ? 'moduleId' : target === 'lesson' ? 'lessonId' : 'resourceId';
      if (!identifier(params[field])) return invalid();
      let parentId = params[field];
      if (target === 'resource') {
        const result = await db.from('lesson_resources').select('lesson_id').eq('resource_id', parentId).maybeSingle();
        if (result.error) return apiDbError(result.error, context.request, { startTime });
        if (!result.data) return reject('Course access denied');
        parentId = result.data.lesson_id;
      }
      if (target !== 'module') {
        const result = await db.from('lessons').select('module_id').eq('lesson_id', parentId).maybeSingle();
        if (result.error) return apiDbError(result.error, context.request, { startTime });
        if (!result.data) return reject('Course access denied');
        parentId = result.data.module_id;
      }
      const result = await db.from('course_modules').select('course_id').eq('module_id', parentId).maybeSingle();
      if (result.error) return apiDbError(result.error, context.request, { startTime });
      if (!result.data) return reject('Course access denied');
      ids = [result.data.course_id];
    } else {
      const owned = await db.from('courses').select('course_id').eq('educator_id', user.sub).is('deleted_at', null);
      if (owned.error) return apiDbError(owned.error, context.request, { startTime });
      const shared = await db.from('course_co_educators').select('course_id').eq('educator_id', user.sub);
      if (shared.error) return apiDbError(shared.error, context.request, { startTime });
      ids = [...new Set<string>([...(owned.data ?? []), ...(shared.data ?? [])].map(row => row.course_id))];
    }
    if (!ids.length) return handler(params, context, startTime, { db, courseIds: [], schoolId });
    const courses = await db.from('courses').select('course_id,educator_id,school_id').in('course_id', ids).is('deleted_at', null);
    if (courses.error) return apiDbError(courses.error, context.request, { startTime });
    const grants = await db.from('course_co_educators').select('course_id').eq('educator_id', user.sub).in('course_id', ids);
    if (grants.error) return apiDbError(grants.error, context.request, { startTime });
    const sharedIds = new Set((grants.data ?? []).map(row => row.course_id));
    const allowed = (courses.data as CourseGrant[] ?? []).filter(course =>
      (!course.school_id || course.school_id === schoolId) &&
      (course.educator_id === user.sub || (target !== 'delete-course' && sharedIds.has(course.course_id))));
    const courseIds = allowed.map(course => course.course_id);
    if (!['list', 'school', 'educator'].includes(target) && ids.some(id => !courseIds.includes(id))) return reject('Course access denied');
    return handler(params, context, startTime, { db, courseIds, schoolId });
  };
}
