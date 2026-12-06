/** Longest search text accepted from the client. */
export const MAX_LEARNER_SEARCH_LENGTH = 100;

/**
 * Turns free-text search input into a value that is safe to place inside a
 * PostgREST `.or()` ILIKE filter.
 *
 * - Keeps only letters, digits, spaces and `@ . _ + -` (enough for names and emails),
 *   so PostgREST syntax characters such as `,` `(` `)` `"` and `*` can never reach the filter.
 * - Escapes the ILIKE wildcards `%` and `_` so they match literally.
 * - Returns null when nothing searchable is left.
 */
export function sanitizeLearnerSearch(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const cleaned = input
    .normalize('NFC')
    .replace(/[^\p{L}\p{N} @._+-]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_LEARNER_SEARCH_LENGTH)
    .trim();
  if (!cleaned) return null;
  return cleaned.replace(/[%_]/g, (ch) => `\\${ch}`);
}

/**
 * Validates an exact filter value (specialization or section) chosen from a dropdown.
 * Unlike search, nothing is stripped: any character outside the same allow-list makes
 * the value invalid (null), so a filter can never be silently widened.
 */
export function sanitizeFilterValue(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const value = input.normalize('NFC').trim();
  if (!value || value.length > MAX_LEARNER_SEARCH_LENGTH || /[^\p{L}\p{N} @._+-]/u.test(value)) return null;
  return value;
}

/**
 * PostgREST `imatch` pattern that finds one value inside a comma-separated list
 * such as "hr, Marketing" (case-insensitive; "hr" does not match "HRM").
 * Expects a value from sanitizeFilterValue: '.' and '+' are the only regex
 * metacharacters it can contain, and they are wrapped in brackets because
 * PostgREST drops backslash escapes.
 */
export function toSpecializationPattern(value: string): string {
  const literal = value.replace(/[.+]/g, (ch) => `[${ch}]`);
  return `(^|,)[[:space:]]*${literal}[[:space:]]*(,|$)`;
}
