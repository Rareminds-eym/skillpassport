// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';

const post = vi.hoisted(() => vi.fn());
vi.mock('@/shared/api/apiClient', () => ({ apiPost: post }));
vi.mock('@/shared/config/logging', () => ({ getLogger: () => ({ error: vi.fn() }) }));
vi.mock('@/shared/model/authStore', () => ({ useAuthStore: { getState: vi.fn() } }));
vi.mock('./assignmentsService', () => ({}));
vi.mock('./analyticsService', () => ({}));
vi.mock('@/features/educator/api/coursesService', () => ({}));
vi.mock('./dashboardApi', () => ({}));
vi.mock('./mentorNotes', () => ({}));
vi.mock('./mockApi', () => ({}));
vi.mock('./educatorProfile', () => ({}));
vi.mock('./lessonPlanService', () => ({}));
vi.mock('./teacherService', () => ({}));

import * as api from './index';
import { getCurrentEducatorId } from './educatorService';
import { getCurrentEducatorId as lessonPlanIdentity } from './lessonPlansService';

afterEach(() => post.mockReset());

it('exposes both identity contracts without merging their actions or response shapes', async () => {
  expect(api.getCurrentEducatorId).toBe(getCurrentEducatorId);
  expect(api.getCurrentLessonPlanEducatorId).toBe(lessonPlanIdentity);
  expect(api.getCurrentEducatorId).not.toBe(api.getCurrentLessonPlanEducatorId);
  post.mockResolvedValueOnce({ data: { id: 'profile_fixture' } });
  post.mockResolvedValueOnce({ data: 'lesson_fixture' });
  await expect(api.getCurrentEducatorId()).resolves.toBe('profile_fixture');
  await expect(api.getCurrentLessonPlanEducatorId()).resolves.toBe('lesson_fixture');
  expect(post.mock.calls).toEqual([
    ['/educator-copilot/actions', { action: 'getCurrentEducator' }],
    ['/educator-copilot/actions', { action: 'getCurrentEducatorId' }],
  ]);
});
