import { navigateToLTE } from '@/features/auth/lib/navigateToLTE';

export interface GapRequirement {
  levelId?: string | null;
  levelNumber?: number | null;
  capabilityName?: string | null;
  title?: string | null;
}

/** LTE's /courses/:capabilitySlug/levels/:levelId route self-heals a wrong/placeholder
 * capabilitySlug once it resolves the real course from levelId (lte LevelModulesPage),
 * so a best-effort slug here is enough — skillpassport's learning_requirements snapshot
 * only carries capabilityName, not the lte capability slug itself. */
function slugify(value?: string | null): string {
  const slug = (value || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || 'learning';
}

export function buildLteNextPath(gap?: GapRequirement | null): string | undefined {
  if (!gap?.levelId) return undefined;
  return `/courses/${encodeURIComponent(slugify(gap.capabilityName))}/levels/${encodeURIComponent(gap.levelId)}`;
}

/** TSD-learner-opportunities-lte-eligibility.yml expected_behaviour #6: "Start Course"
 * passes the specific level/course id through the existing but currently-unused `next`
 * param on navigateToLTE()/generate-lte-code.ts, instead of landing on LTE's generic
 * dashboard. */
export async function startCourseForGap(gap?: GapRequirement | null): Promise<void> {
  return navigateToLTE(buildLteNextPath(gap));
}

/** PRD §11.3 "Readiness gap" CTA: there is no specific capability/course tied to a pure
 * readiness shortfall, so this just lands the learner on their LTE dashboard/active path
 * instead of a specific course/level (unlike startCourseForGap above). */
export async function continueLtePath(): Promise<void> {
  return navigateToLTE();
}

/** Bug fix: a learner with zero active LTE tracks was previously sent on a round trip -
 * SkillPassport -> (SSO hop) -> LTE course page -> LTE's own needsAssessment check
 * immediately redirects straight back to SkillPassport's assessment screen
 * (LTE's buildAssessmentUrl() targets `${skillpassportOrigin}/learner/assessment/test`).
 * That screen is a same-origin SkillPassport route and the learner is already
 * authenticated here, so there is no reason to visit LTE first just to be bounced back -
 * link to it directly instead. `redirect_uri` still names the LTE course/path to return to
 * (same format LTE's own buildAssessmentUrl uses), for whenever the assessment screen's own
 * "return to the LTE course afterward" handling is built - that part is a separate,
 * pre-existing gap this fix does not change either way. */
export function buildTakeAssessmentPath(gap?: GapRequirement | null): string {
  const lteBase = import.meta.env.VITE_LTE_APP_URL?.replace(/\/+$/, '');
  // No specific gap/course to land on means the learner has no active LTE track at all
  // (hasActiveTrack:false) — '/my-courses' dead-ends for that case (it only prompts to
  // start an assessment, which is what just happened, or shows an empty state with no
  // further CTA). '/dashboard' is the one LTE screen with real track-activation UI
  // (the "Recommended Career Paths" widget), so send the learner there instead.
  const lteNext = buildLteNextPath(gap) || '/dashboard';
  const redirectUri = lteBase ? `${lteBase}${lteNext}` : lteNext;
  return `/learner/assessment/test?source=lte&target_app=lte&redirect_uri=${encodeURIComponent(redirectUri)}`;
}

export function takeAssessmentForGap(gap: GapRequirement | null | undefined, navigate?: (path: string) => void): void {
  const path = buildTakeAssessmentPath(gap);
  if (navigate) navigate(path);
  else window.location.href = path;
}
