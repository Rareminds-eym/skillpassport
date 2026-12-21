import { withAuth, getContextUser } from '../../lib/auth';
import { getServiceClient } from '../../lib/supabase';
import { apiSuccess, apiDbError } from '../../lib/response';

export const onRequestGet = withAuth(async context => {
  const db = getServiceClient(context.env);
  try {
    const actor = getContextUser(context);
    let teacherQuery = db.from('school_educators').select('id,school_id').eq('user_id', actor.id).eq('account_status', 'active').in('role', ['subject_teacher', 'class_teacher']);
    if (actor.org_id) teacherQuery = teacherQuery.eq('school_id', actor.org_id);
    const teachers = await teacherQuery;
    if (teachers.error) throw teachers.error;
    if (!teachers.data?.length) return apiSuccess({ courses: [] }, context.request);
    const assignments = await db.from('school_educator_class_assignments')
      .select('id,educator_id,class_id,subject,academic_year,is_primary').in('educator_id', teachers.data.map(item => item.id));
    if (assignments.error) throw assignments.error;
    if (!assignments.data?.length) return apiSuccess({ courses: [] }, context.request);
    const schoolIds = [...new Set(teachers.data.map(item => item.school_id))];
    const [classes, subjects, curricula] = await Promise.all([
      db.from('school_classes').select('id,school_id,name,grade,section,academic_year')
        .in('id', assignments.data.map(item => item.class_id)).in('school_id', schoolIds).eq('account_status', 'active'),
      db.from('curriculum_subjects').select('id,school_id,name,subject_code,class_ids')
        .in('school_id', schoolIds).eq('is_active', true).in('name', [...new Set(assignments.data.map(item => item.subject))]),
      db.from('curriculums').select(`id,school_id,subject,class,academic_year,
        chapters:curriculum_chapters(id,name,code,description,order_number,estimated_duration,duration_unit,
          outcomes:curriculum_learning_outcomes(id,outcome,bloom_level))`)
        .in('school_id', schoolIds).eq('status', 'approved')
        .in('subject', [...new Set(assignments.data.map(item => item.subject))])
        .in('academic_year', [...new Set(assignments.data.map(item => item.academic_year))]),
    ]);
    if (classes.error) throw classes.error;
    if (subjects.error) throw subjects.error;
    if (curricula.error) throw curricula.error;
    const chapterIds = curricula.data.flatMap(item => item.chapters.map(chapter => chapter.id));
    const plans = chapterIds.length ? await db.from('lesson_plans')
      .select('id,title,chapter_id,class_id,subject,date,duration,learning_objectives,teaching_methodology,required_materials,evaluation_criteria,selected_learning_outcomes,evaluation_items,homework,resource_files,resource_links')
      .in('class_id', classes.data.map(item => item.id)).in('chapter_id', chapterIds).eq('status', 'approved').order('date')
      : { data: [], error: null };
    if (plans.error) throw plans.error;
    const courses = assignments.data.flatMap(assignment => {
      const teacher = teachers.data.find(item => item.id === assignment.educator_id);
      const schoolClass = classes.data.find(item => item.id === assignment.class_id && item.school_id === teacher?.school_id
        && item.academic_year === assignment.academic_year);
      if (!schoolClass) return [];
      const subject = subjects.data.find(item => item.school_id === schoolClass.school_id && item.name === assignment.subject
        && item.class_ids.includes(schoolClass.id));
      if (!subject) return [];
      const curriculum = curricula.data.find(item => item.school_id === schoolClass.school_id && item.subject === subject.name
        && item.class === schoolClass.grade && item.academic_year === schoolClass.academic_year);
      return [{ id: assignment.id, subject_id: subject.id, subject: subject.name, subject_code: subject.subject_code,
        class_id: schoolClass.id, class_name: schoolClass.name, grade: schoolClass.grade, section: schoolClass.section,
        academic_year: schoolClass.academic_year, is_primary: assignment.is_primary,
        curriculum_id: curriculum?.id || null,
        chapters: [...(curriculum?.chapters || [])].sort((a, b) => a.order_number - b.order_number).map(chapter => ({ ...chapter,
          lessons: (plans.data || []).filter(plan => plan.chapter_id === chapter.id && plan.class_id === schoolClass.id && plan.subject === subject.name)
            .map(plan => ({ ...plan, resource_files: Array.isArray(plan.resource_files) ? plan.resource_files : [],
              resource_links: Array.isArray(plan.resource_links) ? plan.resource_links : [] })),
        })),
      }];
    });
    return apiSuccess({ courses }, context.request);
  } catch (error) { return apiDbError(error, context.request); }
});
