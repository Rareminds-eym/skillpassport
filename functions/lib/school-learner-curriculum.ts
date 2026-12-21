import type { SupabaseClient } from '@supabase/supabase-js';

export async function schoolLearnerClass(db: SupabaseClient, actorId: string) {
  const learner = await db.from('learners').select('id,school_id,school_class_id').eq('user_id', actorId)
    .not('is_deleted', 'is', true).maybeSingle();
  if (learner.error) throw learner.error;
  if (!learner.data?.school_id || !learner.data.school_class_id) return null;
  const schoolClass = await db.from('school_classes').select('id,school_id,grade,academic_year')
    .eq('id', learner.data.school_class_id).eq('school_id', learner.data.school_id).eq('account_status', 'active').maybeSingle();
  if (schoolClass.error) throw schoolClass.error;
  return schoolClass.data;
}
