import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PropsWithChildren } from 'react';
import { coursesKeys } from '@/shared/lib';

const service = vi.hoisted(() => ({
  getVideoPosition: vi.fn(), getRestorePoint: vi.fn(), getLessonProgress: vi.fn(), getQuizProgress: vi.fn(),
  getCourseProgressSummary: vi.fn(), getAllCoursesProgress: vi.fn(),
  saveVideoPosition: vi.fn(), markVideoCompleted: vi.fn(), saveRestorePoint: vi.fn(), clearRestorePoint: vi.fn(),
  updateLessonStatus: vi.fn(), saveTimeSpent: vi.fn(), startQuizAttempt: vi.fn(), saveQuizAnswer: vi.fn(), submitQuiz: vi.fn(),
}));
vi.mock('@/features/courses', () => ({ courseProgressService: service }));
import { useVideoProgress, useRestorePoint, useLessonProgress, useQuizProgress,
  useCourseProgressSummary, useAllCoursesProgress } from '../useCourseProgress';

let client: QueryClient;
function Wrapper({ children }: PropsWithChildren) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
beforeEach(() => {
  vi.resetAllMocks();
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  for (const read of [service.getVideoPosition, service.getRestorePoint, service.getLessonProgress,
    service.getQuizProgress, service.getCourseProgressSummary]) read.mockResolvedValue(null);
  service.getAllCoursesProgress.mockResolvedValue([]);
});
afterEach(() => { cleanup(); client.clear(); });

it('keeps existing keys and separates every new progress resource, learner, course and lesson', () => {
  const keys = coursesKeys.progress;
  const resources = [keys.videoPosition('learner', 'course', 'lesson'), keys.byLesson('learner', 'course', 'lesson'),
    keys.restorePoint('learner', 'course'), keys.summary('learner', 'course'),
    keys.quiz('learner', 'course'), keys.allByLearner('learner')];
  expect(new Set(resources.map(key => JSON.stringify(key))).size).toBe(resources.length);
  resources.forEach(key => expect(key.slice(0, 2)).toEqual(keys.all));
  expect(keys.videoPosition('other', 'course', 'lesson')).not.toEqual(resources[0]);
  expect(keys.videoPosition('learner', 'other', 'lesson')).not.toEqual(resources[0]);
  expect(keys.videoPosition('learner', 'course', 'other')).not.toEqual(resources[0]);
  expect(keys.summary(null, null)).not.toEqual(keys.summary('learner', 'course'));
  expect(keys.byLearner('learner', 'course')).toEqual(['courses', 'progress', 'learner', 'course']);
  expect(coursesKeys.performance.byPreset('recent')).toEqual(['courses', 'performance', 'preset', 'recent']);
  expect(coursesKeys.performance.byPreset('')).toEqual(['courses', 'performance', 'preset']);
  expect(coursesKeys.performance.byPreset('recent', { limit: 0 })).toEqual(['courses', 'performance', 'preset', 'recent', { limit: 0 }]);
});

it('constructs disabled hooks without missing key builders or requests', async () => {
  renderHook(() => {
    useVideoProgress(null, null, null); useRestorePoint(null, null); useLessonProgress(null, null, null);
    useQuizProgress(null, null); useCourseProgressSummary(null, null); useAllCoursesProgress(null);
  }, { wrapper: Wrapper });
  await act(async () => {});
  Object.values(service).forEach(method => expect(method).not.toHaveBeenCalled());
});

it('refreshes dependent video/lesson/summary caches without invalidating another learner or course', async () => {
  const keys = coursesKeys.progress;
  const target = keys.summary('learner', 'course');
  const otherLearner = keys.summary('other', 'course');
  const otherCourse = keys.summary('learner', 'other');
  for (const key of [target, otherLearner, otherCourse]) client.setQueryData(key, { progress: 0 });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  service.saveVideoPosition.mockResolvedValue({ success: true });
  service.markVideoCompleted.mockResolvedValue({ success: true });
  const { result } = renderHook(() => useVideoProgress('learner', 'course', 'lesson'), { wrapper: Wrapper });
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  await act(async () => { await result.current.savePositionAsync({ position: 95, duration: 100 }); });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.byLesson('learner', 'course', 'lesson') });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: target });
  invalidate.mockClear();
  await act(async () => { await result.current.markCompletedAsync(); });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.videoPosition('learner', 'course', 'lesson') });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: target });
  expect(client.getQueryState(target)?.isInvalidated).toBe(true);
  expect(client.getQueryState(otherLearner)?.isInvalidated).toBe(false);
  expect(client.getQueryState(otherCourse)?.isInvalidated).toBe(false);
});

it('uses the validated quiz result course ID for summary invalidation', async () => {
  const target = coursesKeys.progress.summary('learner', 'actual-course');
  const other = coursesKeys.progress.summary('other', 'actual-course');
  client.setQueryData(target, {}); client.setQueryData(other, {});
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  service.submitQuiz.mockResolvedValue({ success: true, data: { course_id: 'actual-course' }, score: 100, passed: true });
  const { result } = renderHook(() => useQuizProgress('learner', 'quiz'), { wrapper: Wrapper });
  await act(async () => { await result.current.submitQuizAsync({ attemptNumber: 1, correctAnswers: 2, totalQuestions: 2 }); });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: coursesKeys.progress.quiz('learner', 'quiz') });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: target });
  expect(client.getQueryState(target)?.isInvalidated).toBe(true);
  expect(client.getQueryState(other)?.isInvalidated).toBe(false);
});

it('refreshes summary time totals after saving lesson time', async () => {
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  service.saveTimeSpent.mockResolvedValue({ success: true, totalTime: 30 });
  const { result } = renderHook(() => useLessonProgress('learner', 'course', 'lesson'), { wrapper: Wrapper });
  await act(async () => { await result.current.saveTimeSpentAsync(10); });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: coursesKeys.progress.summary('learner', 'course') });
});

it('puts all nine rejected mutations in the error state without success invalidations', async () => {
  const mutations = [service.saveVideoPosition, service.markVideoCompleted, service.saveRestorePoint,
    service.clearRestorePoint, service.updateLessonStatus, service.saveTimeSpent,
    service.startQuizAttempt, service.saveQuizAnswer, service.submitQuiz];
  mutations.forEach(method => method.mockResolvedValue({ success: false, error: 'Write denied' }));
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const { result } = renderHook(() => ({ video: useVideoProgress('learner', 'course', 'lesson'),
    restore: useRestorePoint('learner', 'course'), lesson: useLessonProgress('learner', 'course', 'lesson'),
    quiz: useQuizProgress('learner', 'quiz') }), { wrapper: Wrapper });
  const calls = [
    () => result.current.video.savePositionAsync({ position: 5, duration: 10 }),
    () => result.current.video.markCompletedAsync(),
    () => result.current.restore.saveRestorePointAsync({ moduleIndex: 0, lessonIndex: 0, lessonId: 'lesson' }),
    () => result.current.restore.clearRestorePointAsync(),
    () => result.current.lesson.updateStatusAsync('in_progress'),
    () => result.current.lesson.saveTimeSpentAsync(10),
    () => result.current.quiz.startQuizAsync({ courseId: 'course', lessonId: 'lesson', totalQuestions: 2 }),
    () => result.current.quiz.saveAnswerAsync({ attemptNumber: 1, questionId: 'question', answer: ['answer'] }),
    () => result.current.quiz.submitQuizAsync({ attemptNumber: 1, correctAnswers: 2, totalQuestions: 2 }),
  ];
  for (const call of calls) await act(async () => { await expect(call()).rejects.toThrow('Write denied'); });
  expect(invalidate).not.toHaveBeenCalled();
  expect(client.getMutationCache().getAll().map(mutation => mutation.state.status)).toEqual(Array(9).fill('error'));
});
