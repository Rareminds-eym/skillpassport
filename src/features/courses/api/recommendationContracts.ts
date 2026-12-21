import { z } from 'zod';

// Recommendation endpoints select database wire columns, not the catalog UI
// model. Preserve extra columns and database-owned status strings.
const recommendationCourseSchema = z.object({
  course_id: z.string(), title: z.string(),
  code: z.string().nullable().optional(), description: z.string().nullable().optional(),
  duration: z.string().nullable().optional(), category: z.string().nullable().optional(),
  thumbnail: z.string().nullable().optional(), course_type: z.string().nullable().optional(),
  status: z.string().nullable().optional(), skills: z.array(z.string()),
  target_outcomes: z.array(z.string()).nullable().optional(),
  embedding: z.array(z.number()).nullable().optional(),
}).passthrough();
export const recommendationCoursesSchema = z.array(recommendationCourseSchema);
export const directSkillCoursesSchema = z.array(recommendationCourseSchema.extend({
  match_type: z.string(), match_strength: z.number(), matched_skill: z.string().nullable().optional(),
}));
