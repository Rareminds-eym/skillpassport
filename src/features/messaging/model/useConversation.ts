/**
 * useConversation - Backward compatibility wrapper
 * 
 * This hook provides backward compatibility for components that used the old
 * useConversation API. It wraps the new useMessages hook and provides the
 * same interface as before.
 * 
 * @deprecated Use useMessages directly for new code
 */

import { useEffect, useRef, useState } from 'react';
import { getLogger } from '@/shared/config/logging';
import { useMessages } from './useMessages';
import { MessageService } from '@/shared/api/messageService';
import type { Conversation } from '../api/types';

const logger = getLogger('UseConversation');

interface UseConversationReturn {
    conversation: Conversation | null;
    isLoading: boolean;
    error: Error | null;
    markAsRead: () => Promise<void>;
}

/**
 * Get or create a conversation between two users
 * 
 * @param userId1 - First user ID
 * @param userId2 - Second user ID
 * @param applicationId - Optional application ID
 * @param opportunityId - Optional opportunity ID
 * @param subject - Optional subject
 * @param enabled - Whether to enable the query
 * @returns Conversation data and operations
 */
export function useConversation(
    userId1: string,
    userId2: string,
    applicationId?: string | number,
    opportunityId?: string | number,
    subject?: string,
    enabled: boolean = true,
    currentUserId?: string,
    currentUserType?: 'learner' | 'recruiter',
): UseConversationReturn {
    // Identity of the person actually viewing, supplied by the caller. This wrapper
    // used to always assume the current user was the first user (a learner), which
    // broke the recruiter flow: conversations were fetched for the candidate, not the
    // recruiter, so the recruiter's conversation was never found and auto-create looped
    // forever (BUG-160). Fall back to the old assumption only when a caller does not
    // pass the current user, so existing callers keep working.
    const viewerId = currentUserId ?? userId1;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const viewerRole: any = currentUserType ?? 'learner';

    const {
        conversations,
        isLoadingConversations,
        conversationsError,
        markAsRead: markConversationAsRead,
    } = useMessages({
        userId: viewerId,
        userRole: viewerRole,
        enabled,
    });

    // Find the existing conversation for this pair. userId1 is the learner and userId2
    // the recruiter by caller convention; the match is order-agnostic.
    const existingConversation = conversations.find(
        (conv) =>
            (conv.learner_id === userId1 && conv.recruiter_id === userId2) ||
            (conv.learner_id === userId2 && conv.recruiter_id === userId1) ||
            (conv.learner_id === userId1 && conv.educator_id === userId2) ||
            (conv.educator_id === userId1 && conv.learner_id === userId2)
    ) || null;

    // Holds a conversation created during this open, used until the list refetch
    // includes it so the panel opens immediately.
    const [createdConversation, setCreatedConversation] = useState<Conversation | null>(null);
    const [isCreating, setIsCreating] = useState(false);
    const [createError, setCreateError] = useState<Error | null>(null);
    // Guard so auto-create runs at most once per open and can never loop the modal
    // into a permanent loading state (BUG-160).
    const hasAttemptedCreateRef = useRef(false);

    const conversation = existingConversation ?? createdConversation;

    // Reset the one-shot guard and any created/error state whenever the modal
    // (re)opens or the pair changes.
    useEffect(() => {
        hasAttemptedCreateRef.current = false;
        setCreatedConversation(null);
        setCreateError(null);
    }, [enabled, userId1, userId2]);

    // Create the conversation once if none exists. Always pass (learner, recruiter)
    // = (userId1, userId2) so the backend stores the correct columns, whoever is viewing.
    useEffect(() => {
        if (enabled && !conversation && !isLoadingConversations && !isCreating && !hasAttemptedCreateRef.current) {
            hasAttemptedCreateRef.current = true;
            setIsCreating(true);
            MessageService.getOrCreateConversation(userId1, userId2, applicationId, opportunityId, subject)
                .then((conv) => { if (conv) setCreatedConversation(conv); })
                .catch((error) => {
                    const errorMessage = error?.message || error?.error_description || String(error) || 'Unknown error';
                    const err = new Error(errorMessage);
                    logger.error('Failed to create conversation', err);
                    setCreateError(err);
                })
                .finally(() => setIsCreating(false));
        }
    }, [
        enabled,
        conversation,
        isLoadingConversations,
        isCreating,
        userId1,
        userId2,
        applicationId,
        opportunityId,
        subject,
    ]);

    const markAsRead = async () => {
        if (conversation) {
            await markConversationAsRead(conversation.id);
        }
    };

    return {
        conversation,
        isLoading: isLoadingConversations || isCreating,
        error: conversationsError ?? createError,
        markAsRead,
    };
}
