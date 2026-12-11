import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { apiError } from './response';

const learnerReference = z.string().uuid();
const learnerIdentity = z.object({ id: learnerReference });

/** Resolve a client reference only against the authenticated actor's learner. */
export async function courseProgressOwner(
  db: SupabaseClient, actorId: string, reference: unknown, request: Request,
): Promise<string | Response> {
  if (!learnerReference.safeParse(reference).success) {
    return apiError(400, 'VALIDATION_ERROR', 'A valid learnerId is required', request);
  }
  if (!learnerReference.safeParse(actorId).success) {
    return apiError(403, 'FORBIDDEN', 'Learner ownership required', request);
  }
  try {
    const result = await db.from('learners').select('id').eq('user_id', actorId)
      .not('is_deleted', 'is', true).maybeSingle();
    if (result.error) return apiError(503, 'UNAVAILABLE', 'Learner ownership unavailable', request);
    if (!result.data) return apiError(403, 'FORBIDDEN', 'Learner ownership required', request);
    const learner = learnerIdentity.safeParse(result.data);
    if (!learner.success) return apiError(503, 'UNAVAILABLE', 'Learner ownership unavailable', request);
    // Browser callers use the SSO subject; persisted progress uses learners.id.
    // Both references must identify this one verified owner, never another row.
    if (reference !== actorId && reference !== learner.data.id) {
      return apiError(403, 'FORBIDDEN', 'Only your own course progress may be accessed', request);
    }
    return learner.data.id;
  } catch {
    return apiError(503, 'UNAVAILABLE', 'Learner ownership unavailable', request);
  }
}
