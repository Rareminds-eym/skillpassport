import { apiGet, apiPost, apiDelete } from '@/shared/api/apiClient';
import { z } from 'zod';
import { readProgressPayload, videoPositionSchema, restorePointSchema, lessonProgressSchema,
  quizProgressSchema, courseProgressSummarySchema, enrollmentProgressSchema, mutationSchema,
  timeSpentSchema, quizStartSchema, quizSubmitSchema } from './courseProgressContracts';
import { getLogger } from '@/shared/config/logging';

const logger = getLogger('course-progress-service');

export const courseProgressService = {
  async saveVideoPosition(learnerId: string, courseId: string, lessonId: string, positionSeconds: number, durationSeconds: number) {
    try {
      if (!learnerId || !courseId || !lessonId) return { success: false, error: 'Missing required parameters' };
      if (typeof positionSeconds !== 'number' || positionSeconds < 0) return { success: false, error: 'Invalid position value' };
      readProgressPayload(await apiPost('/courses/progress/video-position', { learnerId, courseId, lessonId, positionSeconds, durationSeconds }), mutationSchema);
      return { success: true };
    } catch (error) {
      logger.error('Error saving video position', error instanceof Error ? error : new Error(String(error)));
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },

  async getVideoPosition(learnerId: string, courseId: string, lessonId: string) {
    try {
      if (!learnerId || !courseId || !lessonId) return null;
      return readProgressPayload(await apiGet(`/courses/progress/video-position?learnerId=${encodeURIComponent(learnerId)}&courseId=${encodeURIComponent(courseId)}&lessonId=${encodeURIComponent(lessonId)}`), videoPositionSchema.nullable());
    } catch (error) {
      logger.error('Error getting video position', error instanceof Error ? error : new Error(String(error)));
      return null;
    }
  },

  async markVideoCompleted(learnerId: string, courseId: string, lessonId: string) {
    try {
      readProgressPayload(await apiPost('/courses/progress/video-completed', { learnerId, courseId, lessonId }), mutationSchema);
      return { success: true };
    } catch (error) {
      logger.error('Error marking video completed', error instanceof Error ? error : new Error(String(error)));
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },

  async saveRestorePoint(learnerId: string, courseId: string, moduleIndex: number, lessonIndex: number, lessonId: string, videoPosition = 0) {
    try {
      if (!learnerId || !courseId) return { success: false, error: 'Missing required parameters' };
      readProgressPayload(await apiPost('/courses/progress/restore-point', { learnerId, courseId, moduleIndex, lessonIndex, lessonId, videoPosition }), mutationSchema);
      return { success: true };
    } catch (error) {
      logger.error('Error saving restore point', error instanceof Error ? error : new Error(String(error)));
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },

  async getRestorePoint(learnerId: string, courseId: string) {
    try {
      if (!learnerId || !courseId) return null;
      return readProgressPayload(await apiGet(`/courses/progress/restore-point?learnerId=${encodeURIComponent(learnerId)}&courseId=${encodeURIComponent(courseId)}`), restorePointSchema.nullable());
    } catch (error) {
      logger.error('Error getting restore point', error instanceof Error ? error : new Error(String(error)));
      return null;
    }
  },

  async clearRestorePoint(learnerId: string, courseId: string) {
    try {
      readProgressPayload(await apiDelete(`/courses/progress/restore-point?learnerId=${encodeURIComponent(learnerId)}&courseId=${encodeURIComponent(courseId)}`), mutationSchema);
      return { success: true };
    } catch (error) {
      logger.error('Error clearing restore point', error instanceof Error ? error : new Error(String(error)));
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },

  async getLessonProgress(learnerId: string, courseId: string, lessonId: string) {
    try {
      if (!learnerId || !courseId || !lessonId) return null;
      return readProgressPayload(await apiGet(`/courses/progress/lesson?learnerId=${encodeURIComponent(learnerId)}&courseId=${encodeURIComponent(courseId)}&lessonId=${encodeURIComponent(lessonId)}`), lessonProgressSchema.nullable());
    } catch (error) {
      logger.error('Error getting lesson progress', error instanceof Error ? error : new Error(String(error)));
      return null;
    }
  },

  async updateLessonStatus(learnerId: string, courseId: string, lessonId: string, status: string) {
    try {
      readProgressPayload(await apiPost('/courses/progress/lesson-status', { learnerId, courseId, lessonId, status }), mutationSchema);
      return { success: true };
    } catch (error) {
      logger.error('Error updating lesson status', error instanceof Error ? error : new Error(String(error)));
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },

  async saveTimeSpent(learnerId: string, courseId: string, lessonId: string, additionalSeconds: number) {
    try {
      const result = readProgressPayload(await apiPost('/courses/progress/time-spent', { learnerId, courseId, lessonId, additionalSeconds }), timeSpentSchema);
      return { success: true, totalTime: result.totalTime };
    } catch (error) {
      logger.error('Error saving time spent', error instanceof Error ? error : new Error(String(error)));
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },

  async startQuizAttempt(learnerId: string, courseId: string, lessonId: string, quizId: string, totalQuestions: number) {
    try {
      const result = readProgressPayload(await apiPost('/courses/progress/quiz/start', { learnerId, courseId, lessonId, quizId, totalQuestions }), quizStartSchema);
      return { success: true, data: result.data, resumed: result.resumed };
    } catch (error) {
      logger.error('Error starting quiz attempt', error instanceof Error ? error : new Error(String(error)));
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },

  async saveQuizAnswer(learnerId: string, quizId: string, attemptNumber: number, questionId: string, answer: unknown) {
    try {
      readProgressPayload(await apiPost('/courses/progress/quiz/answer', { learnerId, quizId, attemptNumber, questionId, answer }), mutationSchema);
      return { success: true };
    } catch (error) {
      logger.error('Error saving quiz answer', error instanceof Error ? error : new Error(String(error)));
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },

  async getQuizProgress(learnerId: string, quizId: string) {
    try {
      return readProgressPayload(await apiGet(`/courses/progress/quiz?learnerId=${encodeURIComponent(learnerId)}&quizId=${encodeURIComponent(quizId)}`), quizProgressSchema.nullable());
    } catch (error) {
      logger.error('Error getting quiz progress', error instanceof Error ? error : new Error(String(error)));
      return null;
    }
  },

  async submitQuiz(learnerId: string, quizId: string, attemptNumber: number, correctAnswers: number, totalQuestions: number) {
    try {
      const result = readProgressPayload(await apiPost('/courses/progress/quiz/submit', { learnerId, quizId, attemptNumber, correctAnswers, totalQuestions }), quizSubmitSchema);
      return { success: true, data: result.data, score: result.score, passed: result.passed };
    } catch (error) {
      logger.error('Error submitting quiz', error instanceof Error ? error : new Error(String(error)));
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },

  async getCourseProgressSummary(learnerId: string, courseId: string) {
    try {
      return readProgressPayload(await apiGet(`/courses/progress/summary?learnerId=${encodeURIComponent(learnerId)}&courseId=${encodeURIComponent(courseId)}`), courseProgressSummarySchema);
    } catch (error) {
      logger.error('Error getting course progress summary', error instanceof Error ? error : new Error(String(error)));
      return null;
    }
  },

  async getAllCoursesProgress(learnerId: string) {
    try {
      return readProgressPayload(await apiGet(`/courses/progress/all?learnerId=${encodeURIComponent(learnerId)}`), z.array(enrollmentProgressSchema));
    } catch (error) {
      logger.error('Error getting all courses progress', error instanceof Error ? error : new Error(String(error)));
      return [];
    }
  },

  async updateCourseTotalTime(learnerId: string, courseId: string, additionalSeconds: number) {
    try {
      const result = readProgressPayload(await apiPost('/courses/progress/course-time', { learnerId, courseId, additionalSeconds }), timeSpentSchema);
      return { success: true, totalTime: result.totalTime };
    } catch (error) {
      logger.error('Error updating course total time', error instanceof Error ? error : new Error(String(error)));
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
};

export default courseProgressService;
