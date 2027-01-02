/**
 * Course Recommendation Service
 * 
 * Backward compatibility layer redirecting to modular course recommendation components.
 */

import { buildProfileText } from './profileBuilder';
import { getRecommendedCourses } from './recommendationService';
export { buildProfileText } from './profileBuilder';

export {
  fetchCoursesWithEmbeddings,
  fetchCoursesBySkillType,
  fetchBasicCourses,
  fetchCoursesBySkillName
} from './courseRepository';

export {
  getRecommendedCourses,
  getRecommendedCoursesByType,
  fallbackKeywordMatching
} from './recommendationService';

export {
  getCoursesForSkillGap,
  getCoursesForMultipleSkillGaps,
  getDirectSkillMatches,
  getSemanticSkillMatches,
  combineAndRankCourses
} from './skillGapMatcher';

export {
  saveRecommendations,
  getSavedRecommendations,
  updateRecommendationStatus,
  getAndSaveRecommendations
} from './recommendationStorage';

const recommendationService = {
  buildProfileText: async (ar: any) => buildProfileText(ar),
  getRecommendedCourses: async (ar: any) => getRecommendedCourses(ar)
};

export default recommendationService;
