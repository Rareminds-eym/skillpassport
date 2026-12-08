import { useEffect, useRef, useState } from 'react';

interface NotificationLike {
  id: string;
  read?: boolean;
  created_at?: string;
}

const STORAGE_PREFIX = 'sp:notif-seen:';

function readSeenIds(storageKey: string): Set<string> {
  try {
    const raw = sessionStorage.getItem(`${STORAGE_PREFIX}${storageKey}`);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter((x): x is string => typeof x === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

function writeSeenIds(storageKey: string, ids: Set<string>): void {
  try {
    // Cap stored IDs to avoid unbounded growth in long sessions
    const recent = [...ids].slice(-200);
    sessionStorage.setItem(`${STORAGE_PREFIX}${storageKey}`, JSON.stringify(recent));
  } catch {
    // Ignore storage quota/availability errors
  }
}

/**
 * Tracks genuinely unseen unread notifications across panel open/close cycles
 * and real-time updates, without triggering false toasts on re-opens or pagination.
 */
export function useNewNotificationToast<T extends NotificationLike>(
  notifications: T[],
  loading: boolean,
  scopeKey = 'default',
) {
  const [newNotificationIds, setNewNotificationIds] = useState<Set<string>>(new Set());
  const [showNewNotificationToast, setShowNewNotificationToast] = useState(false);
  const inMemorySeenRef = useRef<Set<string> | null>(null);

  useEffect(() => {
    if (loading || notifications.length === 0) return;

    if (!inMemorySeenRef.current) {
      inMemorySeenRef.current = readSeenIds(scopeKey);
    }

    const seenIds = inMemorySeenRef.current;
    const unseenUnreadIds = notifications
      .filter((n) => !seenIds.has(n.id) && !n.read)
      .map((n) => n.id);

    // Mark all currently loaded notifications as seen so re-opening the panel
    // or loading older pages will not re-trigger the toast.
    let changed = false;
    for (const n of notifications) {
      if (!seenIds.has(n.id)) {
        seenIds.add(n.id);
        changed = true;
      }
    }
    if (changed) {
      writeSeenIds(scopeKey, seenIds);
    }

    if (unseenUnreadIds.length > 0) {
      setNewNotificationIds(new Set(unseenUnreadIds));
      setShowNewNotificationToast(true);

      const t1 = setTimeout(() => setShowNewNotificationToast(false), 3000);
      const t2 = setTimeout(() => setNewNotificationIds(new Set()), 3000);

      return () => {
        clearTimeout(t1);
        clearTimeout(t2);
      };
    }
  }, [notifications, loading, scopeKey]);

  return { newNotificationIds, showNewNotificationToast };
}
