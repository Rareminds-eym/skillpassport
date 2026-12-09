// Course Context Builder

import type { SupabaseClient } from '@supabase/supabase-js';
import type { CourseContext, CourseEnrollment, AvailableCourse } from '../types';

export async function buildCourseContext(
  supabase: SupabaseClient,
  learnerId: string,
  cacheState?: { valid: boolean }
): Promise<CourseContext> {
  const defaultResult: CourseContext = {
    enrolledCourses: [],
    availableCourses: [],
    totalEnrolled: 0,
    inProgress: 0,
    completed: 0
  };

  try {
    // Fetch learner's enrolled courses
    const { data: enrollments, error: enrollError } = await supabase
      .from('course_enrollments')
      .select('id, course_id, course_title, progress, status, enrolled_at, last_accessed, completed_at, total_lessons, completed_lessons, skills_acquired, grade, certificate_url')
      .eq('learner_id', learnerId)
      .order('enrolled_at', { ascending: false });

    if (enrollError) {
      if (cacheState) cacheState.valid = false;
      console.error('Error fetching course enrollments:', enrollError);
    }

    const enrolledCourseIds = (enrollments || []).map(e => e.course_id);

    // Fetch available courses (not enrolled)
    let availableQuery = supabase
      .from('courses')
      .select('course_id, title, code, description, duration, category, skill_type, enrollment_count')
      .eq('status', 'Active')
      .limit(20);

    if (enrolledCourseIds.length > 0) {
      availableQuery = availableQuery.not('course_id', 'in', `(${enrolledCourseIds.join(',')})`);
    }

    const { data: availableCourses, error: availableError } = await availableQuery;

    if (availableError) {
      if (cacheState) cacheState.valid = false;
      console.error('Error fetching available courses:', availableError);
    }

    // Transform enrolled courses
    const transformedEnrollments: CourseEnrollment[] = (enrollments || []).map(e => ({
      id: e.id,
      courseId: e.course_id,
      courseTitle: e.course_title,
      progress: e.progress || 0,
      status: e.status || 'active',
      enrolledAt: e.enrolled_at,
      lastAccessed: e.last_accessed,
      completedAt: e.completed_at,
      totalLessons: e.total_lessons,
      completedLessons: Array.isArray(e.completed_lessons) ? e.completed_lessons.length : 0,
      skillsAcquired: e.skills_acquired ? Object.keys(e.skills_acquired) : [],
      grade: e.grade,
      certificateUrl: e.certificate_url
    }));

    // Transform available courses
    const transformedAvailable: AvailableCourse[] = (availableCourses || []).map(c => ({
      courseId: c.course_id,
      title: c.title,
      code: c.code,
      description: c.description || '',
      duration: c.duration,
      category: c.category || 'General',
      skillType: c.skill_type || 'technical',
      enrollmentCount: c.enrollment_count || 0,
      educatorName: undefined
    }));

    const inProgress = transformedEnrollments.filter(e => e.status === 'active' && e.progress < 100).length;
    const completed = transformedEnrollments.filter(e => e.status === 'completed' || e.progress === 100).length;

    return {
      enrolledCourses: transformedEnrollments,
      availableCourses: transformedAvailable,
      totalEnrolled: transformedEnrollments.length,
      inProgress,
      completed
    };
  } catch (error) {
    if (cacheState) cacheState.valid = false;
    console.error('Error in buildCourseContext:', error);
    return defaultResult;
  }
}
