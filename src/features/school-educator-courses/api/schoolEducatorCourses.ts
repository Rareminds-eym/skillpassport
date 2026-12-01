import { apiGet } from '@/shared/api/apiClient';
import type { LessonPlanContent } from '@/features/college-lesson-plans/model/types';

export interface AssignedSchoolLesson {
  id: string; title: string; date: string; duration: number | null;
  learning_objectives: string | null; teaching_methodology: string | null;
  required_materials: string | null; evaluation_criteria: string | null; homework: string | null;
  selected_learning_outcomes: string[];
  evaluation_items: LessonPlanContent['evaluation_items'];
  resource_files: LessonPlanContent['resource_files'];
  resource_links: LessonPlanContent['resource_links'];
}

export interface AssignedSchoolSubject {
  id: string; subject_id: string; subject: string; subject_code: string;
  class_id: string; class_name: string; grade: string; section: string;
  academic_year: string; is_primary: boolean; curriculum_id: string | null;
  chapters: { id: string; name: string; code: string; description: string | null;
    estimated_duration: number | null; duration_unit: string | null;
    outcomes: { id: string; outcome: string; bloom_level: string | null }[];
    lessons: AssignedSchoolLesson[];
  }[];
}
export async function getAssignedSchoolSubjects() {
  const result = await apiGet<{ data: { courses: AssignedSchoolSubject[] } }>('/school-courses/educator');
  return (Array.isArray(result.data?.courses) ? result.data.courses : []).map(course => ({ ...course,
    chapters: (Array.isArray(course.chapters) ? course.chapters : []).map(chapter => ({ ...chapter,
      outcomes: Array.isArray(chapter.outcomes) ? chapter.outcomes : [],
      lessons: (Array.isArray(chapter.lessons) ? chapter.lessons : []).map(lesson => ({ ...lesson,
        selected_learning_outcomes: Array.isArray(lesson.selected_learning_outcomes) ? lesson.selected_learning_outcomes : [],
        evaluation_items: Array.isArray(lesson.evaluation_items) ? lesson.evaluation_items : [],
        resource_files: Array.isArray(lesson.resource_files) ? lesson.resource_files : [],
        resource_links: Array.isArray(lesson.resource_links) ? lesson.resource_links : [],
      })),
    })),
  }));
}
