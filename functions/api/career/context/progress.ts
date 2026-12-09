// Career Progress Context Builder

import type { SupabaseClient } from '@supabase/supabase-js';
import type { CareerProgress } from '../types';

export async function buildCareerProgressContext(
  supabase: SupabaseClient, 
  learnerId: string,
  cacheState?: { valid: boolean }
): Promise<CareerProgress> {
  const defaultProgress: CareerProgress = {
    appliedJobs: [],
    savedJobs: [],
    courseEnrollments: [],
    recommendedCourses: []
  };

  try {
    const [applications, saved, enrollments, recommendations] = await Promise.all([
      supabase.from('applied_jobs').select('*, opportunities(id, title, company_name)').eq('learner_id', learnerId).limit(20),
      supabase.from('saved_jobs').select('*, opportunities(id, title, company_name)').eq('learner_id', learnerId).limit(20),
      supabase.from('course_enrollments').select('course_id, course_title, progress, status').eq('learner_id', learnerId).limit(10),
      supabase.from('learner_course_recommendations').select('course_id, relevance_score, match_reasons, courses(title)').eq('learner_id', learnerId).eq('status', 'active').limit(10)
    ]);

    if ([applications, saved, enrollments, recommendations].some(result => result.error) && cacheState) cacheState.valid = false;
    return {
      appliedJobs: (applications.data || []).map((a: any) => ({
        id: a.opportunities?.id,
        title: a.opportunities?.title || 'Unknown',
        company: a.opportunities?.company_name || 'Unknown',
        status: a.application_status,
        appliedAt: a.applied_at
      })),
      savedJobs: (saved.data || []).map((s: any) => ({
        id: s.opportunities?.id,
        title: s.opportunities?.title || 'Unknown',
        company: s.opportunities?.company_name || 'Unknown'
      })),
      courseEnrollments: (enrollments.data || []).map((e: any) => ({
        courseId: e.course_id,
        title: e.course_title,
        progress: e.progress,
        status: e.status
      })),
      recommendedCourses: (recommendations.data || []).map((r: any) => ({
        courseId: r.course_id,
        title: r.courses?.title || 'Unknown',
        relevanceScore: r.relevance_score,
        matchReasons: r.match_reasons || []
      }))
    };
  } catch (error) {
    if (cacheState) cacheState.valid = false;
    console.error('Error in buildCareerProgressContext:', error);
    return defaultProgress;
  }
}
