/**
 * Stream and Category Configuration
 * 
 * Defines available streams/courses grouped by category with RIASEC mappings
 * for AI-powered career recommendations.
 * 
 * @module features/assessment/career-test/config/streams
 */

export interface StreamCategory {
  id: string;
  label: string;
  description: string;
}

export interface Stream {
  id: string;
  label: string;
  riasec?: string[];
  aptitudeStrengths?: string[];
}

export interface StreamsByCategory {
  science: Stream[];
  commerce: Stream[];
  arts: Stream[];
}

// Share the configuration used by the assessment UI and scoring utilities.
import { STREAMS_BY_CATEGORY } from './config';
export { STREAM_CATEGORIES, STREAMS_BY_CATEGORY } from './config';

/**
 * Get all streams as a flat array
 */
export const getAllStreams = (): Stream[] => [
  ...STREAMS_BY_CATEGORY.science,
  ...STREAMS_BY_CATEGORY.commerce,
  ...STREAMS_BY_CATEGORY.arts
];

/**
 * Get streams for a specific category
 */
export const getStreamsByCategory = (categoryId: string): Stream[] => {
  return STREAMS_BY_CATEGORY[categoryId as keyof StreamsByCategory] || [];
};

/**
 * Find which category a stream belongs to
 */
export const getCategoryForStream = (streamId: string): string | null => {
  for (const [category, streams] of Object.entries(STREAMS_BY_CATEGORY)) {
    if (streams.some((s: Stream) => s.id === streamId)) {
      return category;
    }
  }
  return null;
};
