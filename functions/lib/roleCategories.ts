/**
 * Functions-side role-category groupings.
 *
 * ⚠️ AUTO-GENERATED — DO NOT EDIT BY HAND.
 * Regenerate with: `npm run generate:roles` (scripts/generate-role-types.ts).
 * Mirrors ROLE_CATEGORIES from src/shared/types/generated/roles.ts so the
 * Pages Functions bundle (compiled separately from src/) shares one source.
 * Runtime authorization is enforced from the verified JWT; these constants
 * are group definitions only.
 */

export const ROLE_CATEGORIES = {
    admin: ['admin', 'college_admin', 'company_admin', 'owner', 'school_admin', 'university_admin'],
    educator: ['college_educator', 'educator', 'school_educator'],
    learner: ['learner'],
    recruiter: ['company_admin', 'hr', 'recruiter'],
    system: ['rm_admin', 'rm_manager', 'super_admin'],
} as const;

/** The set of role-category names (admin | educator | recruiter | learner | system). */
export type RoleCategory = keyof typeof ROLE_CATEGORIES;

/**
 * The canonical ADMIN role group — the SINGLE shared definition consumed by
 * `requireAdmin` (and handlers replacing inline role literals).
 */
export const ADMIN_ROLES: readonly string[] = ROLE_CATEGORIES.admin;
