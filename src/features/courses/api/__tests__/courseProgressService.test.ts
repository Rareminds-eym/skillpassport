import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiSuccess } from '../../../../../functions/lib/response';
import { renderHook, waitFor } from '@testing-library/react';
import { useSessionRestore } from '../../model/useSessionRestore';

const transport = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('@/shared/api/ssoClient', () => ({ ssoClient: transport }));
vi.mock('@/shared/config/logging', () => ({ getLogger: () => ({ error: vi.fn() }) }));
import { courseProgressService as service } from '../courseProgressService';

const video = { video_position_seconds: 42, video_duration_seconds: 120, video_completed: false };
const lesson = { ...video, id: 'progress', learner_id: 'learner', course_id: 'course', lesson_id: 'lesson',
  status: 'in_progress', time_spent_seconds: 42, last_accessed: null, completed_at: null };
const quiz = { id: 'attempt', learner_id: 'learner', course_id: 'course', lesson_id: 'lesson', quiz_id: 'quiz',
  attempt_number: 2, answers: { question: ['answer'] }, current_question_index: 1,
  total_questions: 3, correct_answers: 0, score_percentage: null, passed: false, status: 'in_progress' };
const restore = { courseId: 'course', lastModuleIndex: 1, lastLessonIndex: 2,
  lastLessonId: 'lesson', lastVideoPosition: 42, progress: 30, lastAccessed: null, courseTitle: 'Course' };
const enrollment = { course_id: 'course', course_title: 'Course', progress: 30, status: 'active',
  last_accessed: null, last_module_index: 1, last_lesson_index: 2, total_lessons: 3, completed_lessons: ['lesson'] };

function reply(payload: unknown) {
  // Use the real server serializer and the real browser apiClient, mocking only
  // authenticated transport. This detects missing or double envelope unwrapping.
  transport.fetch.mockResolvedValueOnce(apiSuccess(payload));
}

beforeEach(() => vi.resetAllMocks());

describe('course progress Pages contracts', () => {
  it('makes the saved restore point available to the existing session-restore hook', async () => {
    reply(restore);
    const { result, unmount } = renderHook(() => useSessionRestore('learner', 'course'));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.showRestoreModal).toBe(true);
    expect(result.current.restorePoint).toEqual(restore);
    unmount();
  });

  it('restores video, session, lesson, quiz, summary and enrollment payloads', async () => {
    reply(video);
    expect(await service.getVideoPosition('learner /', 'course', 'lesson')).toEqual(video);
    expect(transport.fetch).toHaveBeenLastCalledWith('/api/courses/progress/video-position?learnerId=learner%20%2F&courseId=course&lessonId=lesson', undefined);
    reply(restore);
    expect(await service.getRestorePoint('learner', 'course')).toEqual(restore);
    reply(lesson);
    expect(await service.getLessonProgress('learner', 'course', 'lesson')).toEqual(lesson);
    reply(quiz);
    expect(await service.getQuizProgress('learner', 'quiz')).toEqual(quiz);
    const summary = { courseId: 'course', overallProgress: 30, completedLessons: 1, totalLessons: 3,
      totalTimeSpent: 42, status: 'active', restorePoint: restore, lessonProgress: [lesson] };
    reply(summary);
    expect(await service.getCourseProgressSummary('learner', 'course')).toMatchObject({ ...summary,
      restorePoint: { lastModuleIndex: 1, lastLessonIndex: 2, lastLessonId: 'lesson', lastVideoPosition: 42 } });
    reply([enrollment]);
    expect(await service.getAllCoursesProgress('learner')).toEqual([enrollment]);
  });

  it('keeps legitimate null reads, nullable database values and empty enrollment lists', async () => {
    reply(null); expect(await service.getVideoPosition('learner', 'course', 'lesson')).toBeNull();
    reply(null); expect(await service.getRestorePoint('learner', 'course')).toBeNull();
    reply(null); expect(await service.getLessonProgress('learner', 'course', 'lesson')).toBeNull();
    reply(null); expect(await service.getQuizProgress('learner', 'quiz')).toBeNull();
    reply([]); expect(await service.getAllCoursesProgress('learner')).toEqual([]);
    const nullableVideo = { video_position_seconds: null, video_duration_seconds: null, video_completed: null };
    reply(nullableVideo);
    expect(await service.getVideoPosition('learner', 'course', 'lesson')).toEqual(nullableVideo);
  });

  it('unwraps time and nested quiz results without dropping resumed, score or passed', async () => {
    reply({ success: true, totalTime: 84 });
    expect(await service.saveTimeSpent('learner', 'course', 'lesson', 42)).toEqual({ success: true, totalTime: 84 });
    reply({ success: true, totalTime: 126 });
    expect(await service.updateCourseTotalTime('learner', 'course', 42)).toEqual({ success: true, totalTime: 126 });
    reply({ data: quiz, resumed: true });
    expect(await service.startQuizAttempt('learner', 'course', 'lesson', 'quiz', 3)).toEqual({ success: true, data: quiz, resumed: true });
    reply({ data: quiz, score: 100, passed: true });
    expect(await service.submitQuiz('learner', 'quiz', 2, 3, 3)).toEqual({ success: true, data: quiz, score: 100, passed: true });
  });

  it('preserves mutation request bodies and the database-owned status value', async () => {
    const calls = [
      () => service.saveVideoPosition('learner', 'course', 'lesson', 42, 120),
      () => service.markVideoCompleted('learner', 'course', 'lesson'),
      () => service.saveRestorePoint('learner', 'course', 1, 2, 'lesson', 42),
      () => service.clearRestorePoint('learner', 'course'),
      () => service.updateLessonStatus('learner', 'course', 'lesson', 'in_progress'),
      () => service.saveQuizAnswer('learner', 'quiz', 2, 'question', ['answer']),
    ];
    for (const call of calls) {
      reply({ success: true });
      expect(await call()).toEqual({ success: true });
    }
    const [url, options] = transport.fetch.mock.calls[4];
    expect(url).toBe('/api/courses/progress/lesson-status');
    expect(JSON.parse(options.body)).toEqual({ learnerId: 'learner', courseId: 'course', lessonId: 'lesson', status: 'in_progress' });
    expect(transport.fetch.mock.calls[3][1]).toEqual({ method: 'DELETE' });
  });

  it('rejects malformed, raw, failed and double-wrapped mutations instead of reporting success', async () => {
    const malformed = [
      {}, { success: true }, { success: false, data: { success: true }, error: null, meta: {} },
      { success: true, data: { success: true }, error: null },
    ];
    for (const body of malformed) {
      transport.fetch.mockResolvedValueOnce(Response.json(body));
      expect(await service.markVideoCompleted('learner', 'course', 'lesson')).toMatchObject({ success: false });
    }
    reply({ success: false });
    expect(await service.markVideoCompleted('learner', 'course', 'lesson')).toMatchObject({ success: false });
    reply({ success: true, totalTime: '84' });
    expect(await service.saveTimeSpent('learner', 'course', 'lesson', 42)).toMatchObject({ success: false });
    reply({ success: true, data: { data: quiz, resumed: true } });
    expect(await service.startQuizAttempt('learner', 'course', 'lesson', 'quiz', 3)).toMatchObject({ success: false });
  });

  it('retains request failure results and does not issue requests for invalid local parameters', async () => {
    transport.fetch.mockResolvedValueOnce(Response.json({ error: { message: 'Access denied', code: 'FORBIDDEN' } }, { status: 403 }));
    expect(await service.markVideoCompleted('learner', 'course', 'lesson')).toEqual({ success: false, error: 'Access denied' });
    transport.fetch.mockRejectedValueOnce(new Error('Offline'));
    expect(await service.getVideoPosition('learner', 'course', 'lesson')).toBeNull();
    transport.fetch.mockRejectedValueOnce('Offline');
    expect(await service.saveTimeSpent('learner', 'course', 'lesson', 42)).toEqual({ success: false, error: 'Offline' });
    transport.fetch.mockClear();
    expect(await service.saveVideoPosition('', 'course', 'lesson', 42, 120)).toMatchObject({ success: false });
    expect(await service.saveVideoPosition('learner', 'course', 'lesson', -1, 120)).toMatchObject({ success: false });
    expect(await service.getRestorePoint('', 'course')).toBeNull();
    expect(transport.fetch).not.toHaveBeenCalled();
  });
});
