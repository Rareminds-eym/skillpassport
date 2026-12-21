import { withAuth, getContextUser } from '../../lib/auth';
import { getServiceClient } from '../../lib/supabase';
import { apiSuccess, apiDbError } from '../../lib/response';
import { schoolLearnerClass } from '../../lib/school-learner-curriculum';

export const onRequestGet = withAuth(async context => {
  const db = getServiceClient(context.env);
  try {
    const schoolClass = await schoolLearnerClass(db, getContextUser(context).id);
    if (!schoolClass) return apiSuccess({ courses: [], message: 'Your school class needs to be assigned before courses are available.' }, context.request);
    const result = await db.from('curriculums').select(`id,subject,academic_year,
      chapters:curriculum_chapters(id,name,code,description,order_number,estimated_duration,duration_unit,
        outcomes:curriculum_learning_outcomes(id,outcome,bloom_level))`)
      .eq('school_id', schoolClass.school_id).eq('class', schoolClass.grade)
      .eq('academic_year', schoolClass.academic_year).eq('status', 'approved').order('subject');
    if (result.error) return apiDbError(result.error, context.request);
    const subjects = await db.from('curriculum_subjects').select('name,subject_code,school_id,class_ids').eq('is_active', true)
      .or(`school_id.is.null,school_id.eq.${schoolClass.school_id}`);
    if (subjects.error) return apiDbError(subjects.error, context.request);
    const permitted = (result.data || []).filter(course => {
      const subject = (subjects.data || []).find(s => s.name === course.subject && s.school_id === schoolClass.school_id)
        || (subjects.data || []).find(s => s.name === course.subject);
      return subject && (subject.school_id === null || subject.class_ids.includes(schoolClass.id));
    });
    const chapterIds = permitted.flatMap(c => c.chapters.map(ch => ch.id));
    const plans = chapterIds.length ? await db.from('lesson_plans')
      .select('id,title,chapter_id,subject,date,duration,learning_objectives,required_materials,resource_files,resource_links,homework')
      .eq('class_id', schoolClass.id).eq('status', 'approved').in('chapter_id', chapterIds).order('date') : { data: [], error: null };
    if (plans.error) return apiDbError(plans.error, context.request);
    const courses = permitted.map(course => ({ ...course,
      subject_code: ((subjects.data || []).find(s => s.name === course.subject && s.school_id === schoolClass.school_id)
        || (subjects.data || []).find(s => s.name === course.subject))?.subject_code || null,
      chapters: course.chapters.sort((a,b) => a.order_number-b.order_number).map(chapter => ({ ...chapter,
        lessons: (plans.data || []).filter(plan => plan.chapter_id === chapter.id && plan.subject === course.subject)
          .map(plan => ({ ...plan, resource_files: Array.isArray(plan.resource_files) ? plan.resource_files : [],
            resource_links: Array.isArray(plan.resource_links) ? plan.resource_links : [] })),
      })),
    }));
    return apiSuccess({ courses, message: null }, context.request);
  } catch (error) { return apiDbError(error, context.request); }
});
