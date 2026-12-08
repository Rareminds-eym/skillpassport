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
