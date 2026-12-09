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

  it('shows toast when a new unread notification arrives after initial load and clears after 3s', () => {
    const initial = [{ id: 'n-1', read: true, created_at: '2026-12-08T10:00:00.000Z' }];

    const { result, rerender } = renderHook(
      ({ list, loading }) => useNewNotificationToast(list, loading, 'test-scope'),
      { initialProps: { list: initial, loading: false } },
    );

    expect(result.current.showNewNotificationToast).toBe(false);

    rerender({
      list: [{ id: 'n-2', read: false, created_at: '2026-12-08T10:05:00.000Z' }, ...initial],
      loading: false,
    });

    expect(result.current.showNewNotificationToast).toBe(true);
    expect(result.current.newNotificationIds.has('n-2')).toBe(true);

    act(() => {
      vi.advanceTimersByTime(3000);
    });

    expect(result.current.showNewNotificationToast).toBe(false);
    expect(result.current.newNotificationIds.size).toBe(0);
  });
});
