import { z } from 'zod';

// Database wire fields deliberately differ from the educator UI's camel-case
// course model. Keep extra columns intact and status values database-owned.
const lessonSummarySchema = z.object({
  lesson_id: z.string(), title: z.string(), order_index: z.number(),
}).passthrough();
const moduleSummarySchema = z.object({
  module_id: z.string(), title: z.string(), order_index: z.number(),
  lessons: z.array(lessonSummarySchema),
}).passthrough();
export const catalogCourseSchema = z.object({
  course_id: z.string(), title: z.string(), status: z.string().nullable(),
  skills_covered: z.array(z.string()), modules: z.array(moduleSummarySchema),
}).passthrough();
export const catalogListSchema = z.object({
  courses: z.array(catalogCourseSchema), total: z.number().int().nonnegative(),
});
export const catalogModulesSchema = z.array(moduleSummarySchema.extend({ course_id: z.string() }));
export const catalogFiltersSchema = z.object({
  categories: z.array(z.string()), skillTypes: z.array(z.string()), durations: z.array(z.string()),
});
