import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

/** Select an accessible linked conversation once per navigation, not per refresh. */
export function useNotificationConversation(
  conversationId: string | null,
  conversations: ReadonlyArray<{ id: string }> | undefined,
  select: (id: string) => void,
) {
  const { key: navigationKey } = useLocation();
  const selectedLink = useRef<{ id: string; navigationKey: string } | null>(null);
  useEffect(() => {
    if (!conversationId) { selectedLink.current = null; return; }
    if ((selectedLink.current?.id === conversationId && selectedLink.current.navigationKey === navigationKey) ||
        !conversations?.some(item => item.id === conversationId)) return;
    selectedLink.current = { id: conversationId, navigationKey };
    select(conversationId);
  }, [conversationId, conversations, select, navigationKey]);
}
