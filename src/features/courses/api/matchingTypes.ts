import type { Course } from '@/entities/course';
import type { CareerCluster, SkillGapItem } from '@/entities/assessment';

// Recommendation functions consume these projections, not the full UI course
// or assessment result model (whose skill-gap/career-fit shapes differ).
type CourseText = { [Key in 'title' | 'description']?: Course[Key] | null };
export type CourseMatchText = CourseText & {
  skills?: string[] | null;
  matched_skill?: string | null;
  match_type?: string | null;
};
export type SkillReference = Pick<SkillGapItem, 'skill'>;
export interface CourseMatchProfile {
  stream?: string | null;
  branch_field?: string | null;
  skillGap?: {
    priorityA?: Partial<SkillReference>[] | null;
    priorityB?: Partial<SkillReference>[] | null;
    currentStrengths?: string[] | null;
    recommendedTrack?: string | null;
  } | null;
  careerFit?: { clusters?: Partial<Pick<CareerCluster, 'title' | 'domains' | 'roles'>>[] | null } | null;
  employability?: { improvementAreas?: string[] | null; strengthAreas?: string[] | null } | null;
  riasec?: { code?: string | null } | null;
  aptitude?: { topStrengths?: string[] | null } | null;
}
export type RoleMatchCourse = CourseMatchText & {
  course_id: string;
  title: Course['title'];
  code?: Course['code'] | null;
  duration?: Course['duration'] | null;
  category?: Course['category'] | null;
  thumbnail?: Course['thumbnail'] | null;
  target_outcomes?: string[] | null;
  course_type?: string | null;
  embedding?: unknown;
};

// Expected recommendation repository rows; runtime response validation remains
// owned by the repository boundary, not by these matching projections.
export type SkillEmbeddingCourse = Omit<RoleMatchCourse, 'embedding'> & {
  embedding?: number[] | null;
};
export type SkillMatchCourse = RoleMatchCourse & { match_strength: number };
export type RankedSkillMatch = SkillMatchCourse & {
  relevance_score: number;
  match_reasons: string[];
};
export type ExplainedSkillMatch = RankedSkillMatch & {
  why_this_course: string;
  skill_gap_addressed: string;
};
