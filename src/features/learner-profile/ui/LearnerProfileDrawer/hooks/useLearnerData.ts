import { useState, useEffect } from 'react';
import { Learner, AssessmentResult, CurriculumData, LessonPlan, Course, AdmissionNote, Project, Certificate } from '@/features/learner-profile/model';
import { getLogger } from '@/shared/config/logging';
import { apiPost } from '@/shared/api/apiClient';

const logger = getLogger('use-learner-data');

// Additional types for new data
export interface Experience {
  id: string;
  organization?: string;
  role?: string;
  start_date?: string;
  end_date?: string;
  duration?: string;
  verified?: boolean;
  approval_status?: string;
}

export interface Training {
  id: string;
  title: string;
  organization?: string;
  start_date?: string;
  end_date?: string;
  duration?: string;
  status?: string;
  approval_status?: string;
  completed_modules?: number;
  total_modules?: number;
  hours_spent?: number;
}

export interface AppliedJob {
  id: number;
  opportunity_id?: number;
  application_status?: string;
  applied_at?: string;
  opportunity?: {
    title?: string;
    company_name?: string;
    location?: string;
    employment_type?: string;
  };
}

export interface SavedJob {
  id: number;
  opportunity_id?: number;
  saved_at?: string;
  opportunity?: {
    title?: string;
    company_name?: string;
    location?: string;
  };
}

export interface AttendanceRecord {
  id: string;
  date: string;
  status: string;
  time_in?: string;
  time_out?: string;
  remarks?: string;
}

export interface LearnerAssignment {
  id: string;
  assignment_id?: string;
  status?: string;
  grade_received?: number;
  submission_date?: string;
  is_late?: boolean;
  assignment?: {
    title?: string;
    course_name?: string;
    due_date?: string;
    total_points?: number;
  };
}

export interface SkillPassport {
  id: string;
  status?: string;
  aiVerification?: boolean;
  nsqfLevel?: number;
  skills?: any[];
  projects?: any[];
  certificates?: any[];
}

export interface LearnerStreak {
  id: string;
  current_streak?: number;
  longest_streak?: number;
  last_activity_date?: string;
  streak_completed_today?: boolean;
}

export interface CollegeEvent {
  id: string;
  event_id?: string;
  registered_at?: string;
  attended?: boolean;
  event?: {
    title?: string;
    event_type?: string;
    start_date?: string;
    end_date?: string;
    venue?: string;
  };
}

export interface Skill {
  id: string;
  name: string;
  type?: string;
  level?: number;
  verified?: boolean;
  enabled?: boolean;
  approval_status?: string;
}

export const useLearnerData = (learner: Learner | null, isOpen: boolean) => {
  const [assessmentResults, setAssessmentResults] = useState<AssessmentResult[]>([]);
  const [curriculumData, setCurriculumData] = useState<CurriculumData[]>([]);
  const [lessonPlans, setLessonPlans] = useState<LessonPlan[]>([]);
  const [courses, setCourses] = useState<Course[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [certificates, setCertificates] = useState<Certificate[]>([]);
  const [admissionNotes, setAdmissionNotes] = useState<AdmissionNote[]>([]);
  
  // New state for additional data
  const [experience, setExperience] = useState<Experience[]>([]);
  const [trainings, setTrainings] = useState<Training[]>([]);
  const [appliedJobs, setAppliedJobs] = useState<AppliedJob[]>([]);
  const [savedJobs, setSavedJobs] = useState<SavedJob[]>([]);
  const [attendance, setAttendance] = useState<AttendanceRecord[]>([]);
  const [assignments, setAssignments] = useState<LearnerAssignment[]>([]);
  const [skillPassport, setSkillPassport] = useState<SkillPassport | null>(null);
  const [streaks, setStreaks] = useState<LearnerStreak | null>(null);
  const [events, setEvents] = useState<CollegeEvent[]>([]);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [education, setEducation] = useState<any[]>([]);
  
  const [loadingAssessments, setLoadingAssessments] = useState(false);
  const [loadingCurriculum, setLoadingCurriculum] = useState(false);
  const [loadingCourses, setLoadingCourses] = useState(false);
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [loadingCertificates, setLoadingCertificates] = useState(false);
  const [loadingNotes, setLoadingNotes] = useState(false);
  const [loadingAdditional, setLoadingAdditional] = useState(false);
  
  const [learnerAcademicYear, setlearnerAcademicYear] = useState<string | null>(null);
  const [learnerClassInfo, setLearnerClassInfo] = useState<{ grade?: string; section?: string } | null>(null);


  useEffect(() => {
    if (isOpen && learner?.id) {
      fetchAdmissionNotes();
      fetchAssessmentResults();
      fetchCurriculumData();
      fetchCourses();
      fetchProjects();
      fetchCertificates();
      fetchAdditionalData();
    }
  }, [learner?.id, isOpen]);

  const fetchAdditionalData = async () => {
    if (!learner?.id) return;
    
    setLoadingAdditional(true);
    try {
      const [expRes, trainingsRes, skillsRes, eduRes] = await Promise.all([
        apiPost('/learner-profile/actions', { action: 'fetch-experience', learnerId: learner.id }),
        apiPost('/learner-profile/actions', { action: 'fetch-trainings', learnerId: learner.id }),
        apiPost('/learner-profile/actions', { action: 'fetch-learner-skills', learnerId: learner.id }),
        apiPost('/learner-profile/actions', { action: 'fetch-education', learnerId: learner.id }),
      ]);
      setExperience(expRes?.data ?? []);
      setTrainings(trainingsRes?.data ?? []);
      setSkills(skillsRes?.data ?? []);
      setEducation(eduRes?.data ?? []);

      if (learner.user_id) {
        const [appliedRes, savedRes, passportRes, streakRes, assignRes] = await Promise.all([
          apiPost('/learner-profile/actions', { action: 'fetch-applied-jobs', userId: learner.user_id }),
          apiPost('/learner-profile/actions', { action: 'fetch-saved-jobs', userId: learner.user_id }),
          apiPost('/learner-profile/actions', { action: 'fetch-skill-passports', learnerId: learner.user_id }),
          apiPost('/learner-profile/actions', { action: 'fetch-learner-streaks', learnerId: learner.id }),
          apiPost('/learner-profile/actions', { action: 'fetch-learner-assignments', userId: learner.user_id, limit: 20 }),
        ]);
        setAppliedJobs(appliedRes?.data ?? []);
        setSavedJobs(savedRes?.data ?? []);
        setSkillPassport(passportRes?.data ?? null);
        setStreaks(streakRes?.data ?? null);
        setAssignments(assignRes?.data ?? []);
      }

      if (learner.school_id) {
        const attRes = await apiPost('/learner-profile/actions', { action: 'fetch-attendance-records', learnerId: learner.id });
        setAttendance(attRes?.data ?? []);
      }

      if (learner.id) {
        const evRes = await apiPost('/learner-profile/actions', { action: 'fetch-learner-club-event-data', learnerId: learner.id });
        const rawEvents: any[] = evRes?.data?.events ?? [];
        setEvents(rawEvents.map((r: any) => ({
          ...r,
          event: r.college_events
            ? { title: r.college_events.title, event_type: r.college_events.event_type, start_date: r.college_events.start_date, end_date: r.college_events.end_date, venue: r.college_events.venue }
            : undefined,
        })));
      }
    } catch (error) {
      logger.error('Error fetching additional data', error as Error);
    } finally {
      setLoadingAdditional(false);
    }
  };

  const fetchAdmissionNotes = async () => {
    setLoadingNotes(true);
    try {
      // Mock data for now - replace with actual API call
      setAdmissionNotes([
        {
          id: '1',
          admin: 'Admin User',
          date: new Date().toLocaleDateString(),
          note: 'Strong application. Excellent entrance score. Recommended for approval.'
        }
      ]);
    } catch (error) {
      logger.error('Error fetching notes', error as Error);
      setAdmissionNotes([]);
    } finally {
      setLoadingNotes(false);
    }
  };

  const fetchAssessmentResults = async () => {
    if (!learner?.id) return;
    
    setLoadingAssessments(true);
    try {
      const res = await apiPost('/learner-profile/actions', { action: 'fetch-personal-assessment-results', learnerId: learner.id });
      setAssessmentResults(res?.data ?? []);
    } catch (error) {
      logger.error('Error fetching assessment results', error as Error);
      setAssessmentResults([]);
    } finally {
      setLoadingAssessments(false);
    }
  };

  const unwrapSettledList = (result: PromiseSettledResult<any>, action: string): any[] => {
    if (result.status === 'fulfilled') return result.value?.data ?? [];
    logger.warn(`Learner data action ${action} failed`, { error: result.reason });
    return [];
  };

  const fetchCourses = async () => {
    if (!learner?.id) return;
    
    setLoadingCourses(true);
    try {
      const [trainingsRes, enrollmentsRes, progressRes] = await Promise.allSettled([
        apiPost('/learner-profile/actions', { action: 'fetch-trainings', learnerId: learner.id, filters: { approval_status: ['approved', 'verified', 'pending'] } }),
        apiPost('/learner-profile/actions', { action: 'fetch-course-enrollments', learnerId: learner.id }),
        apiPost('/learner-profile/actions', { action: 'fetch-learner-course-progress', learnerId: learner.id }),
      ]);
      const trainings = unwrapSettledList(trainingsRes, 'fetch-trainings');
      const enrollments = unwrapSettledList(enrollmentsRes, 'fetch-course-enrollments');
      const progressRows = unwrapSettledList(progressRes, 'fetch-learner-course-progress');
      
      // Check if all 3 requests completely failed
      if (trainingsRes.status === 'rejected' && enrollmentsRes.status === 'rejected' && progressRes.status === 'rejected') {
        throw new Error('Failed to load course data');
      }

      const coursesData = (trainings || []).map((training: any) => {
        const enrollment = (enrollments || []).find((e: any) => e.training_id === training.id);
        
        let progress = 0;
        if (training.status === 'completed') {
          progress = 100;
        } else if (training.total_modules > 0) {
          progress = Math.round(((training.completed_modules || 0) / training.total_modules) * 100);
        } else if (enrollment?.progress) {
          progress = enrollment.progress;
        }

        return {
          id: training.id,
          title: training.title,
          organization: training.organization,
          description: training.description,
          status: training.status,
          approval_status: training.approval_status,
          progress: progress,
          completed_modules: training.completed_modules || 0,
          total_modules: training.total_modules || 0,
          hours_spent: training.hours_spent || 0,
          start_date: training.start_date,
          end_date: training.end_date,
          duration: training.duration,
          course_id: training.course_id,
          source: training.source,
          created_at: training.created_at,
          updated_at: training.updated_at,
          course_details: training.courses,
          enrolled_at: enrollment?.enrolled_at,
          last_accessed: enrollment?.last_accessed,
          completed_lessons: enrollment?.completed_lessons || [],
          total_lessons: enrollment?.total_lessons || 0,
          enrollment_status: enrollment?.status,
          skills_acquired: enrollment?.skills_acquired || [],
          certificate_url: enrollment?.certificate_url,
          grade: enrollment?.grade
        };
      });

      // Group platform course progress by course_id and include courses not already present from trainings
      const existingCourseIds = new Set(coursesData.map((c: any) => c.course_id).filter(Boolean));
      const progressByCourse = new Map<string, any[]>();
      progressRows.forEach((row: any) => {
        const cid = row.course_id || row.course?.course_id || row.course?.id;
        if (!cid || existingCourseIds.has(cid)) return;
        const list = progressByCourse.get(cid) || [];
        list.push(row);
        progressByCourse.set(cid, list);
      });

      const courseIds = Array.from(progressByCourse.keys());
      const lessonCountByCourse: Record<string, number> = {};
      if (courseIds.length > 0) {
        try {
          const modulesRes = await apiPost('/learner-profile/actions', {
            action: 'fetch-course-modules',
            courseIds,
          });
          const modules: any[] = modulesRes?.data ?? [];
          modules.forEach((mod: any) => {
            if (!mod?.course_id) return;
            lessonCountByCourse[mod.course_id] =
              (lessonCountByCourse[mod.course_id] || 0) + (mod.lessons?.length || 0);
          });
        } catch (modulesErr) {
          logger.warn('Failed to fetch course lesson counts', { error: modulesErr });
        }
      }

      progressByCourse.forEach((rows, cid) => {
        const courseDetails = rows.find((r) => r.course)?.course || {};
        const totalSeconds = rows.reduce((sum, r) => sum + (Number(r.time_spent_seconds) || 0), 0);
        const totalCourseLessons = lessonCountByCourse[cid] || 0;
        const completedLessonIds = Array.from(
          new Set(
            rows
              .filter((r) => r.status === 'completed' || r.video_completed)
              .map((r) => r.lesson_id)
              .filter(Boolean)
          )
        );
        const completedCount =
          completedLessonIds.length > 0
            ? completedLessonIds.length
            : rows.filter((r) => r.status === 'completed' || r.video_completed).length;

        // Calculate average progress without defensive clamping
        // This ensures data integrity: if scroll_position_percent > 100, it will be visible
        // allowing us to identify and fix the data source rather than hiding the problem
        const progressSum = rows.reduce((sum, r) => {
          const pct = r.status === 'completed' || r.video_completed ? 100 : (Number(r.scroll_position_percent) || 0);
          return sum + pct;
        }, 0);
        const avgProgress =
          totalCourseLessons > 0
            ? Math.round(progressSum / totalCourseLessons)
            : undefined;
        const allCompleted = totalCourseLessons > 0 && completedCount >= totalCourseLessons;
        const anyStarted = rows.some(
          (r) =>
            r.status === 'in_progress' ||
            r.status === 'completed' ||
            r.video_completed ||
            (Number(r.scroll_position_percent) || 0) > 0 ||
            (Number(r.time_spent_seconds) || 0) > 0
        );

        coursesData.push({
          id: `progress-${cid}`,
          title: courseDetails.title || rows[0]?.lesson?.title || 'Platform Course',
          organization: undefined,
          description: courseDetails.description,
          status: allCompleted ? 'completed' : anyStarted ? 'in_progress' : 'not_started',
          approval_status: undefined,
          progress: avgProgress,
          completed_modules: undefined,
          total_modules: undefined,
          hours_spent: Math.round((totalSeconds / 3600) * 10) / 10,
          start_date: rows[rows.length - 1]?.created_at || rows[rows.length - 1]?.last_accessed,
          end_date: allCompleted ? rows[0]?.completed_at || rows[0]?.last_accessed : undefined,
          duration: courseDetails.duration,
          course_id: cid,
          source: 'platform',
          created_at: rows[rows.length - 1]?.created_at,
          updated_at: rows[0]?.last_accessed,
          course_details: courseDetails,
          enrolled_at: rows[rows.length - 1]?.created_at,
          last_accessed: rows[0]?.last_accessed,
          completed_lessons: completedLessonIds,
          total_lessons: totalCourseLessons > 0 ? totalCourseLessons : rows.length,
          enrollment_status: allCompleted ? 'completed' : anyStarted ? 'in_progress' : 'not_started',
          skills_acquired: [],
          certificate_url: undefined,
          grade: undefined,
        });
      });

      setCourses(coursesData);
    } catch (error) {
      logger.error('Error fetching courses', error as Error);
      setCourses([]);
    } finally {
      setLoadingCourses(false);
    }
  };

  const fetchProjects = async () => {
    if (!learner?.id) return;
    
    setLoadingProjects(true);
    try {
      if (learner.projects && Array.isArray(learner.projects)) {
        setProjects(learner.projects);
        setLoadingProjects(false);
        return;
      }

      const res = await apiPost('/learner-profile/actions', { action: 'fetch-learner-projects', learnerId: learner.id });
      setProjects(res?.data ?? []);
    } catch (error) {
      logger.error('Error fetching projects', error as Error);
      setProjects([]);
    } finally {
      setLoadingProjects(false);
    }
  };

  const fetchCertificates = async () => {
    if (!learner?.id) return;
    
    setLoadingCertificates(true);
    try {
      if (learner.certificates && Array.isArray(learner.certificates)) {
        setCertificates(learner.certificates);
        setLoadingCertificates(false);
        return;
      }

      const res = await apiPost('/learner-profile/actions', { action: 'fetch-learner-certificates', learnerId: learner.id });
      setCertificates(res?.data ?? []);
    } catch (error) {
      logger.error('Error fetching certificates', error as Error);
      setCertificates([]);
    } finally {
      setLoadingCertificates(false);
    }
  };

  const fetchCurriculumData = async () => {
    if (!learner) return;
    
    setLoadingCurriculum(true);
    // Reset state at start to avoid stale data when learner changes
    setLearnerClassInfo(null);
    setCurriculumData([]);
    try {
      let schoolClassId = learner.school_class_id;
      
      if (!schoolClassId && learner.school_id && learner.grade) {
        const schoolClassRes = await apiPost('/learner-profile/actions', { action: 'fetch-school-classes',
          schoolId: learner.school_id,
          grade: learner.grade,
          section: learner.section || undefined,
        });
        const schoolClasses: any[] = schoolClassRes?.data ?? [];
        if (schoolClasses.length > 0) {
          const selectedClass = schoolClasses.sort((a: any, b: any) => b.academic_year.localeCompare(a.academic_year))[0];
          schoolClassId = selectedClass.id;
        }
      }
      
      if (!schoolClassId) {
        setLearnerClassInfo(null);
        setCurriculumData([]);
        setLessonPlans([]);
        return;
      }

      const classRes = await apiPost('/learner-profile/actions', { action: 'fetch-school-class-by-id', classId: schoolClassId });
      const schoolClass = classRes?.data;
      if (!schoolClass) {
        setLearnerClassInfo(null);
        setCurriculumData([]);
        setLessonPlans([]);
        return;
      }

      const learnerGrade: any = schoolClass.grade;
      const learnerAcademicYear: any = schoolClass.academic_year;
      const learnerSchoolId: any = schoolClass.school_id;
      
      setlearnerAcademicYear(learnerAcademicYear);
      setLearnerClassInfo({
        grade: learnerGrade ? String(learnerGrade) : undefined,
        section: schoolClass.section || undefined,
      });

      const [lessonsResult, curriculumsResult] = await Promise.allSettled([
        apiPost('/learner-profile/actions', { action: 'fetch-lesson-plans', classId: schoolClassId, schoolId: learnerSchoolId }),
        apiPost('/learner-profile/actions', { action: 'fetch-curriculums', grade: learnerGrade, schoolId: learnerSchoolId }),
      ]);
      const allLessons = unwrapSettledList(lessonsResult, 'fetch-lesson-plans');
      setLessonPlans(allLessons);
      const allCurriculums = unwrapSettledList(curriculumsResult, 'fetch-curriculums');

      if (!allCurriculums) {
        setCurriculumData([]);
        return;
      }

      // Process curriculums with lesson counts
      const curriculumsBySubject = new Map();
      const lessonsByChapter = new Map();

      (allLessons || []).forEach(lesson => {
        if (lesson.chapter_id) {
          if (!lessonsByChapter.has(lesson.chapter_id)) {
            lessonsByChapter.set(lesson.chapter_id, []);
          }
          lessonsByChapter.get(lesson.chapter_id).push(lesson);
        }
      });

      allCurriculums.forEach(curriculum => {
        const subject = curriculum.subject;
        let lessonCount = 0;
        
        if (curriculum.curriculum_chapters) {
          curriculum.curriculum_chapters.forEach((chapter: any) => {
            const chapterLessons = lessonsByChapter.get(chapter.id) || [];
            lessonCount += chapterLessons.length;
          });
        }

        const existing = curriculumsBySubject.get(subject);
        let shouldReplace = false;
        
        if (!existing) {
          shouldReplace = true;
        } else {
          if (learnerAcademicYear) {
            if (curriculum.academic_year === learnerAcademicYear && existing.academic_year !== learnerAcademicYear) {
              shouldReplace = true;
            } else if (existing.academic_year === learnerAcademicYear && curriculum.academic_year !== learnerAcademicYear) {
              shouldReplace = false;
            } else if (curriculum.academic_year === learnerAcademicYear && existing.academic_year === learnerAcademicYear) {
              shouldReplace = lessonCount > existing.lessonCount;
            } else {
              if (lessonCount > existing.lessonCount) {
                shouldReplace = true;
              } else if (lessonCount === existing.lessonCount) {
                shouldReplace = curriculum.academic_year > existing.academic_year;
              }
            }
          } else {
            if (lessonCount > existing.lessonCount) {
              shouldReplace = true;
            } else if (lessonCount === existing.lessonCount) {
              shouldReplace = curriculum.academic_year > existing.academic_year;
            }
          }
        }

        if (shouldReplace) {
          curriculumsBySubject.set(subject, {
            ...curriculum,
            lessonCount
          });
        }
      });

      const selectedCurriculums = Array.from(curriculumsBySubject.values());
      setCurriculumData(selectedCurriculums);

    } catch (error) {
      logger.error('Error fetching curriculum data', error as Error);
      setCurriculumData([]);
      setLessonPlans([]);
    } finally {
      setLoadingCurriculum(false);
    }
  };

  return {
    assessmentResults,
    curriculumData,
    lessonPlans,
    courses,
    projects,
    certificates,
    admissionNotes,
    learnerAcademicYear,
    learnerClassInfo,
    // New data
    experience,
    trainings,
    appliedJobs,
    savedJobs,
    attendance,
    assignments,
    skillPassport,
    streaks,
    events,
    skills,
    education,
    // Loading states
    loadingAssessments,
    loadingCurriculum,
    loadingCourses,
    loadingProjects,
    loadingCertificates,
    loadingNotes,
    loadingAdditional,
    // Refetch functions
    refetchAssessments: fetchAssessmentResults,
    refetchCurriculum: fetchCurriculumData,
    refetchCourses: fetchCourses,
    refetchProjects: fetchProjects,
    refetchCertificates: fetchCertificates,
    refetchNotes: fetchAdmissionNotes,
    refetchAdditional: fetchAdditionalData
  };
};