import type { SupabaseClient } from '@supabase/supabase-js';

export class SchoolCurriculumError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
function requireValue(condition: unknown, message: string, status = 400): asserts condition {
  if (!condition) throw new SchoolCurriculumError(status, message);
}
function checked<T extends { data: any; error: any }>(result: T): T['data'] {
  if (result.error) throw result.error;
  return result.data;
}

/** Resolve the school from the authenticated account, never from a request schoolId. */
export async function resolveCurriculumSchool(db: SupabaseClient, user: any) {
  const isAdmin = user.roles?.includes('school_admin');
  if (isAdmin) {
    let query = db.from('organizations').select('id').eq('organization_type', 'school')
      .or(`admin_id.eq.${user.id},email.eq.${user.email}`);
    if (user.org_id) query = query.eq('id', user.org_id);
    const school = checked(await query.maybeSingle());
    if (school) return { schoolId: school.id, isAdmin: true };
    if (user.org_id) {
      const membership = checked(await db.from('organization_members').select('organization_id')
        .eq('organization_id', user.org_id).eq('user_id', user.id).eq('status', 'active').maybeSingle());
      const org = checked(await db.from('organizations').select('id').eq('id', user.org_id)
        .eq('organization_type', 'school').maybeSingle());
      if (membership && org) return { schoolId: org.id, isAdmin: true };
    }
  }
  let query = db.from('school_educators').select('school_id').eq('user_id', user.id);
  if (user.org_id) query = query.eq('school_id', user.org_id);
  const educator = checked(await query.maybeSingle());
  requireValue(educator?.school_id, 'Your account is not linked to a school.', 403);
  return { schoolId: educator.school_id, isAdmin: false };
}

export const schoolCurriculumActions = new Set([
  'getConfiguration', 'createSubject', 'getAssessmentTypes', 'createAssessmentType',
  'getCurriculum', 'createCurriculum', 'getChapters', 'getLearningOutcomes',
  'createChapter', 'updateChapter', 'deleteChapter', 'saveLearningOutcome',
  'deleteLearningOutcome', 'validateCurriculum', 'updateCurriculumStatus',
]);

export async function schoolCurriculumAction(db: SupabaseClient, user: any, body: any) {
  const scope = await resolveCurriculumSchool(db, user);
  const { schoolId, isAdmin } = scope;
  const { action } = body;
  const types = async () => checked(await db.from('assessment_types').select('id,name,description')
    .eq('is_active', true).eq('institution_id', schoolId).eq('institution_type', 'school').order('name'));
  async function curriculum(id: string, write = false) {
    requireValue(id, 'Curriculum is required.');
    const row = checked(await db.from('curriculums').select('*').eq('id', id).eq('school_id', schoolId).maybeSingle());
    requireValue(row, 'Curriculum not found in your school.', 404);
    if (write) {
      requireValue(isAdmin || row.created_by === user.id, 'You cannot edit this curriculum.', 403);
      requireValue(row.status !== 'pending_approval', 'This curriculum is awaiting review.', 409);
      requireValue(isAdmin || row.status !== 'approved', 'Approved curricula can only be edited by a school administrator.', 403);
    }
    return row;
  }
  async function chapter(id: string, write = false) {
    const row = checked(await db.from('curriculum_chapters').select('*').eq('id', id).maybeSingle());
    requireValue(row, 'Chapter not found.', 404);
    await curriculum(row.curriculum_id, write);
    return row;
  }
  async function outcome(id: string, write = false) {
    const row = checked(await db.from('curriculum_learning_outcomes').select('*').eq('id', id).maybeSingle());
    requireValue(row, 'Learning outcome not found.', 404);
    await chapter(row.chapter_id, write);
    return row;
  }
  async function validation(id: string) {
    await curriculum(id);
    const rows = checked(await db.rpc('validate_curriculum', { p_curriculum_id: id }));
    const row = rows?.[0];
    requireValue(row, 'Could not validate curriculum.', 500);
    return { isValid: row.is_valid, errors: (row.validation_errors || []).map((e: any) => e.message) };
  }
  if (action === 'getConfiguration') {
    const [subjects, classes, years] = await Promise.all([
      db.from('curriculum_subjects').select('name,class_ids,school_id').eq('is_active', true)
        .or(`school_id.is.null,school_id.eq.${schoolId}`).order('display_order'),
      db.from('school_classes').select('id,name,grade,section,academic_year').eq('school_id', schoolId)
        .eq('account_status', 'active').order('grade'),
      db.from('curriculum_academic_years').select('year,is_current').eq('is_active', true)
        .or(`school_id.is.null,school_id.eq.${schoolId}`).order('year', { ascending: false }),
    ]);
    const classRows = checked(classes) || [];
    const yearRows = checked(years) || [];
    const academicYears = [...new Set([...classRows.map((c: any) => c.academic_year), ...yearRows.map((y: any) => y.year)])].sort().reverse();
    return { schoolId, isSchoolAdmin: isAdmin, subjectClasses: checked(subjects) || [], subjects: [...new Set((checked(subjects) || []).map((s: any) => s.name))],
      classes: classRows, academicYears, currentAcademicYear: yearRows.find((y: any) => y.is_current)?.year || academicYears[0] || '' };
  }
  if (action === 'createSubject') throw new SchoolCurriculumError(400, 'Create subjects in Settings with their code, type and class assignments.');
  if (action === 'createAssessmentType') {
    requireValue(isAdmin, 'Only school administrators can create school configuration.', 403);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    requireValue(name.length >= 2 && name.length <= 100, 'Enter a name between 2 and 100 characters.');
    const table = 'assessment_types';
    const key = 'institution_id';
    const existing = checked(await db.from(table).select('*').eq(key, schoolId).ilike('name', name).limit(1).maybeSingle());
    if (existing) {
      if (!existing.is_active) return checked(await db.from(table).update({ is_active: true }).eq('id', existing.id).select().single());
      return existing;
    }
    return checked(await db.from(table).insert({ name, institution_id: schoolId, institution_type: 'school', is_active: true }).select().single());
  }
  if (action === 'getAssessmentTypes') return types();
  if (action === 'getCurriculum' || action === 'createCurriculum') {
    requireValue(body.subject && body.className && body.academicYear, 'Select subject, class and academic year.');
    const existing = checked(await db.from('curriculums').select('*').eq('school_id', schoolId)
      .eq('subject', body.subject).eq('class', body.className).eq('academic_year', body.academicYear).maybeSingle());
    if (action === 'getCurriculum' || existing) return existing;
    const classes = checked(await db.from('school_classes').select('id').eq('school_id', schoolId)
      .eq('grade', body.className).eq('academic_year', body.academicYear).eq('account_status', 'active'));
    requireValue(classes?.length, 'Create an active class for this academic year first.');
    const subjects = checked(await db.from('curriculum_subjects').select('id,school_id,class_ids').eq('name', body.subject).eq('is_active', true)
      .or(`school_id.is.null,school_id.eq.${schoolId}`));
    const configuredSubject = subjects?.find((subject: any) => subject.school_id === schoolId) || subjects?.find((subject: any) => subject.school_id === null);
    requireValue(configuredSubject && (configuredSubject.school_id === null || classes.some((c: any) => configuredSubject.class_ids?.includes(c.id))), 'Assign this subject to a class in the selected grade and academic year in Settings first.');
    const result = await db.from('curriculums').insert({ school_id: schoolId, subject: body.subject,
      class: body.className, academic_year: body.academicYear, created_by: user.id, status: 'draft' }).select().single();
    if (result.error?.code === '23505') return checked(await db.from('curriculums').select('*').eq('school_id', schoolId)
      .eq('subject', body.subject).eq('class', body.className).eq('academic_year', body.academicYear).single());
    return checked(result);
  }
  if (action === 'getChapters' || action === 'getLearningOutcomes') {
    await curriculum(body.curriculumId);
    const chapters = checked(await db.from('curriculum_chapters').select('*').eq('curriculum_id', body.curriculumId).order('order_number')) || [];
    if (action === 'getChapters') return chapters;
    if (!chapters.length) return [];
    const rows = checked(await db.from('curriculum_learning_outcomes')
      .select('*,outcome_assessment_mappings(assessment_type_id,weightage,assessment_types(name))')
      .in('chapter_id', chapters.map((c: any) => c.id))) || [];
    return rows.map((r: any) => ({ ...r, assessmentMappings: (r.outcome_assessment_mappings || []).map((m: any) => ({
      assessment_type_id: m.assessment_type_id, assessmentType: m.assessment_types?.name || '', weightage: m.weightage ?? undefined,
    })) }));
  }
  if (action === 'createChapter' || action === 'updateChapter') {
    if (action === 'updateChapter') await chapter(body.chapterId, true);
    else await curriculum(body.curriculumId, true);
    const input = body.chapter || {};
    requireValue(typeof input.name === 'string' && input.name.trim().length >= 3, 'Chapter name must contain at least 3 characters.');
    requireValue(Number.isInteger(input.order_number) && input.order_number > 0, 'Chapter order must be a positive whole number.');
    requireValue(input.estimated_duration == null || (Number.isInteger(input.estimated_duration) && input.estimated_duration > 0), 'Duration must be a positive whole number.');
    requireValue(input.duration_unit == null || ['hours', 'weeks'].includes(input.duration_unit), 'Invalid duration unit.');
    const data = { name: input.name.trim(), code: input.code || null, description: input.description || '', order_number: input.order_number,
      estimated_duration: input.estimated_duration ?? null, duration_unit: input.duration_unit || null };
    return checked(await (action === 'createChapter'
      ? db.from('curriculum_chapters').insert({ ...data, curriculum_id: body.curriculumId })
      : db.from('curriculum_chapters').update(data).eq('id', body.chapterId)).select().single());
  }
  if (action === 'deleteChapter') {
    await chapter(body.chapterId, true);
    checked(await db.from('curriculum_chapters').delete().eq('id', body.chapterId));
    return { success: true };
  }
  if (action === 'saveLearningOutcome') {
    const old = body.outcomeId ? await outcome(body.outcomeId, true) : null;
    const target = await chapter(body.chapterId || old?.chapter_id, true);
    if (old) {
      const previous = await chapter(old.chapter_id);
      requireValue(previous.curriculum_id === target.curriculum_id, 'Learning outcomes cannot move to another curriculum.');
    }
    requireValue(typeof body.outcome === 'string' && body.outcome.trim(), 'Enter the learning outcome.');
    requireValue(!body.bloomLevel || ['Remember','Understand','Apply','Analyze','Evaluate','Create'].includes(body.bloomLevel), 'Invalid Bloom level.');
    requireValue(Array.isArray(body.mappings) && body.mappings.length > 0, 'Add at least one assessment mapping.');
    const available = await types();
    const mappings = body.mappings.map((m: any) => {
      const type = available.find((t: any) => t.id === m.assessment_type_id || (!m.assessment_type_id && t.name === m.assessmentType));
      requireValue(type, 'Select an active assessment type belonging to your school.');
      requireValue(m.weightage == null || (typeof m.weightage === 'number' && Number.isFinite(m.weightage) && m.weightage >= 0 && m.weightage <= 100), 'Weightage must be between 0 and 100.');
      return { assessment_type_id: type.id, weightage: m.weightage ?? null };
    });
    requireValue(new Set(mappings.map((m: any) => m.assessment_type_id)).size === mappings.length, 'Each assessment type can only be mapped once.');
    const fields = { chapter_id: target.id, outcome: body.outcome.trim(), bloom_level: body.bloomLevel || null };
    const row = old || checked(await db.from('curriculum_learning_outcomes').insert(fields).select().single());
    // Upsert before removing old mappings, so a failed write never clears existing mappings.
    const saved = await db.from('outcome_assessment_mappings').upsert(mappings.map((m: any) => ({ ...m, learning_outcome_id: row.id })), { onConflict: 'learning_outcome_id,assessment_type_id' });
    if (saved.error) {
      if (!old) checked(await db.from('curriculum_learning_outcomes').delete().eq('id', row.id));
      throw saved.error;
    }
    const prior = checked(await db.from('outcome_assessment_mappings').select('id,assessment_type_id').eq('learning_outcome_id', row.id)) || [];
    const stale = prior.filter((m: any) => !mappings.some((next: any) => next.assessment_type_id === m.assessment_type_id));
    if (stale.length) checked(await db.from('outcome_assessment_mappings').delete().in('id', stale.map((m: any) => m.id)));
    return old ? checked(await db.from('curriculum_learning_outcomes').update(fields).eq('id', row.id).select().single()) : row;
  }
  if (action === 'deleteLearningOutcome') {
    await outcome(body.outcomeId, true);
    checked(await db.from('curriculum_learning_outcomes').delete().eq('id', body.outcomeId));
    return { success: true };
  }
  if (action === 'validateCurriculum') return validation(body.curriculumId);
  if (action === 'updateCurriculumStatus') {
    const row = await curriculum(body.curriculumId);
    requireValue(isAdmin || row.created_by === user.id, 'You cannot submit this curriculum.', 403);
    const status = body.status;
    requireValue(['approved','pending_approval','rejected'].includes(status), 'Invalid curriculum status.');
    requireValue(isAdmin || status === 'pending_approval', 'Only school administrators can review curricula.', 403);
    if (status !== 'rejected') {
      const result = await validation(row.id);
      requireValue(result.isValid, result.errors.join(', '));
    }
    if (status === 'rejected') requireValue(typeof body.reason === 'string' && body.reason.trim(), 'Enter a rejection reason.');
    return checked(await db.from('curriculums').update({ status, approved_by: status === 'approved' ? user.id : null,
      approval_date: status === 'approved' ? new Date().toISOString() : null,
      rejection_reason: status === 'rejected' ? body.reason.trim() : null, last_modified: new Date().toISOString(),
    }).eq('id', row.id).eq('school_id', schoolId).select().single());
  }
  throw new SchoolCurriculumError(400, 'Unknown school curriculum action.');
}
