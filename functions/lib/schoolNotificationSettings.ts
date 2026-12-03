/**
 * Shared school-level notification toggle gating (SK-107).
 *
 * The school-admin Settings page stores 5 toggles — Attendance Alerts ("1"),
 * Fee Reminders ("2"), Exam Notifications ("3"), Result Publishing ("4"),
 * Career Updates ("5") — as organizations.metadata.notificationSettings, an
 * array of {id, label, description, enabled}, keyed by schoolId (see
 * functions/api/school-admin/settings.ts handleFetchNotificationSettings /
 * handleSaveNotificationSettings).
 *
 * Rule: only the literal boolean `false` on the matching entry disables a
 * notification. A missing organization row, missing metadata, a missing
 * notificationSettings array, or a missing entry for this toggle id all
 * default to enabled. A lookup failure fails safe by skipping the
 * notification — mirrors functions/lib/notificationPreferences.ts's
 * shouldNotify, scoped to a school instead of a user.
 *
 * @module lib/schoolNotificationSettings
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { createLogger } from './logger';

const logger = createLogger('school-notification-settings');

export const NOTIFICATION_TOGGLE_IDS = {
  attendanceAlerts: '1',
  feeReminders: '2',
  examNotifications: '3',
  resultPublishing: '4',
  careerUpdates: '5',
} as const;

export async function shouldNotifySchool(
  supabase: SupabaseClient,
  schoolId: string,
  toggleId: string
): Promise<boolean> {
  const { data, error } = await supabase
    .from('organizations')
    .select('metadata')
    .eq('id', schoolId)
    .maybeSingle();

  if (error) {
    logger.warn('school_toggle_lookup_failed', { schoolId, toggleId, error: String(error) });
    return false;
  }

  const settings = (data?.metadata as Record<string, unknown> | null | undefined)?.notificationSettings as
    | Array<{ id: string; enabled: boolean }>
    | undefined;
  if (!Array.isArray(settings)) return true;

  const entry = settings.find((s) => s.id === toggleId);
  return entry?.enabled !== false;
}
