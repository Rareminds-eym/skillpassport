import { z } from 'zod';

/**
 * Onboarding tour progress, stored per learner in `learners.tour_progress` (jsonb)
 * and cached per user in localStorage. Shared by the Pages Function and the store
 * so both sides validate and merge the same way.
 *
 * A tour is "seen" once it has started, completed or been skipped. Seen tours do
 * not auto-start again, so leaving mid-tour does not relaunch it on every login.
 */
export const TOUR_PROGRESS_KEYS = [
  'dashboard', 'assessment_test', 'assessment_result', 'assessment_result_after12', 'assessment_result_generic',
  'learner_dashboard', 'learner_assessment', 'learner_learning', 'learner_profile', 'assessment_result_12',
  'educator_dashboard', 'admin_dashboard',
] as const;
export type TourProgressKey = (typeof TOUR_PROGRESS_KEYS)[number];

const timestamp = z.string().max(40).refine(value => !Number.isNaN(Date.parse(value)), 'Invalid timestamp');

export const tourEntrySchema = z.object({
  completed: z.boolean(),
  completedAt: timestamp.optional(),
  skipped: z.boolean().optional(),
  skippedAt: timestamp.optional(),
  startedAt: timestamp.optional(),
}).strict();
export type TourEntry = z.infer<typeof tourEntrySchema>;
export type TourProgressMap = Partial<Record<TourProgressKey, TourEntry>>;

const knownKey = (key: string): key is TourProgressKey => (TOUR_PROGRESS_KEYS as readonly string[]).includes(key);

/**
 * Read stored progress leniently: unknown keys and malformed entries are dropped,
 * and the legacy documented format ({ status, completedAt, lastStepIndex }) is mapped.
 */
export function normalizeTourProgress(value: unknown): TourProgressMap {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const out: TourProgressMap = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!knownKey(key) || typeof raw !== 'object' || raw === null) continue;
    const record = raw as Record<string, unknown>;
    const candidate = typeof record.status === 'string' && record.completed === undefined
      ? {
          completed: record.status === 'completed' || record.status === 'skipped',
          ...(record.status === 'skipped' ? { skipped: true } : {}),
          ...(typeof record.completedAt === 'string' ? { completedAt: record.completedAt } : {}),
          ...(record.status === 'in_progress' && typeof record.startedAt === 'string' ? { startedAt: record.startedAt } : {}),
        }
      : Object.fromEntries(Object.entries(record).filter(([field]) => field in tourEntrySchema.shape));
    const parsed = tourEntrySchema.safeParse(candidate);
    if (parsed.success) out[key] = parsed.data;
  }
  return out;
}

/** Strict request body for PATCH /api/learners/tour-progress. */
export const tourProgressPatchSchema = z.object({
  progress: z.record(z.string(), tourEntrySchema)
    .refine(map => Object.keys(map).every(knownKey), 'Unknown tour key')
    .refine(map => Object.keys(map).length <= TOUR_PROGRESS_KEYS.length, 'Too many tours')
    .transform(map => map as TourProgressMap),
}).strict();

const earliest = (a?: string, b?: string) => (!a ? b : !b ? a : Date.parse(a) <= Date.parse(b) ? a : b);

/** Merge two progress maps. Seen/completed/skipped never revert to unseen. */
export function mergeTourProgress(base: TourProgressMap, incoming: TourProgressMap): TourProgressMap {
  const out: TourProgressMap = { ...base };
  for (const key of Object.keys(incoming) as TourProgressKey[]) {
    const a = base[key];
    const b = incoming[key];
    if (!b) continue;
    if (!a) { out[key] = { ...b }; continue; }
    const merged: TourEntry = { completed: a.completed || b.completed };
    const completedAt = earliest(a.completedAt, b.completedAt);
    const skippedAt = earliest(a.skippedAt, b.skippedAt);
    const startedAt = earliest(a.startedAt, b.startedAt);
    if (a.skipped || b.skipped) merged.skipped = true;
    if (completedAt) merged.completedAt = completedAt;
    if (skippedAt) merged.skippedAt = skippedAt;
    if (startedAt) merged.startedAt = startedAt;
    out[key] = merged;
  }
  return out;
}

/** A tour auto-starts only if the learner has never started, completed or skipped it. */
export function isTourUnseen(progress: TourProgressMap, key: string): boolean {
  const entry = knownKey(key) ? progress[key] : undefined;
  return !entry || (!entry.completed && !entry.skipped && !entry.startedAt);
}
