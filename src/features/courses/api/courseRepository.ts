import { apiGet } from '@/shared/api/apiClient';
import { getLogger } from '@/shared/config/logging';

import { readCoursePayload } from './courseApiContracts';
import { recommendationCoursesSchema, directSkillCoursesSchema } from './recommendationContracts';

const logger = getLogger('course-repository');

export const fetchCoursesWithEmbeddings = async () => {
  try {
    const response = await apiGet<unknown>('/courses/embeddings');
    return readCoursePayload(response, recommendationCoursesSchema);
  } catch (error) {
    logger.error('Error fetching courses with embeddings', error instanceof Error ? error : new Error(String(error)));
    return [];
  }
};

export const fetchCoursesBySkillType = async (skillType: string) => {
  try {
    const response = await apiGet<unknown>(`/courses/by-skill-type?skillType=${encodeURIComponent(skillType)}`);
    return readCoursePayload(response, recommendationCoursesSchema);
  } catch (error) {
    logger.error(`Error fetching ${skillType} courses`, error instanceof Error ? error : new Error(String(error)));
    return [];
  }
};

export const fetchBasicCourses = async (limit = 10) => {
  try {
    const response = await apiGet<unknown>(`/courses/basic?limit=${limit}`);
    return readCoursePayload(response, recommendationCoursesSchema);
  } catch (error) {
    logger.error('Error fetching basic courses', error instanceof Error ? error : new Error(String(error)));
    return [];
  }
};

export const fetchCoursesBySkillName = async (skillName: string) => {
  try {
    const response = await apiGet<unknown>(`/courses/by-skill-name?skillName=${encodeURIComponent(skillName)}`);
    return readCoursePayload(response, directSkillCoursesSchema);
  } catch (error) {
    logger.error('Error in fetchCoursesBySkillName', error instanceof Error ? error : new Error(String(error)));
    return [];
  }
};
