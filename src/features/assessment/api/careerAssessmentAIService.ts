/**
 * Career Assessment AI Service (Refactored)
 * Main orchestration layer for AI-based career assessment questions
 * 
 * This service coordinates question generation for Aptitude and Stream Knowledge sections
 * - Delegates to specialized modules for validation, error handling, and database operations
 * - Maintains backward compatibility with existing API
 */

// Export all public APIs from modules
export { STREAM_KNOWLEDGE_PROMPTS, APTITUDE_CATEGORIES } from '../lib/streamPrompts.js';
export { normalizeStreamId, getFallbackKnowledgeQuestions } from '../lib/streamUtils.js';
export { validateQuestion, validateQuestionBatch } from '../lib/questionValidator.js';
export { 
  QuestionGenerationError, 
  ERROR_MESSAGES, 
  classifyError, 
  getUserErrorMessage, 
  handleAPIError, 
  handleNetworkError, 
  handleDatabaseError, 
  handleInsufficientQuestions 
} from '../lib/assessmentErrors.js';
export { 
  getSavedQuestionsForLearner, 
  saveAptitudeQuestions, 
  saveKnowledgeQuestions, 
  clearSavedQuestionsForLearner 
} from './assessmentRepository';
export { 
  generateWithValidation, 
  generateStreamKnowledgeQuestions, 
  generateAptitudeQuestions 
} from './questionGeneratorService.js';

import { normalizeStreamId } from '../lib/streamUtils.js';
import { generateAptitudeQuestions, generateStreamKnowledgeQuestions } from './questionGeneratorService.js';
import { getSavedQuestionsForLearner, clearSavedQuestionsForLearner } from './assessmentRepository';
import { STREAM_KNOWLEDGE_PROMPTS, APTITUDE_CATEGORIES } from '../lib/streamPrompts.js';

type GradeLevel = 'after10' | 'after12' | 'higher_secondary' | 'college' | 'middle' | 'highschool';

interface Question {
  id: number | string;
  text?: string;
  question?: string;
  options?: string[];
  correct_answer?: string;
  correctAnswer?: string;
  difficulty?: string;
  skill_tag?: string;
  subtag?: string;
  [key: string]: unknown;
}

interface AssessmentQuestions {
  aptitude: Question[] | null;
  knowledge: Question[] | null;
}

/**
 * Load questions for career assessment
 * - If learner has saved questions (from previous attempt), loads those
 * - Otherwise generates fresh AI questions and saves them
 * - Main entry point for assessment question loading
 */
export async function loadCareerAssessmentQuestions(
  streamId: string,
  gradeLevel: GradeLevel,
  learnerId: string | null = null,
  attemptId: string | null = null,
  _learnerCourse: string | null = null
): Promise<AssessmentQuestions> {
  const questions: AssessmentQuestions = {
    aptitude: null,
    knowledge: null
  };

  // Generate AI questions for after10, after12, higher_secondary AND college grade levels
  if ((gradeLevel === 'after10' || gradeLevel === 'after12' || gradeLevel === 'higher_secondary' || gradeLevel === 'college') && streamId) {
    // This is the attempt's own stream id. Re-mapping it (as if it were a program name) would ask
    // for another stream's questions, which the backend rejects for this attempt.
    const normalizedStreamId = streamId;

    // Check for saved questions first whenever the learner is known.
    // Saved AI questions are keyed by (learner_id, stream_id, question_type) — attempt_id is
    // NOT part of the key (it is null in the cache). Gating this on attemptId caused cache
    // misses on cold mounts where store.attemptId isn't set yet, forcing needless regeneration.
    if (learnerId) {
      try {
        // Check for saved aptitude questions
        const savedAptitude = await getSavedQuestionsForLearner(learnerId, normalizedStreamId, 'aptitude', gradeLevel);
        if (savedAptitude && savedAptitude.length > 0) {
          questions.aptitude = savedAptitude;
        }

        // Both sections must bind to the attempt's selected stream. A profile course
        // may differ from that stream and must not change the cache/binding identity.
        const knowledgeStreamId = normalizedStreamId;
        const savedKnowledge = gradeLevel === 'after10' ? null : await getSavedQuestionsForLearner(learnerId, knowledgeStreamId, 'knowledge', gradeLevel);
        if (savedKnowledge && savedKnowledge.length > 0) {
          questions.knowledge = savedKnowledge;
        }

        // If we have both saved question sets, return them immediately
        if (questions.aptitude && questions.knowledge) {
          return questions;
        }
      } catch (error) {
        const err = error as Error;
        console.warn('⚠️ RESUME: Error checking saved questions, will generate fresh:', err.message);
      }
    }
    
    // Generate missing aptitude questions (if not loaded from cache)
    if (!questions.aptitude) {
      const aiAptitude = await generateAptitudeQuestions(normalizedStreamId, 50, learnerId, attemptId, gradeLevel);

      if (aiAptitude && aiAptitude.length > 0) {
        questions.aptitude = aiAptitude;
      } else {
        throw new Error('Failed to load aptitude questions. Please try again.');
      }
    }
    
    // after10 has no AI knowledge section; do not request unsupported general knowledge.
    if (gradeLevel === 'after10') return questions;

    // Add delay between API calls to avoid rate limiting (only if we need to generate knowledge questions)
    if (!questions.knowledge) {
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
    
    // Generate missing knowledge questions (if not loaded from cache)
    if (!questions.knowledge) {
      const knowledgeStreamId = normalizedStreamId;
      const aiKnowledge = await generateStreamKnowledgeQuestions(knowledgeStreamId, 20, learnerId, attemptId, gradeLevel);

      if (aiKnowledge && aiKnowledge.length > 0) {
        questions.knowledge = aiKnowledge;
      } else {
        throw new Error('Failed to load knowledge questions. Please try again.');
      }
    }
  }

  return questions;
}

// Default export for backward compatibility
export default {
  generateStreamKnowledgeQuestions,
  generateAptitudeQuestions,
  loadCareerAssessmentQuestions,
  getSavedQuestionsForLearner,
  clearSavedQuestionsForLearner,
  normalizeStreamId,
  STREAM_KNOWLEDGE_PROMPTS,
  APTITUDE_CATEGORIES
};
