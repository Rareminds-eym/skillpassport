/**
 * Course Integration Service
 * Handles course recommendation logic
 * 
 * @version 2.1.0
 */

import {
  getCoursesForMultipleSkillGaps,
  getRecommendedCourses,
  getRecommendedCoursesByType
} from '@/features/courses';
import { updateProgress } from './geminiApiService.js';
import { getLogger } from '@/shared/config/logging';

const logger = getLogger('course-integration');

interface SkillGap {
  skill: string;
  currentLevel: number;
  targetLevel: number;
  [key: string]: unknown;
}

interface AssessmentResults {
  riasec?: {
    scores?: Record<string, number>;
    [key: string]: unknown;
  };
  aptitude?: {
    scores?: Record<string, unknown>;
    [key: string]: unknown;
  };
  skillGap?: {
    priorityA?: SkillGap[];
    [key: string]: unknown;
  };
  careerFit?: unknown;
  [key: string]: unknown;
}

interface Course {
  course_id?: string;
  [key: string]: unknown;
}

interface CoursesByType {
  technical: Course[];
  soft: Course[];
}

interface EnrichedAssessmentResults extends AssessmentResults {
  platformCourses: Course[];
  coursesByType: CoursesByType;
  skillGapCourses: Record<string, Course[]>;
}

/**
 * Add course recommendations to assessment results
 * Fetches platform courses that match the learner's profile using RAG-based recommendations
 * 
 * @param assessmentResults - Parsed results from current AI assessment
 * @returns Results with platformCourses, coursesByType, and skillGapCourses added
 */
export const addCourseRecommendations = async (
  assessmentResults: AssessmentResults
): Promise<EnrichedAssessmentResults> => {
  try {
    logger.info('=== Adding Course Recommendations ===');
    updateProgress('courses', 'Finding relevant courses...');

    let coursesByType: CoursesByType = { technical: [], soft: [] };
    let platformCourses: Course[] = [];

    try {
      coursesByType = await getRecommendedCoursesByType(assessmentResults, 5);
      platformCourses = [...coursesByType.technical, ...coursesByType.soft];

      if (platformCourses.length === 0) {
        platformCourses = await getRecommendedCourses(assessmentResults);
      }
    } catch (error) {
      const err = error as Error;
      logger.warn('Failed to get platform course recommendations:', { error: err.message });
      try {
        platformCourses = await getRecommendedCourses(assessmentResults);
      } catch (fallbackError) {
        const fallbackErr = fallbackError as Error;
        logger.warn('Fallback also failed:', { error: fallbackErr.message });
      }
    }

    let skillGapCourses: Record<string, Course[]> = {};
    try {
      const skillGaps = assessmentResults.skillGap?.priorityA || [];
      if (skillGaps.length > 0) {
        skillGapCourses = await getCoursesForMultipleSkillGaps(skillGaps);
      }
    } catch (error) {
      const err = error as Error;
      logger.warn('Failed to get skill gap course mappings:', { error: err.message });
    }

    return {
      ...assessmentResults,
      platformCourses,
      coursesByType,
      skillGapCourses
    };
  } catch (error) {
    logger.error('Error adding course recommendations:', error);
    return {
      ...assessmentResults,
      platformCourses: [],
      coursesByType: { technical: [], soft: [] },
      skillGapCourses: {}
    };
  }
};
