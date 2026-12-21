// @vitest-environment node
import { expect, it, vi } from 'vitest';

// Public export contracts are exercised with real algorithms and configuration;
// unrelated UI and API initialization are excluded from this offline test.
vi.mock('./ui', () => ({}));
vi.mock('./ui/sections', () => ({}));
vi.mock('./ui/questions', () => ({}));
vi.mock('./ui/screens', () => ({}));
vi.mock('./ui/layout', () => ({}));
vi.mock('./ui/AssessmentResult', () => ({ default: () => null }));
vi.mock('./ui/AssessmentTestPage', () => ({ default: () => null }));
vi.mock('./ui/QuestionNavigation', () => ({ default: () => null }));
vi.mock('./ui/AssessmentReportDrawer', () => ({ default: () => null }));
vi.mock('./api', () => ({}));
vi.mock('./api/assessmentService', () => ({}));
vi.mock('./api/assessmentApiService', () => ({}));
vi.mock('./api/assessmentResultTransformer', () => ({}));
vi.mock('./api/courseIntegrationService', () => ({}));
vi.mock('./model', async () => import('./model/useAssessmentResults'));
vi.mock('./model/questions', () => ({}));
vi.mock('./model/useAssessmentService', () => ({}));

import * as assessment from './index';
import { STREAM_CATEGORIES, STREAMS_BY_CATEGORY } from './lib/config/config';
import * as streams from './lib/config/streams';
import { generateCourseRecommendations } from './lib/dataTransformers';
import { generateCourseRecommendations as fromAnalysis } from './lib/courseRecommendations';
import { validateAssessmentResults } from './lib/validationUtils';
import { validateAssessmentResults as validateAndCorrect } from './lib/assessmentValidation';
import { useAssessmentResults } from './model/useAssessmentResults';
import { useAssessmentResults as useResultState } from './model/assessmentStore';

it('shares stream configuration across public entrypoints and stream helpers', () => {
  expect(assessment.STREAM_CATEGORIES).toBe(STREAM_CATEGORIES);
  expect(assessment.STREAMS_BY_CATEGORY).toBe(STREAMS_BY_CATEGORY);
  expect(streams.STREAM_CATEGORIES).toBe(STREAM_CATEGORIES);
  expect(streams.STREAMS_BY_CATEGORY).toBe(STREAMS_BY_CATEGORY);
  for (const [category, values] of Object.entries(STREAMS_BY_CATEGORY)) {
    expect(streams.getStreamsByCategory(category)).toBe(values);
    for (const value of values) expect(streams.getCategoryForStream(value.id)).toBe(category);
  }
  expect(streams.getAllStreams()).toEqual(Object.values(STREAMS_BY_CATEGORY).flat());
});

it('keeps both recommendation algorithms accessible without substituting their contracts', () => {
  expect(assessment.generateCourseRecommendations).toBe(generateCourseRecommendations);
  expect(assessment.generateCourseRecommendationsFromAnalysis).toBe(fromAnalysis);
  expect(assessment.generateCourseRecommendations).not.toBe(assessment.generateCourseRecommendationsFromAnalysis);
});

it('separates missing-field validation from validation with corrections and warnings', () => {
  expect(assessment.validateAssessmentResults).toBe(validateAssessmentResults);
  expect(assessment.validateAndCorrectAssessmentResults).toBe(validateAndCorrect);
  expect(assessment.validateAssessmentResults(null)).toEqual(['No results data']);
  expect(assessment.validateAndCorrectAssessmentResults(null)).toEqual({ results: null, warnings: [], isValid: false });
});

it('keeps the results loader and store-state hook distinct', () => {
  expect(assessment.useAssessmentResults).toBe(useAssessmentResults);
  expect(assessment.useAssessmentResultState).toBe(useResultState);
  expect(assessment.useAssessmentResults).not.toBe(assessment.useAssessmentResultState);
});
