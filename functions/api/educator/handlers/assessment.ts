import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../../lib/types';
import { getContextUser } from '../../../lib/auth';
import { getServiceClient } from '../../../lib/supabase';
import { apiSuccess, apiDbError, apiError } from '../../../lib/response';

const getSub = (context: AuthenticatedContext) => getServiceClient(context.env as any);


const LEARNER_ASSESSMENT_SELECT = `
  id,
  user_id,
  name,
  email,
  enrollmentNumber,
  grade,
  program_id,
  programs (
    id,
    name
  )
`;

function extractRelationName(value: unknown): string | null {
  if (!value) return null;
  if (Array.isArray(value)) return (value[0] as { name?: string } | undefined)?.name || null;
  return (value as { name?: string }).name || null;
}

async function resolveEducatorByUserOrEmail<T>(
  supabase: any,
  table: string,
  selectColumns: string,
  userId: string,
  userEmail: string,
): Promise<T | null> {
  const { data: byUserId, error: byUserError } = await supabase
    .from(table)
    .select(selectColumns)
    .eq('user_id', userId)
    .limit(1)
    .maybeSingle();
  if (byUserError) throw byUserError;
  if (byUserId) return byUserId as T;

  const { data: byEmail, error: byEmailError } = await supabase
    .from(table)
    .select(selectColumns)
    .ilike('email', userEmail)
    .limit(1)
    .maybeSingle();
  if (byEmailError) throw byEmailError;
  return (byEmail as T) || null;
}

async function fetchOrgName(supabase: any, orgId: string): Promise<string> {
  const { data, error } = await supabase
    .from('organizations')
    .select('name')
    .eq('id', orgId)
    .maybeSingle();
  if (error) throw error;
  return data?.name || '';
}

async function fetchScopedLearners(
  supabase: any,
  userId: string,
  userEmail: string,
): Promise<{ orgId: string; orgName: string; learners: any[] }> {
  const schoolEducatorData = await resolveEducatorByUserOrEmail<{ id: string; school_id: string | null; role: string | null }>(
    supabase,
    'school_educators',
    'id, school_id, role',
    userId,
    userEmail,
  );

  if (schoolEducatorData?.school_id) {
    const schoolId = schoolEducatorData.school_id;
    const schoolName = await fetchOrgName(supabase, schoolId);

    let learnersQuery = supabase
      .from('learners')
      .select(LEARNER_ASSESSMENT_SELECT)
      .eq('school_id', schoolId)
      .not('is_deleted', 'is', true);

    if (schoolEducatorData.role !== 'admin' && schoolEducatorData.role !== 'school_admin') {
      const { data: classAssignments, error: classError } = await supabase
        .from('school_educator_class_assignments')
        .select('class_id')
        .eq('educator_id', schoolEducatorData.id);
      if (classError) throw classError;

      const assignedClassIds = (classAssignments || [])
        .map((assignment: { class_id: string | null }) => assignment.class_id)
        .filter(Boolean);
      if (assignedClassIds.length === 0) {
        return { orgId: schoolId, orgName: schoolName, learners: [] };
      }

      learnersQuery = learnersQuery.in('school_class_id', assignedClassIds);
    }

    const { data: learners, error: learnersError } = await learnersQuery;
    if (learnersError) throw learnersError;
    return { orgId: schoolId, orgName: schoolName, learners: learners || [] };
  }

  const collegeLecturerData = await resolveEducatorByUserOrEmail<{ id: string; collegeId: string | null; user_id: string | null }>(
    supabase,
    'college_lecturers',
    'id, collegeId, user_id',
    userId,
    userEmail,
  );

  if (!collegeLecturerData?.collegeId) {
    return { orgId: '', orgName: '', learners: [] };
  }

  const collegeId = collegeLecturerData.collegeId;
  const collegeName = await fetchOrgName(supabase, collegeId);
  const facultyUserId = collegeLecturerData.user_id || userId;

  const { data: programSections, error: sectionsError } = await supabase
    .from('program_sections')
    .select('program_id, semester, section')
    .eq('faculty_id', facultyUserId)
    .eq('status', 'active');
  if (sectionsError) throw sectionsError;

  const validSections = (programSections || []).filter(
    (s: { program_id: string | null; semester: number | null; section: string | null }) =>
      s.program_id && s.semester !== null && s.semester !== undefined && s.section,
  );
  if (validSections.length === 0) {
    return { orgId: collegeId, orgName: collegeName, learners: [] };
  }

  const orConditions = validSections
    .map(
      (s: { program_id: string; semester: number; section: string }) =>
        `and(program_id.eq.${s.program_id},semester.eq.${s.semester},section.eq.${s.section})`,
    )
    .join(',');

  const { data: learners, error: learnersError } = await supabase
    .from('learners')
    .select(LEARNER_ASSESSMENT_SELECT)
    .eq('college_id', collegeId)
    .not('is_deleted', 'is', true)
    .or(orConditions);
  if (learnersError) throw learnersError;

  return { orgId: collegeId, orgName: collegeName, learners: learners || [] };
}

export async function handleFetchEducatorAssessmentResults(context: AuthenticatedContext, startTime: number) {
  const supabase = getSub(context);
  const user = getContextUser(context);
  const userEmail = user.email;
  const userId = user.id;

  if (!userEmail || !userId) {
    return apiError(401, 'UNAUTHORIZED', 'User not authenticated', context.request, { startTime });
  }

  try {
    const { orgId, orgName, learners } = await fetchScopedLearners(supabase, userId, userEmail);

    if (!orgId || learners.length === 0) {
      return apiSuccess({ results: [], schoolName: orgName }, context.request, { startTime });
    }

    const learnerIds = learners.map((l: any) => l.id).filter(Boolean);
    if (learnerIds.length === 0) {
      return apiSuccess({ results: [], schoolName: orgName }, context.request, { startTime });
    }

    const learnerMap = new Map<string, any>(learners.map((l: any) => [l.id, l]));
    const { data: results, error: resultsError } = await supabase
      .from('personal_assessment_results')
      .select(`
        id,
        learner_id,
        grade_level,
        stream_id,
        riasec_code,
        aptitude_overall,
        employability_readiness,
        knowledge_score,
        status,
        created_at,
        career_fit,
        skill_gap,
        gemini_results,
        overall_summary,
        platform_courses,
        roadmap,
        riasec_scores,
        aptitude_scores,
        profile_snapshot,
        personal_assessment_streams (
          name
        )
      `)
      .in('learner_id', learnerIds)
      .order('created_at', { ascending: false });
    if (resultsError) throw resultsError;

    const enrichedResults = (results || []).map((result: any) => {
      const learner = learnerMap.get(result.learner_id);
      return {
        ...result,
        learner_name: learner?.name || null,
        learner_email: learner?.email || null,
        college_id: orgId,
        college_name: orgName,
        school_id: orgId,
        school_name: orgName,
        enrollmentNumber: learner?.enrollmentNumber || null,
        learner_grade: learner?.grade || null,
        program_id: learner?.program_id || null,
        program_name: extractRelationName(learner?.programs),
        stream_name: extractRelationName(result.personal_assessment_streams),
      };
    });

    return apiSuccess({ results: enrichedResults, schoolName: orgName }, context.request, { startTime });
  } catch (error) {
    return apiDbError(error, context.request, { startTime });
  }
}






