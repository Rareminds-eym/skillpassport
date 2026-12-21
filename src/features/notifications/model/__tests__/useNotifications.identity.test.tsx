import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), subscribe: vi.fn() }));
vi.mock('@/shared/api/apiClient', () => ({ apiGet: mocks.get, apiPost: mocks.post }));
vi.mock('@/shared/api/wsRealtimeClient', () => ({ getWSClient: () => ({ subscribe: mocks.subscribe }) }));
import { useNotifications } from '../useNotifications';
import { StrictMode, type PropsWithChildren } from 'react';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { resolve, reject, promise };
}
const row = (id: string) => ({ id, recipient_id: 'actor', title: id, message: id, type: 'system_alert', read: false, created_at: id });
const response = (id: string) => ({ data: { notifications: [row(id)] } });
beforeEach(() => {
  vi.useRealTimers();
  mocks.get.mockReset().mockResolvedValue(response('initial'));
  mocks.post.mockReset().mockImplementation(async (_path: string, body: { identifiers?: string[] }) => ({ data: { resolved: body.identifiers ? { [body.identifiers[0]]: body.identifiers[0] } : {} } }));
  mocks.subscribe.mockReset().mockReturnValue(vi.fn());
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('notification account lifetimes', () => {
  it('ignores an obsolete identity resolution and does not subscribe or fetch for it', async () => {
    const pending = deferred<unknown>();
    mocks.post.mockReturnValueOnce(pending.promise);
    const hook = renderHook(({ id }) => useNotifications(id), { initialProps: { id: 'old@example.invalid' } });
    hook.rerender({ id: 'current@example.invalid' });
    await waitFor(() => expect(hook.result.current.items[0]?.id).toBe('initial'));
    await act(async () => pending.resolve({ data: { resolved: { 'old@example.invalid': 'old' } } }));
    expect(mocks.subscribe).toHaveBeenCalledTimes(1);
    expect(mocks.subscribe.mock.calls[0][1].filter).toBe('recipient_id=eq.current@example.invalid');
    expect(mocks.get).toHaveBeenCalledTimes(1);
  });
  it('clears old items immediately and rejects the old fetch after account change', async () => {
    const pending = deferred<unknown>();
    mocks.get.mockReturnValueOnce(pending.promise).mockResolvedValue(response('current'));
    const hook = renderHook(({ id }) => useNotifications(id), { initialProps: { id: 'old' } });
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(1));
    hook.rerender({ id: 'current' });
    expect(hook.result.current.items).toEqual([]);
    await waitFor(() => expect(hook.result.current.items[0]?.id).toBe('current'));
    await act(async () => pending.resolve(response('old')));
    expect(hook.result.current.items.map(item => item.id)).toEqual(['current']);
  });
  it('clears loaded items on logout and ignores late realtime and mutation callbacks', async () => {
    const pending = deferred<unknown>();
    const hook = renderHook(({ id }: { id: string | null }) => useNotifications(id), { initialProps: { id: 'old' as string | null } });
    await waitFor(() => expect(hook.result.current.unreadCount).toBe(1));
    const listener = mocks.subscribe.mock.calls[0][2];
    mocks.post.mockReturnValueOnce(pending.promise);
    const operation = hook.result.current.markAllRead();
    hook.rerender({ id: null });
    act(() => listener({ type: 'change', event: 'INSERT', payload: row('late') }));
    await act(async () => { pending.resolve({}); await operation; });
    expect(hook.result.current.items).toEqual([]);
    expect(hook.result.current.unreadCount).toBe(0);
    expect(hook.result.current.hasMore).toBe(false);
    expect(hook.result.current.connectionStatus).toBe('disconnected');
    expect(mocks.subscribe.mock.results[0].value).toHaveBeenCalledTimes(1);
  });
  it('reports identity resolution errors without fetching or an unhandled rejection', async () => {
    mocks.post.mockRejectedValueOnce(new Error('Synthetic identity failure'));
    const hook = renderHook(() => useNotifications('actor'));
    await waitFor(() => expect(hook.result.current.error).toBe('Synthetic identity failure'));
    expect(hook.result.current.loading).toBe(false);
    expect(mocks.get).not.toHaveBeenCalled();
  });
  it('preserves refresh, pagination and successful read/delete operations for the current identity', async () => {
    mocks.get.mockResolvedValueOnce({ data: { notifications: Array.from({ length: 20 }, (_, i) => row(String(i))) } }).mockResolvedValueOnce(response('more')).mockResolvedValueOnce(response('refreshed'));
    const hook = renderHook(() => useNotifications('actor'));
    await waitFor(() => expect(hook.result.current.hasMore).toBe(true));
    await act(async () => hook.result.current.loadMore());
    expect(mocks.get.mock.calls[1][0]).toContain('before=19');
    await act(async () => hook.result.current.refresh());
    expect(hook.result.current.items.map(item => item.id)).toEqual(['refreshed']);
    await act(async () => hook.result.current.markRead('refreshed'));
    expect(hook.result.current.unreadCount).toBe(0);
    await act(async () => hook.result.current.remove('refreshed'));
    expect(hook.result.current.items).toEqual([]);
  });
  it('ignores pending refreshes after unmount', async () => {
    const pending = deferred<unknown>();
    const hook = renderHook(() => useNotifications('actor'));
    await waitFor(() => expect(hook.result.current.items.length).toBe(1));
    mocks.get.mockReturnValueOnce(pending.promise);
    const operation = hook.result.current.refresh();
    hook.unmount();
    await act(async () => { pending.resolve(response('late')); await operation; });
    expect(mocks.subscribe.mock.results[0].value).toHaveBeenCalledTimes(1);
  });
  it('does not let a pending poll restore the previous account items', async () => {
    vi.useFakeTimers();
    const pending = deferred<unknown>();
    const hook = renderHook(({ id }) => useNotifications(id), { initialProps: { id: 'old' } });
    await act(async () => {});
    expect(hook.result.current.items[0]?.id).toBe('initial');
    mocks.get.mockReturnValueOnce(pending.promise).mockResolvedValue(response('current'));
    await act(async () => { vi.advanceTimersByTime(30000); });
    hook.rerender({ id: 'current' });
    await act(async () => {});
    await act(async () => pending.resolve(response('old-poll')));
    expect(hook.result.current.items.map(item => item.id)).toEqual(['current']);
  });
  it('keeps only the active subscription during React strict effect replay', async () => {
    const hook = renderHook(() => useNotifications('actor'), {
      wrapper: ({ children }: PropsWithChildren) => <StrictMode>{children}</StrictMode>,
    });
    await waitFor(() => expect(hook.result.current.items.length).toBe(1));
    expect(mocks.subscribe).toHaveBeenCalledTimes(1);
  });
});


describe('notification ordering within the same account', () => {
  it.each(['read', 'delete'])('does not let an old poll undo a completed %s', async operation => {
    vi.useFakeTimers();
    const pending = deferred<unknown>();
    const hook = renderHook(() => useNotifications('actor'));
    await act(async () => {});
    mocks.get.mockReturnValueOnce(pending.promise);
    await act(async () => { vi.advanceTimersByTime(30000); });
    await act(async () => operation === 'read' ? hook.result.current.markRead('initial') : hook.result.current.remove('initial'));
    await act(async () => pending.resolve(response('initial')));
    if (operation === 'read') expect(hook.result.current.unreadCount).toBe(0);
    else expect(hook.result.current.items).toEqual([]);
  });
  it('invalidates an older refresh when a mutation completes', async () => {
    const pending = deferred<unknown>();
    const hook = renderHook(() => useNotifications('actor'));
    await waitFor(() => expect(hook.result.current.items.length).toBe(1));
    mocks.get.mockReturnValueOnce(pending.promise);
    const refresh = hook.result.current.refresh();
    await act(async () => hook.result.current.markAllRead());
    await act(async () => { pending.resolve(response('initial')); await refresh; });
    expect(hook.result.current.unreadCount).toBe(0);
  });
  it('surfaces failed mutations without an optimistic success state', async () => {
    const hook = renderHook(() => useNotifications('actor'));
    await waitFor(() => expect(hook.result.current.items.length).toBe(1));
    mocks.post.mockRejectedValueOnce(new Error('Synthetic write failure'));
    await expect(hook.result.current.remove('initial')).rejects.toThrow('Synthetic write failure');
    expect(hook.result.current.items.map(item => item.id)).toEqual(['initial']);
  });
});
