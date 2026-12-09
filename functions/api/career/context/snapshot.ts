import type { SupabaseClient } from '@supabase/supabase-js';
import { cachedContext } from '../../ai/lib/context-cache';
import type { ContextCacheBinding } from '../../ai/lib/context-cache';
import { buildlearnerContext } from './learner';
import { buildAssessmentContext } from './assessment';
import { buildCareerProgressContext } from './progress';
import { buildCourseContext } from './courses';

/** Builders mark any partial/failed source read uncacheable without changing their existing fallbacks. */
export interface ContextReadState { valid: boolean }
export async function loadCareerSnapshot(args: {
  admin: SupabaseClient; db: SupabaseClient; learnerId: string;
  env: { AI_CONTEXT_CACHE?: ContextCacheBinding; ENVIRONMENT?: string; SUPABASE_URL?: string; VITE_SUPABASE_URL?: string };
}) {
  return cachedContext({ cache: args.env.AI_CONTEXT_CACHE, version: 'career-snapshot/1',
    scope: { platform: 'skillpassport', environment: args.env.ENVIRONMENT ?? '',
      backend: args.env.SUPABASE_URL ?? args.env.VITE_SUPABASE_URL ?? '', actor: args.learnerId, subject: args.learnerId },
    load: async () => {
      const state: ContextReadState = { valid: true };
      const [learnerProfile, assessmentContext, progressContext, courseContext] = await Promise.all([
        buildlearnerContext(args.admin, args.learnerId, state), buildAssessmentContext(args.admin, args.learnerId, state),
        buildCareerProgressContext(args.db, args.learnerId, state), buildCourseContext(args.db, args.learnerId, state),
      ]);
      return { value: { learnerProfile, assessmentContext, progressContext, courseContext }, cacheable: state.valid && !!learnerProfile };
    },
    validate: value => {
      if (!value || typeof value !== 'object') return false;
      const row = value as Record<string, unknown>;
      return !!row.learnerProfile && typeof row.learnerProfile === 'object'
        && !!row.assessmentContext && typeof row.assessmentContext === 'object'
        && !!row.progressContext && typeof row.progressContext === 'object'
        && !!row.courseContext && typeof row.courseContext === 'object';
    },
  });
}
