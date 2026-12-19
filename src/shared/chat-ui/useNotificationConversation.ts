import { useEffect, useRef } from 'react';

/** Select a linked conversation once it is present in the recipient's loaded list. */
export function useNotificationConversation(
  conversationId: string | null,
  conversations: ReadonlyArray<{ id: string }> | undefined,
  select: (id: string) => void,
) {
  const selectedLink = useRef<string | null>(null);
  useEffect(() => {
    if (!conversationId) { selectedLink.current = null; return; }
    if (selectedLink.current === conversationId || !conversations?.some(item => item.id === conversationId)) return;
    selectedLink.current = conversationId;
    select(conversationId);
  }, [conversationId, conversations, select]);
}
