/**
 * Assessment API Service - Optimized Backend Integration
 * 
 * Single source for all assessment backend calls.
 * All functions call backend API endpoints which handle database operations.
 * No direct database access - everything goes through secure backend.
 */

import { ssoClient } from '@/shared/api/ssoClient';
import { apiPost } from '@/shared/api/apiClient';
import {assessmentGrades,resumeAssessmentSnapshot} from '../model/assessmentSession';

const API_BASE = '/api/assessment';

// ============================================================================
// TYPES
// ============================================================================

export interface StartAssessmentRequest {
  gradeLevel: string;
  streamId?: string | null;
  specialization?: string | null;
}

export interface StartAssessmentResponse {
  success: boolean;
  attemptId?: string;
  sections?: any[];
  error?: string;
  existingAttemptId?:string;
  isResumed?:boolean;
  attempt?:{
    id:string;status:string;grade_level:string;stream_id:string|null;all_responses:Record<string,any>;
    current_section_index:number;current_question_index:number;elapsed_time:number;timer_remaining:number|null;
    section_timings:Record<string,number>;
  };
  resume?:CheckInProgressResponse;
}

export interface SaveResponseRequest {
  attemptId: string;
  questionId: string;
  answer: any;
}

export interface SaveResponseResponse {
  success: boolean;
  error?: string;
}

export interface SubmitAssessmentRequest {
  attemptId: string;
  answers: Record<string, any>;
  sectionTimings?: Record<string, number>;
}

export interface SubmitAssessmentResponse {
  success: boolean;
  resultId?: string;
  error?: string;
}

export interface AdaptiveSessionInfo {
  sessionId: string;
  currentQuestionIndex: number;
  questionsAnswered: number;
  status: string;
  phase: string;
  difficulty: number;
  currentPhaseQuestions: unknown[];
  allResponses: unknown[];
}

export interface AdaptiveProgress {
  questionsAnswered: number;
}

export interface CheckInProgressResponse {
  success: boolean;
  hasInProgress: boolean;
  attemptId?: string;
  answers?: Record<string, any>;
  all_responses?: Record<string, any>;
  currentSectionIndex?: number;
  currentQuestionIndex?: number;
  gradeLevel?: string;
  streamId?: string|null;
  stream_id?: string|null;
  sectionTimings?: Record<string, number>;
  timerRemaining?: number | null;
  elapsedTime?: number;
  started_at?: string;
  sections?: any[];
  // Adaptive test resume fields
  adaptiveSession?: AdaptiveSessionInfo | null;
  isAdaptiveInProgress?: boolean;
  totalQuestionsAdaptive?: number;
  // Legacy format for ResumePromptScreen compatibility
  adaptiveProgress?: AdaptiveProgress;
  error?: string;
}

export interface UpdateProgressRequest {
  attemptId: string;
  sectionIndex: number;
  questionIndex: number;
  sectionTimings?: Record<string, number>;
  timerRemaining?: number | null;
  elapsedTime?: number | null;
  answers?: Record<string, any>;
}

export interface UpdateProgressResponse {
  success: boolean;
  error?: string;
  userMessage?: string;
}

/** Assessment endpoints put the readable reason in `error`; `message` is extra detail. */
function errorText(body: unknown, fallback: string): string {
  const { error, message } = (body ?? {}) as { error?: unknown; message?: unknown };
  if (typeof error === 'string' && error) return error;
  return typeof message === 'string' && message ? message : fallback;
}

// ============================================================================
// ASSESSMENT LIFECYCLE
// ============================================================================

/**
 * Start a new assessment attempt
 * Backend checks for existing in-progress attempt first:
 * - If matching grade/stream exists, reuses it
 * - If different grade/stream exists, returns 409 Conflict
 * - Otherwise creates new attempt
 */
export async function startAssessment(request: StartAssessmentRequest): Promise<StartAssessmentResponse> {
  try {
    const response = await ssoClient.fetch(`${API_BASE}/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });

    // Handle 409 Conflict - existing assessment for different grade/stream
    if (response.status === 409) {
      const error = await response.json().catch(() => ({ message: 'Unknown error' }));
      return {
        success: false,
        error: error.error || 'You have an in-progress assessment for a different grade level. Please abandon it first.',
        existingAttemptId: error.existingAttemptId
      };
    }

    if (!response.ok) {
      const error = await response.json().catch(() => ({ message: 'Unknown error' }));
      return {
        success: false,
        error: errorText(error, 'Failed to start assessment')
      };
    }

    const data = await response.json() as Record<string,any>;
    if(data.success!==true||typeof data.isResumed!=='boolean'||!data.attempt||data.attempt.id!==data.attemptId
      ||typeof data.attemptId!=='string'||data.attempt.status!=='in_progress'||!assessmentGrades.includes(data.attempt.grade_level)
      ||(data.attempt.stream_id!==null&&typeof data.attempt.stream_id!=='string')
      ||!Array.isArray(data.sections)||!data.sections.length)throw new Error('Assessment start confirmation unavailable');
    let resume:CheckInProgressResponse|undefined;
    if(data.isResumed){
      resume=await checkInProgress();
      if(!resume.success||!resume.hasInProgress||resume.attemptId!==data.attemptId||resume.gradeLevel!==data.attempt.grade_level
        ||(resume.streamId??resume.stream_id??null)!==data.attempt.stream_id)throw new Error('Assessment resume changed or is unavailable');
      resume={...resume,sections:resume.sections??data.sections};
      resumeAssessmentSnapshot(resume);
    }
    return {
      success: true,
      attemptId: data.attemptId,
      sections: data.sections,
      isResumed: data.isResumed,
      attempt:data.attempt,
      resume,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Network error'
    };
  }
}

/**
 * Save a single response to a question
 * Backend validates and stores response
 */
export async function saveResponse(request: SaveResponseRequest): Promise<SaveResponseResponse> {
  try {
    const response = await ssoClient.fetch(`${API_BASE}/save-response`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ message: 'Unknown error' }));
      return {
        success: false,
        error: error.message || 'Failed to save response'
      };
    }

    return { success: true };
  } catch (err: any) {
    return { 
      success: false, 
      error: err.message || 'Network error' 
    };
  }
}

/**
 * Update assessment progress (position, timers, answers)
 * Backend merges data with existing attempt
 */
export async function updateProgress(request: UpdateProgressRequest): Promise<UpdateProgressResponse> {
  try {
    const response = await ssoClient.fetch(`${API_BASE}/update-progress`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ message: 'Unknown error' }));
      return {
        success: false,
        error: error.message || 'Failed to update progress',
        userMessage: error.userMessage || 'Could not save your progress. Please check your internet connection.'
      };
    }

    return { success: true };
  } catch (err: any) {
    return { 
      success: false, 
      error: err.message || 'Network error',
      userMessage: 'Network connection lost. Please check your internet and try again.'
    };
  }
}

/**
 * Submit completed assessment
 * Backend runs AI analysis and creates result record
 */
export async function submitAssessment(request: SubmitAssessmentRequest): Promise<SubmitAssessmentResponse> {
  try {
    const response = await ssoClient.fetch(`${API_BASE}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ message: 'Unknown error' }));
      return {
        success: false,
        error: errorText(error, 'Failed to submit assessment')
      };
    }

    const data = await response.json();
    return { 
      success: true, 
      resultId: data.resultId
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Network error'
    };
  }
}

/**
 * Check if learner has in-progress assessment
 * Backend returns attempt with all saved data
 */
export async function checkInProgress(): Promise<CheckInProgressResponse> {
  try {
    const response = await ssoClient.fetch(`${API_BASE}/check-in-progress`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ message: 'Unknown error' }));
      return {
        success: false,
        hasInProgress: false,
        error: error.message
      };
    }

    const data = await response.json();
    return {
      success: true,
      hasInProgress: data.hasInProgress,
      attemptId: data.attemptId,
      answers: data.answers,
      all_responses: data.all_responses,
      currentSectionIndex: data.currentSectionIndex,
      currentQuestionIndex: data.currentQuestionIndex,
      gradeLevel: data.gradeLevel,
      streamId: data.streamId,
      stream_id: data.stream_id,
      sectionTimings: data.sectionTimings,
      timerRemaining: data.timerRemaining,
      elapsedTime: data.elapsedTime,
      started_at: data.started_at,
      sections: data.sections,
      // Adaptive test resume fields
      adaptiveSession: data.adaptiveSession,
      isAdaptiveInProgress: data.isAdaptiveInProgress,
      totalQuestionsAdaptive: data.totalQuestionsAdaptive,
      // Legacy format for ResumePromptScreen compatibility
      adaptiveProgress: data.adaptiveProgress
    };
  } catch (err: any) {
    return {
      success: false,
      hasInProgress: false,
      error: err.message || 'Network error'
    };
  }
}

/**
 * Abandon an in-progress assessment
 * Backend marks attempt as abandoned
 */
export async function abandonAttempt(attemptId: string): Promise<{ success: boolean; error?: string }> {
  try {
    const response = await ssoClient.fetch(`${API_BASE}/abandon`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attemptId }),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ message: 'Unknown error' }));
      return {
        success: false,
        error: error.message || 'Failed to abandon attempt'
      };
    }

    return { success: true };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Network error'
    };
  }
}

/**
 * Analyze completed assessment
 * Backend generates results and stores in database
 */
export async function analyzeAssessment(attemptId: string, gradeLevel: string): Promise<{ success: boolean; error?: string }> {
  try {
    const response = await ssoClient.fetch(`${API_BASE}/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attemptId, gradeLevel }),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ message: 'Unknown error' }));
      return {
        success: false,
        error: errorText(error, 'Failed to analyze assessment')
      };
    }

    const data = await response.json();
    return { success: data.success !== false };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Network error'
    };
  }
}

/**
 * Persist which Growth Map stages a learner has completed, so progress
 * survives a page refresh or navigating away and back. Stored inside the
 * existing gemini_results JSONB (no new database column).
 */
export async function saveGrowthMapProgress(
  attemptId: string,
  completedStageIds: string[]
): Promise<{ success: boolean; error?: string }> {
  try {
    const response = await ssoClient.fetch(`${API_BASE}/growth-map-progress`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attemptId, completedStageIds }),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ message: 'Unknown error' }));
      return {
        success: false,
        error: error.message || 'Failed to save growth map progress',
      };
    }

    const data = await response.json();
    return { success: data.success !== false };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Network error',
    };
  }
}

/**
 * Get the latest completed assessment result for a learner
 */
export async function getLatestResult(learnerId: string) {
  if (!learnerId) return null;
  const response = await apiPost<{data: any[]}>('/learner-profile/actions', {
    action: 'fetch-personal-assessment-results', learnerId, completedOnly: true,
  });
  if (!Array.isArray(response.data)) throw new Error('Assessment result unavailable');
  return response.data[0] ?? null;
}

/**
 * Get an assessment attempt with its results
 */
export async function getAttemptWithResults(attemptId: string) {
  try {
    const response = await ssoClient.fetch(`${API_BASE}/result?attemptId=${attemptId}`);
    if (!response.ok) return null;
    
    const data = await response.json();
    return data.attempt || null;
  } catch (error) {
    console.error('Failed to get attempt with results:', error);
    return null;
  }
}

/**
 * Complete attempt (bypasses RLS to save AI results directly)
 */
export async function completeAttempt(
  attemptId: string,
  learnerId: string,
  streamId: string | null,
  gradeLevel: string,
  geminiResults: any,
  sectionTimings: any = null
) {
  try {
    const response = await ssoClient.fetch(`${API_BASE}/save-results`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        attemptId,
        learnerId,
        streamId,
        gradeLevel,
        geminiResults,
        sectionTimings
      }),
    });

    if (!response.ok) {
      throw new Error('Failed to save assessment results');
    }

    const data = await response.json();
    return data;
  } catch (error) {
    console.error('Failed to complete attempt:', error);
    throw error;
  }
}

/**
 * Retry cluster generation for a failed analysis
 * Calls analyze endpoint again which will regenerate clusters
 */
export async function retryClusterGeneration(attemptId: string, gradeLevel: string): Promise<{ success: boolean; error?: string }> {
  try {
    const response = await ssoClient.fetch(`${API_BASE}/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attemptId, gradeLevel }),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ message: 'Unknown error' }));
      return {
        success: false,
        error: errorText(error, 'Could not create your report')
      };
    }

    return { success: true };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Network error'
    };
  }
}
