import type { SupabaseClient } from '@supabase/supabase-js';

/** Active classes of one school, with what the learner import and manual form need to place learners. */
export function activeSchoolClasses(supabase: SupabaseClient, schoolId: string) {
  return supabase.from('school_classes')
    .select('id, grade, section, academic_year, max_learners, current_learners')
    .eq('school_id', schoolId)
    .eq('account_status', 'active');
}
