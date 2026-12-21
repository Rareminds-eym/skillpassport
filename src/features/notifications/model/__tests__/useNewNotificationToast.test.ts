import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useNewNotificationToast } from '../useNewNotificationToast';

describe('useNewNotificationToast', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    sessionStorage.clear();
  });

  it('shows toast for an unseen unread notification on open, but not when re-opened with the same items', () => {
    const items = [
      { id: 'n-unread', read: false, created_at: '2026-12-08T10:00:00.000Z' },
      { id: 'n-read', read: true, created_at: '2026-12-08T09:00:00.000Z' },
    ];

    const firstMount = renderHook(
      ({ list, loading }) => useNewNotificationToast(list, loading, 'test-scope'),
      { initialProps: { list: items, loading: false } },
    );

    expect(firstMount.result.current.showNewNotificationToast).toBe(true);
    expect(firstMount.result.current.newNotificationIds.has('n-unread')).toBe(true);
    expect(firstMount.result.current.newNotificationIds.has('n-read')).toBe(false);
    firstMount.unmount();

    // Re-opening the panel with the exact same notifications must NOT re-trigger the toast
    const secondMount = renderHook(
      ({ list, loading }) => useNewNotificationToast(list, loading, 'test-scope'),
      { initialProps: { list: items, loading: false } },
    );

    expect(secondMount.result.current.showNewNotificationToast).toBe(false);
    expect(secondMount.result.current.newNotificationIds.size).toBe(0);
  });

  it('does not show toast when loaded notifications are already read', () => {
    const items = [{ id: 'n-1', read: true, created_at: '2026-12-08T10:00:00.000Z' }];

    const { result } = renderHook(
      ({ list, loading }) => useNewNotificationToast(list, loading, 'test-scope'),
      { initialProps: { list: items, loading: false } },
    );

    expect(result.current.showNewNotificationToast).toBe(false);
    expect(result.current.newNotificationIds.size).toBe(0);
  });

  it('still clears toast after 3s even if notifications array changes within 3s (e.g. markRead or poll)', () => {
    const initial = [{ id: 'n-1', read: true, created_at: '2026-12-08T10:00:00.000Z' }];

    const { result, rerender } = renderHook(
      ({ list, loading }) => useNewNotificationToast(list, loading, 'test-scope'),
      { initialProps: { list: initial, loading: false } },
    );

    rerender({
      list: [{ id: 'n-2', read: false, created_at: '2026-12-08T10:05:00.000Z' }, ...initial],
      loading: false,
    });
    expect(result.current.showNewNotificationToast).toBe(true);

    // Simulate markRead or poll replacing the array reference 1s later
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    rerender({
      list: [{ id: 'n-2', read: true, created_at: '2026-12-08T10:05:00.000Z' }, ...initial],
      loading: false,
    });
    expect(result.current.showNewNotificationToast).toBe(true);

    // Remaining 2s elapse -> toast and highlights must clear
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(result.current.showNewNotificationToast).toBe(false);
    expect(result.current.newNotificationIds.size).toBe(0);
  });

  it('reloads seen-id cache when scopeKey changes', () => {
    const userAItems = [{ id: 'n-a', read: false, created_at: '2026-12-08T10:00:00.000Z' }];
    const userBItems = [{ id: 'n-b', read: false, created_at: '2026-12-08T10:00:00.000Z' }];

    const { result, rerender } = renderHook(
      ({ list, scope }) => useNewNotificationToast(list, false, scope),
      { initialProps: { list: userAItems, scope: 'learner:a@example.com' } },
    );

    expect(result.current.showNewNotificationToast).toBe(true);

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(result.current.showNewNotificationToast).toBe(false);

    // Switch to user B -> must reload user B's seen cache and show toast for user B's unseen item
    rerender({ list: userBItems, scope: 'learner:b@example.com' });
    expect(result.current.showNewNotificationToast).toBe(true);
    expect(result.current.newNotificationIds.has('n-b')).toBe(true);
  });

  it('does not show toast for older unread items appended via loadMore pagination', () => {
    const initial = [{ id: 'n-new', read: true, created_at: '2026-12-08T10:00:00.000Z' }];

    const { result, rerender } = renderHook(
      ({ list }) => useNewNotificationToast(list, false, 'test-scope'),
      { initialProps: { list: initial } },
    );

    expect(result.current.showNewNotificationToast).toBe(false);

    // Older unread notification loaded by "Load more"
    rerender({
      list: [...initial, { id: 'n-old-unread', read: false, created_at: '2026-12-08T08:00:00.000Z' }],
    });

    expect(result.current.showNewNotificationToast).toBe(false);
    expect(result.current.newNotificationIds.size).toBe(0);
  });
});
