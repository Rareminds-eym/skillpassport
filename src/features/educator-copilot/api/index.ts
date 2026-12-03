export * from './assignmentsService';
export * from './analyticsService';
export * from './assignmentsService';
export * from '@/features/educator/api/coursesService';
export * from './dashboardApi';
export * from './mentorNotes';
export * from './mockApi';
export * from './educatorProfile';
export * from './educatorService';
export * from './lessonPlanService';
export * from './lessonPlansService';
export * from './teacherService';
// Keep profile identity and lesson-plan identity endpoints distinct.
export { getCurrentEducatorId } from './educatorService';
export { getCurrentEducatorId as getCurrentLessonPlanEducatorId } from './lessonPlansService';
