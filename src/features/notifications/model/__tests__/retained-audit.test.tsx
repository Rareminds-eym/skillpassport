import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), subscribe: vi.fn() }));
vi.mock('@/shared/api/apiClient', () => ({ apiGet: mocks.get, apiPost: mocks.post }));
vi.mock('@/shared/api/wsRealtimeClient', () => ({ getWSClient: () => ({ subscribe: mocks.subscribe }) }));
import { useNotifications } from '../useNotifications';
const row = (id: string, read = false) => ({ id, recipient_id: 'audit-actor', read, created_at: id });
function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise(value => { resolve = value; });
  return { promise, resolve };
}
beforeEach(() => {
  mocks.get.mockReset();
  mocks.post.mockReset().mockResolvedValue({ data: { resolved: { 'audit-actor': 'audit-actor' } } });
  mocks.subscribe.mockReset().mockReturnValue(vi.fn());
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it.each(['INSERT', 'UPDATE', 'DELETE'])('preserves initial history and concurrent realtime %s', async event => {
  const pending = deferred();
  mocks.get.mockReturnValue(pending.promise);
  const hook = renderHook(() => useNotifications('audit-actor'));
  await waitFor(() => expect(mocks.subscribe).toHaveBeenCalledTimes(1));
  const live = row(event === 'INSERT' ? 'live' : 'history', true);
  act(() => mocks.subscribe.mock.calls[0][2]({ type: 'change', event, payload: live }));
  await act(async () => pending.resolve({ data: { notifications: [row('history'), row('older')] } }));
  expect(hook.result.current.loading).toBe(false);
  expect(hook.result.current.items.map(item => item.id)).toEqual(event === 'INSERT'
    ? ['live', 'history', 'older'] : event === 'UPDATE' ? ['history', 'older'] : ['older']);
  if (event === 'UPDATE') expect(hook.result.current.items[0].read).toBe(true);
  expect(mocks.get).toHaveBeenCalledTimes(1);
});

it('loads the initial snapshot without realtime events', async () => {
  mocks.get.mockResolvedValue({ data: { notifications: [row('history')] } });
  const hook = renderHook(() => useNotifications('audit-actor'));
  await waitFor(() => expect(hook.result.current.items.map(item => item.id)).toEqual(['history']));
});

it.each(['INSERT', 'UPDATE', 'DELETE'])('preserves pagination and concurrent realtime %s', async event => {
  const firstPage = Array.from({ length: 20 }, (_, i) => row(String(i)));
  mocks.get.mockResolvedValueOnce({ data: { notifications: firstPage } });
  const hook = renderHook(() => useNotifications('audit-actor'));
  await waitFor(() => expect(hook.result.current.hasMore).toBe(true));
  const pending = deferred();
  mocks.get.mockReturnValueOnce(pending.promise);
  let operation!: Promise<void>;
  act(() => { operation = hook.result.current.loadMore(); });
  expect(mocks.get.mock.calls[1][0]).toContain('before=19');
  act(() => mocks.subscribe.mock.calls[0][2]({ type: 'change', event, payload: row(event === 'INSERT' ? 'live' : 'page', true) }));
  await act(async () => { pending.resolve({ data: { notifications: [row('page'), row('last')] } }); await operation; });
  const expected = event === 'INSERT' ? ['live', ...firstPage.map(item => item.id), 'page', 'last']
    : [...firstPage.map(item => item.id), ...(event === 'UPDATE' ? ['page'] : []), 'last'];
  expect(hook.result.current.items.map(item => item.id)).toEqual(expected);
  if (event === 'UPDATE') expect(hook.result.current.items.find(item => item.id === 'page')?.read).toBe(true);
  expect(hook.result.current.hasMore).toBe(false);
});

it('preserves history when a realtime change arrives during polling', async () => {
  vi.useFakeTimers();
  mocks.get.mockResolvedValueOnce({ data: { notifications: [row('history')] } });
  const hook = renderHook(() => useNotifications('audit-actor'));
  await act(async () => {});
  const pending = deferred();
  mocks.get.mockReturnValueOnce(pending.promise);
  await act(async () => { vi.advanceTimersByTime(30000); });
  act(() => mocks.subscribe.mock.calls[0][2]({ type: 'change', event: 'UPDATE', payload: row('history', true) }));
  await act(async () => pending.resolve({ data: { notifications: [row('history'), row('older')] } }));
  expect(hook.result.current.items.map(item => item.id)).toEqual(['history', 'older']);
  expect(hook.result.current.items[0].read).toBe(true);
});

it('rejects an older poll after a newer explicit refresh', async () => {
  vi.useFakeTimers();
  mocks.get.mockResolvedValueOnce({ data: { notifications: [row('history')] } });
  const hook = renderHook(() => useNotifications('audit-actor'));
  await act(async () => {});
  const olderPoll = deferred();
  mocks.get.mockReturnValueOnce(olderPoll.promise);
  await act(async () => { vi.advanceTimersByTime(30000); });
  mocks.get.mockResolvedValueOnce({ data: { notifications: [row('history', true)] } });
  await act(async () => { await hook.result.current.refresh(); });
  expect(hook.result.current.items[0].read).toBe(true);
  await act(async () => olderPoll.resolve({ data: { notifications: [row('history')] } }));
  expect(hook.result.current.items[0].read).toBe(true);
  expect(mocks.get).toHaveBeenCalledTimes(3);
});

it('rejects an older poll after a newer poll', async () => {
  vi.useFakeTimers();
  mocks.get.mockResolvedValueOnce({ data: { notifications: [row('history')] } });
  const hook = renderHook(() => useNotifications('audit-actor'));
  await act(async () => {});
  const olderPoll = deferred();
  mocks.get.mockReturnValueOnce(olderPoll.promise);
  await act(async () => { vi.advanceTimersByTime(30000); });
  mocks.get.mockResolvedValueOnce({ data: { notifications: [row('history', true)] } });
  await act(async () => { vi.advanceTimersByTime(30000); });
  expect(hook.result.current.items[0].read).toBe(true);
  await act(async () => olderPoll.resolve({ data: { notifications: [row('history')] } }));
  expect(hook.result.current.items[0].read).toBe(true);
  expect(mocks.get).toHaveBeenCalledTimes(3);
});

it('keeps polling from replacing a pending initial snapshot and its cursor', async () => {
  vi.useFakeTimers();
  const pending = deferred();
  mocks.get.mockReturnValueOnce(pending.promise);
  const hook = renderHook(() => useNotifications('audit-actor'));
  await act(async () => {});
  await act(async () => { vi.advanceTimersByTime(30000); });
  expect(mocks.get).toHaveBeenCalledTimes(1);
  expect(hook.result.current.loading).toBe(true);
  const firstPage = Array.from({ length: 20 }, (_, i) => row(String(i)));
  await act(async () => pending.resolve({ data: { notifications: firstPage } }));
  expect(hook.result.current.items.map(item => item.id)).toEqual(firstPage.map(item => item.id));
  expect(hook.result.current.hasMore).toBe(true);
  mocks.get.mockResolvedValueOnce({ data: { notifications: [row('page')] } });
  await act(async () => { await hook.result.current.loadMore(); });
  expect(mocks.get.mock.calls[1][0]).toContain('before=19');
  expect(hook.result.current.items[firstPage.length]?.id).toBe('page');
});

it.each(['refresh', 'loadMore'] as const)('preserves a pending %s while polling resumes after settlement', async operation => {
  vi.useFakeTimers();
  const firstPage = Array.from({ length: 20 }, (_, i) => row(String(i)));
  mocks.get.mockResolvedValueOnce({ data: { notifications: firstPage } });
  const hook = renderHook(() => useNotifications('audit-actor'));
  await act(async () => {});
  const pending = deferred();
  mocks.get.mockReturnValueOnce(pending.promise);
  let request!: Promise<void>;
  act(() => { request = hook.result.current[operation](); });
  await act(async () => { vi.advanceTimersByTime(30000); });
  expect(mocks.get).toHaveBeenCalledTimes(2);
  await act(async () => { pending.resolve({ data: { notifications: [row('page')] } }); await request; });
  expect(hook.result.current.items.map(item => item.id)).toEqual(operation === 'refresh'
    ? ['page'] : [...firstPage.map(item => item.id), 'page']);
  expect(hook.result.current.loading).toBe(false);
  expect(hook.result.current.hasMore).toBe(false);
  mocks.get.mockResolvedValueOnce({ data: { notifications: [row('page', true)] } });
  await act(async () => { vi.advanceTimersByTime(30000); });
  expect(mocks.get).toHaveBeenCalledTimes(3);
  expect(hook.result.current.items[0].read).toBe(true);
  expect(hook.result.current.items).toHaveLength(operation === 'refresh' ? 1 : 21);
});
