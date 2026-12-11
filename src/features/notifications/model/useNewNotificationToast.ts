import { useEffect, useRef, useState } from 'react';

interface NotificationLike {
  id: string;
  read?: boolean;
  created_at?: string;
}

interface StoredSeenState {
  ids: string[];
  newestMs: number;
}

interface ScopeCache {
  scopeKey: string;
  ids: Set<string>;
  newestMs: number;
}

const STORAGE_PREFIX = 'sp:notif-seen:';

function readSeenState(storageKey: string): { ids: Set<string>; newestMs: number } {
  try {
    const raw = sessionStorage.getItem(`${STORAGE_PREFIX}${storageKey}`);
    if (!raw) return { ids: new Set(), newestMs: 0 };
    const parsed = JSON.parse(raw) as Partial<StoredSeenState> | string[];
    if (Array.isArray(parsed)) {
      return {
        ids: new Set(parsed.filter((x): x is string => typeof x === 'string')),
        newestMs: 0,
      };
    }
    return {
      ids: Array.isArray(parsed?.ids)
        ? new Set(parsed.ids.filter((x): x is string => typeof x === 'string'))
        : new Set(),
      newestMs: typeof parsed?.newestMs === 'number' && Number.isFinite(parsed.newestMs)
        ? parsed.newestMs
        : 0,
    };
  } catch {
    return { ids: new Set(), newestMs: 0 };
  }
}

function writeSeenState(storageKey: string, ids: Set<string>, newestMs: number): void {
  try {
    // Cap stored IDs to avoid unbounded growth in long sessions
    const payload: StoredSeenState = {
      ids: [...ids].slice(-200),
      newestMs,
    };
    sessionStorage.setItem(`${STORAGE_PREFIX}${storageKey}`, JSON.stringify(payload));
  } catch {
    // Ignore storage quota/availability errors
  }
}

/**
 * Tracks genuinely unseen unread notifications across panel open/close cycles,
 * scope changes, and real-time updates, without triggering false toasts on
 * re-opens or "Load more" pagination.
 */
export function useNewNotificationToast<T extends NotificationLike>(
  notifications: T[],
  loading: boolean,
  scopeKey = 'default',
) {
  const [newNotificationIds, setNewNotificationIds] = useState<Set<string>>(new Set());
  const [showNewNotificationToast, setShowNewNotificationToast] = useState(false);
  const scopeCacheRef = useRef<ScopeCache | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Only clear the hide timer on unmount so subsequent updates to `notifications`
  // (polling, markRead, websocket updates) never cancel an active 3s countdown.
  useEffect(() => {
    return () => {
      if (hideTimerRef.current) {
        clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!scopeCacheRef.current || scopeCacheRef.current.scopeKey !== scopeKey) {
      const stored = readSeenState(scopeKey);
      scopeCacheRef.current = {
        scopeKey,
        ids: stored.ids,
        newestMs: stored.newestMs,
      };
    }

    if (loading || notifications.length === 0) return;

    const cache = scopeCacheRef.current;
    const prevNewestMs = cache.newestMs;

    const unseenUnreadIds = notifications
      .filter((n) => {
        if (cache.ids.has(n.id) || n.read) return false;
        // Skip older unread notifications loaded via "Load more" pagination
        if (prevNewestMs > 0 && n.created_at) {
          const ms = Date.parse(n.created_at);
          if (Number.isFinite(ms) && ms < prevNewestMs) return false;
        }
        return true;
      })
      .map((n) => n.id);

    let changed = false;
    for (const n of notifications) {
      if (!cache.ids.has(n.id)) {
        cache.ids.add(n.id);
        changed = true;
      }
      if (n.created_at) {
        const ms = Date.parse(n.created_at);
        if (Number.isFinite(ms) && ms > cache.newestMs) {
          cache.newestMs = ms;
          changed = true;
        }
      }
    }

    if (changed) {
      writeSeenState(scopeKey, cache.ids, cache.newestMs);
    }

    if (unseenUnreadIds.length > 0) {
      setNewNotificationIds(new Set(unseenUnreadIds));
      setShowNewNotificationToast(true);

      if (hideTimerRef.current) {
        clearTimeout(hideTimerRef.current);
      }
      hideTimerRef.current = setTimeout(() => {
        setShowNewNotificationToast(false);
        setNewNotificationIds(new Set());
        hideTimerRef.current = null;
      }, 3000);
    }
  }, [notifications, loading, scopeKey]);

  return { newNotificationIds, showNewNotificationToast };
}
