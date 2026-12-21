import type { SupabaseClient } from '@supabase/supabase-js';

const denied = () => Object.assign(new Error('Message context does not belong to this conversation'), { code: '42501' });

/** Persist only the related records already bound to the authorized conversation. */
export async function resolveMessageContext(db: SupabaseClient, conversation: {
  application_id?: number | null; opportunity_id?: number | null; class_id?: string | null; subject?: string | null;
}, supplied: { applicationId?: unknown; opportunityId?: unknown; classId?: unknown; subject?: unknown }) {
  const relatedId = async (table: string, stored: number | null | undefined, claimed: unknown) => {
    if (claimed == null) return stored ?? undefined;
    if (stored == null) throw denied();
    if ((typeof claimed === 'number' && Number.isSafeInteger(claimed)) ||
        (typeof claimed === 'string' && /^\d+$/.test(claimed))) {
      if (Number(claimed) !== stored) throw denied();
    } else if (typeof claimed === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(claimed)) {
      const { data, error } = await db.from(table).select('id_old')
        .eq('id', claimed).eq('id_old', stored).maybeSingle();
      if (error) throw error;
      if (!data) throw denied();
    } else {
      throw denied();
    }
    return stored;
  };
  if (supplied.classId != null && supplied.classId !== conversation.class_id) throw denied();
  let subject = conversation.subject?.trim() || undefined;
  if (!subject && supplied.subject != null) {
    if (typeof supplied.subject !== 'string') {
      throw Object.assign(new Error('Message subject must be text'), { code: '22P02' });
    }
    subject = supplied.subject.trim() || undefined;
  }
  return {
    applicationId: await relatedId('applied_jobs', conversation.application_id, supplied.applicationId),
    opportunityId: await relatedId('opportunities', conversation.opportunity_id, supplied.opportunityId),
    classId: conversation.class_id ?? undefined,
    subject,
  };
}
