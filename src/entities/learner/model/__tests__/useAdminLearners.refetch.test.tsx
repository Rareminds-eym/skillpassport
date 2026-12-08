import {beforeEach, expect, it, vi} from 'vitest';
import {act, renderHook, waitFor} from '@testing-library/react';
const f = vi.hoisted(() => ({post: vi.fn(), warn: vi.fn(), user: {id: 'qa-school-owner', role: 'school_admin', schoolId: 'qa-school'}}));
vi.mock('@/shared/api/apiClient', () => ({apiPost: f.post}));
vi.mock('@/shared/model/authStore', () => ({useAuthStore: {getState: () => ({user: f.user})}}));
vi.mock('@/shared/config/logging', () => ({getLogger: () => ({info: vi.fn(), warn: f.warn, error: vi.fn(), debug: vi.fn()})}));
import {useAdminLearners} from '../useAdminLearners';

let rows: Array<{id: string; name: string; email: string}>;
beforeEach(() => {
  vi.clearAllMocks();
  rows = [{id: 'old', name: 'Old learner', email: 'old@example.test'}];
  f.post.mockImplementation(async (_path, input) => ({data: input.action === 'fetch-learner-count' ? {count: rows.length} : rows}));
});

it('refetches in the background without the loading state and returns the new rows', async () => {
  const {result} = renderHook(() => useAdminLearners({loadAll: true}));
  await waitFor(() => expect(result.current.learners).toHaveLength(1));
  const loadingStates: boolean[] = [];
  rows = [...rows, {id: 'new', name: 'Imported learner', email: 'new@example.test'}];

  let returned: Array<{email?: string}> | undefined;
  await act(async () => {
    const pending = result.current.refetch({background: true});
    loadingStates.push(result.current.loading);
    returned = await pending;
  });

  expect(loadingStates).toEqual([false]);
  expect(returned?.map((row) => row.email)).toEqual(['old@example.test', 'new@example.test']);
  expect(result.current.learners).toHaveLength(2);
  expect(result.current.totalCount).toBe(2);
});

it('keeps the current list and shows no error when a background refetch fails', async () => {
  const {result} = renderHook(() => useAdminLearners({loadAll: true}));
  await waitFor(() => expect(result.current.learners).toHaveLength(1));
  f.post.mockRejectedValue(new Error('sync in progress'));

  let returned: unknown = 'not called';
  await act(async () => { returned = await result.current.refetch({background: true}); });

  expect(returned).toBeUndefined();
  expect(result.current.learners).toHaveLength(1);
  expect(result.current.error).toBeNull();
  expect(f.warn).toHaveBeenCalledWith('Background learner list refresh failed', {error: 'sync in progress'});
});
