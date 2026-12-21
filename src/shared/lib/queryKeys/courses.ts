import type { QueryKey } from './types';

export const coursesKeys = {
    // Base key for all course queries
    all: ['courses'] as const,

    // Course list
    list: {
        all: ['courses', 'list'] as const,
        byCollege: (collegeId: string): QueryKey =>
            ['courses', 'list', collegeId] as const,
        filtered: (filters: object, limit: number, offset: number) =>
            ['courses', 'list', 'filtered', filters, limit, offset] as const,
        byId: (courseId: string | null) =>
            ['courses', 'list', 'detail', courseId] as const,
        modules: (courseId: string | null) =>
            ['courses', 'list', 'modules', courseId] as const,
        filterOptions: () => ['courses', 'list', 'filter-options'] as const,
    },

    // Course enrollment
    enrollment: {
        all: ['courses', 'enrollment'] as const,
        byCourse: (courseId: string | null): QueryKey =>
            ['courses', 'enrollment', courseId] as const,
        byLearner: (learnerId: string | null): QueryKey =>
            ['courses', 'enrollment', 'learner', learnerId] as const,
        bylearnerAndCourse: (learnerEmail: string | null, courseId: string | null) =>
            ['courses', 'enrollment', 'learner-course', learnerEmail, courseId] as const,
        educatorStats: (educatorId: string | null) =>
            ['courses', 'enrollment', 'educator-stats', educatorId] as const,
    },

    // Course performance
    performance: {
        all: ['courses', 'performance'] as const,
        byCourse: (courseId: string): QueryKey =>
            ['courses', 'performance', courseId] as const,
        byLearner: (learnerId: string, courseId: string): QueryKey =>
            ['courses', 'performance', learnerId, courseId] as const,
        byPreset: (preset: string, options?: { startDate?: string; endDate?: string; limit?: number }): QueryKey =>
            ['courses', ...['performance', 'preset', preset, options].filter(Boolean)] as const,
    },

    // Course progress
    progress: {
        all: ['courses', 'progress'] as const,
        byLearner: (learnerId: string, courseId: string): QueryKey =>
            ['courses', 'progress', learnerId, courseId] as const,
        videoPosition: (learnerId: string | null, courseId: string | null, lessonId: string | null) =>
            ['courses', 'progress', 'video-position', learnerId, courseId, lessonId] as const,
        byLesson: (learnerId: string | null, courseId: string | null, lessonId: string | null) =>
            ['courses', 'progress', 'lesson', learnerId, courseId, lessonId] as const,
        restorePoint: (learnerId: string | null, courseId: string | null) =>
            ['courses', 'progress', 'restore-point', learnerId, courseId] as const,
        summary: (learnerId: string | null, courseId: string | null) =>
            ['courses', 'progress', 'summary', learnerId, courseId] as const,
        quiz: (learnerId: string | null, quizId: string | null) =>
            ['courses', 'progress', 'quiz', learnerId, quizId] as const,
        allByLearner: (learnerId: string | null) =>
            ['courses', 'progress', 'all', learnerId] as const,
    },

    // Curriculum courses (legacy naming for backward compatibility)
    curriculum: {
        all: ['curriculum_courses'] as const,
        byCollege: (collegeId: string): QueryKey =>
            ['curriculum_courses', collegeId] as const,
    },
} as const;
