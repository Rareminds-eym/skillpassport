/**
 * Learner Profile API
 *
 * GET /api/learners/profile - Fetch learner profile with all assessment-relevant fields
 * PUT /api/learners/profile - Update learner profile (institution, education info)
 *
 * This consolidated endpoint handles both read and write operations for learner profiles,
 * including learner type, grade, school/university info, and program details.
 */

import { withAuth } from '../../lib/auth';
import { getServiceClient } from '../../lib/supabase';
import type { AuthenticatedPagesContext } from '../../lib/types';

/**
 * GET /api/learners/profile
 * Fetch complete learner profile with all assessment-relevant fields
 */
export const onRequestGet = withAuth(async (context: AuthenticatedPagesContext) => {
  const user = context.data.user;
  const env = context.env as Record<string, string>;
  const supabase = getServiceClient(env as any);

  const url = new URL(context.request.url);
  const requestedUser = url.searchParams.get('user_id');
  if (requestedUser !== null && requestedUser !== user.sub) {
    return Response.json({ error: 'You can only access your own profile' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } });
  }
  const userId = user.sub;

  try {
    const { data: learner, error: fetchError } = await supabase
      .from('learners')
      .select(`
        id,
        user_id,
        grade,
        grade_start_date,
        school_class_id,
        school_id,
        college_id,
        universityId,
        university_college_id,
        program_id,
        course_name,
        branch_field,
        specialization,
        university,
        college_school_name,
        school_name,
        learner_type,
        school_classes:school_class_id(grade, academic_year),
        program:program_id(name, code, degree_level),
        users!inner(user_roles_shadow!inner(role_name))
      `)
      .eq('user_id', userId)
      .maybeSingle();

    if (fetchError) {
      console.error('Error fetching learner profile:', fetchError);
      return Response.json(
        { error: 'Failed to fetch learner profile' },
        { status: 500 }
      );
    }

    if (!learner) {
      return Response.json(
        { error: 'Learner profile not found' },
        { status: 404 }
      );
    }

    const shadowRows = (learner.users as any)?.user_roles_shadow ?? (Array.isArray(learner.users) ? (learner.users[0] as any)?.user_roles_shadow : undefined);
    const userRole = Array.isArray(shadowRows) ? shadowRows[0]?.role_name : undefined;

    return Response.json({
      success: true,
      learner: {
        ...learner,
        role: userRole
      }
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Error fetching learner profile:', error);
    return Response.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
});

/**
 * PUT /api/learners/profile
 * Update learner profile with institution and educational information
 */
export const onRequestPut = withAuth(async (context: AuthenticatedPagesContext) => {
  const user = context.data.user;
  const env = context.env as Record<string, string>;
  const supabase = getServiceClient(env as any);

  let body: Record<string, any>;
  try {
    body = await context.request.json();
  } catch {
    return Response.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  // Define type-safe interface for learner profile updates
  interface LearnerUpdateData {
    school_id?: string | null;
    college_id?: string | null;
    school_class_id?: string | null;
    universityId?: string | null;
    university_college_id?: string | null;
    program_id?: string | null;
    program_section_id?: string | null;
    grade?: string | null;
    grade_start_date?: string | null;
    semester?: number | null;
    section?: string | null;
    university?: string | null;
    college_school_name?: string | null;
    school_name?: string | null;
    branch_field?: string | null;
    course_name?: string | null;
    specialization?: string | null;
  }

  // Type-safe helper function for consistent empty-string-to-null conversion
  const toNullIfEmpty = (value: unknown): string | null => {
    if (typeof value === 'string') {
      return value === '' ? null : value;
    }
    if (value === null || value === undefined) {
      return null;
    }
    // For non-string, non-null values, preserve them by converting to string
    // This handles cases where frontend sends numbers or booleans
    return String(value);
  };

  // Helper for numeric fields
  const toNullIfEmptyNumber = (value: unknown): number | null => {
    if (value === null || value === undefined || value === '') {
      return null;
    }
    const num = Number(value);
    return isNaN(num) ? null : num;
  };

  try {
    // Get learner by user_id
    const { data: learner, error: fetchError } = await supabase
      .from('learners')
      .select('id')
      .eq('user_id', user.sub)
      .single();

    if (fetchError || !learner) {
      return Response.json(
        { error: 'Learner profile not found' },
        { status: 404 }
      );
    }

    // Map frontend field names to database columns with validation
    const updateData: LearnerUpdateData = {};

    if (body.schoolId !== undefined) updateData.school_id = toNullIfEmpty(body.schoolId);
    if (body.collegeId !== undefined) updateData.college_id = toNullIfEmpty(body.collegeId);
    if (body.schoolClassId !== undefined) updateData.school_class_id = toNullIfEmpty(body.schoolClassId);
    if (body.universityId !== undefined) updateData.universityId = toNullIfEmpty(body.universityId);
    if (body.universityCollegeId !== undefined) updateData.university_college_id = toNullIfEmpty(body.universityCollegeId);
    if (body.programId !== undefined) updateData.program_id = toNullIfEmpty(body.programId);
    if (body.programSectionId !== undefined) updateData.program_section_id = toNullIfEmpty(body.programSectionId);
    if (body.grade !== undefined) updateData.grade = toNullIfEmpty(body.grade);
    if (body.gradeStartDate !== undefined) updateData.grade_start_date = toNullIfEmpty(body.gradeStartDate);
    if (body.semester !== undefined) updateData.semester = toNullIfEmptyNumber(body.semester);
    if (body.section !== undefined) updateData.section = toNullIfEmpty(body.section);
    if (body.university !== undefined) updateData.university = toNullIfEmpty(body.university);
    if (body.college !== undefined) updateData.college_school_name = toNullIfEmpty(body.college);
    if (body.school_name !== undefined) updateData.school_name = toNullIfEmpty(body.school_name);
    if (body.specialization !== undefined) updateData.specialization = toNullIfEmpty(body.specialization);
    
    // Handle branch field with proper validation to avoid overwriting with undefined
    if (body.branch !== undefined) {
      const branchValue = toNullIfEmpty(body.branch);
      updateData.branch_field = branchValue;
      updateData.course_name = branchValue;
    }
    if (body.branch === undefined && body.courseName !== undefined) updateData.course_name = toNullIfEmpty(body.courseName);

    if (updateData.program_id) {
      const { data: program, error: programError } = await supabase.from('programs')
        .select('name,code').eq('id', updateData.program_id).maybeSingle();
      if (programError) return Response.json({ error: 'Program lookup unavailable' }, { status: 503 });
      if (!program) return Response.json({ error: 'Selected program not found' }, { status: 400 });
      updateData.branch_field = program.name || program.code;
      updateData.course_name = program.name || program.code;
    }

    // Update learner profile
    const { data: updatedLearner, error: updateError } = await supabase
      .from('learners')
      .update(updateData)
      .eq('id', learner.id)
      .select()
      .single();

    if (updateError) {
      console.error('Error updating learner profile:', updateError);
      return Response.json(
        { error: 'Failed to update profile', details: updateError.message },
        { status: 500 }
      );
    }

    return Response.json({
      success: true,
      learner: updatedLearner
    });
  } catch (error) {
    console.error('Error in profile endpoint:', error);
    return Response.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
});
