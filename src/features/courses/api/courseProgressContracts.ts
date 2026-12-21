import { z } from 'zod';

// Payloads follow the progress endpoints in functions/api/courses. Nullable
// columns remain nullable; status values continue to come from the database.
export const videoPositionSchema = z.object({
  video_position_seconds: z.number().nullable(),
  video_duration_seconds: z.number().nullable(),
  video_completed: z.boolean().nullable(),
}).passthrough();

export const lessonProgressSchema = videoPositionSchema.extend({
  id: z.string(), learner_id: z.string(), course_id: z.string(), lesson_id: z.string(),
  status: z.string().nullable(), time_spent_seconds: z.number().nullable(),
  last_accessed: z.string().nullable(), completed_at: z.string().nullable(),
}).passthrough();

const restoreLocationSchema = z.object({
  lastModuleIndex: z.number(), lastLessonIndex: z.number(),
  lastLessonId: z.string().nullable(), lastVideoPosition: z.number(),
});

export const restorePointSchema = restoreLocationSchema.extend({
  courseId: z.string(), progress: z.number(), lastAccessed: z.string().nullable(),
  courseTitle: z.string().nullable(),
}).passthrough();

export const quizProgressSchema = z.object({
  id: z.string(), learner_id: z.string(), course_id: z.string(),
  lesson_id: z.string(), quiz_id: z.string(), attempt_number: z.number().nullable(),
  answers: z.record(z.unknown()).nullable(), current_question_index: z.number().nullable(),
  total_questions: z.number().nullable(), correct_answers: z.number().nullable(),
  score_percentage: z.number().nullable(), passed: z.boolean().nullable(),
  status: z.string().nullable(),
}).passthrough();

export const courseProgressSummarySchema = z.object({
  courseId: z.string(), overallProgress: z.number(), completedLessons: z.number(),
  totalLessons: z.number(), totalTimeSpent: z.number(),
  // The endpoint omits lastAccessed when there is no enrollment.
  lastAccessed: z.string().nullable().optional(), status: z.string(),
  restorePoint: restoreLocationSchema.nullable(), lessonProgress: z.array(lessonProgressSchema),
}).passthrough();

export const enrollmentProgressSchema = z.object({
  course_id: z.string(), course_title: z.string().nullable(), progress: z.number().nullable(),
  status: z.string().nullable(), last_accessed: z.string().nullable(),
  last_module_index: z.number().nullable(), last_lesson_index: z.number().nullable(),
  total_lessons: z.number().nullable(), completed_lessons: z.array(z.string()).nullable(),
}).passthrough();

export const mutationSchema = z.object({ success: z.literal(true) });
export const timeSpentSchema = mutationSchema.extend({ totalTime: z.number() });
export const quizStartSchema = z.object({ data: quizProgressSchema, resumed: z.boolean() });
export const quizSubmitSchema = z.object({ data: quizProgressSchema, score: z.number(), passed: z.boolean() });

export { readCoursePayload as readProgressPayload } from './courseApiContracts';
