/**
 * Absence notifications (SK-107 Task 2 — Attendance Alerts).
 *
 * Triggered from functions/api/educator/handlers/attendance.ts
 * handleSubmitSchoolAttendance right after a day's register is saved: any
 * record with status 'absent' is a candidate for a notification.
 *
 * Gated per-school by organizations.metadata.notificationSettings (id "1",
 * "Attendance Alerts"). Deduped via the notifications table's event_key
 * column, one key per (learner, date, slot), so resubmitting the same
 * day's register never double-sends.
 *
 * Delivery is in-app only (notifications.recipient_id = learners.user_id) —
 * same limitation as Fee Reminders: there is no separate parent/guardian
 * login to notify directly, so the alert lands in the student's own
 * notification list.
 *
 * @module lib/attendanceAlerts
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { createLogger } from './logger';
import { NOTIFICATION_TOGGLE_IDS, shouldNotifySchool } from './schoolNotificationSettings';

const logger = createLogger('attendance-alerts');

export const ATTENDANCE_ALERT_TOGGLE_ID = NOTIFICATION_TOGGLE_IDS.attendanceAlerts;

export interface AbsenceRecord {
  learner_id: string;
  school_id: string;
  date: string;
  slot_id: string;
}

export interface AttendanceAlertSummary {
  checked: number;
  sent: number;
  skippedToggleOff: number;
  skippedDuplicate: number;
  skippedNoRecipient: number;
  errors: string[];
}

/**
 * Notifies parents (via the student's own account — see module doc) for
 * each absent record, gated by the school's Attendance Alerts toggle.
 * Never throws — every per-record failure is logged and counted so one
 * bad row can't abort the rest of the batch, and the caller's attendance
 * submission is never affected.
 */
export async function notifyAbsences(
  supabase: SupabaseClient,
  records: AbsenceRecord[]
): Promise<AttendanceAlertSummary> {
  const summary: AttendanceAlertSummary = {
    checked: 0, sent: 0, skippedToggleOff: 0, skippedDuplicate: 0, skippedNoRecipient: 0, errors: [],
  };

  for (const record of records) {
    summary.checked++;
    try {
      const enabled = await shouldNotifySchool(supabase, record.school_id, ATTENDANCE_ALERT_TOGGLE_ID);
      if (!enabled) { summary.skippedToggleOff++; continue; }

      const { data: learner, error: learnerError } = await supabase
        .from('learners')
        .select('user_id, name')
        .eq('id', record.learner_id)
        .maybeSingle();

      if (learnerError) {
        summary.errors.push(`learner lookup failed for ${record.learner_id}: ${String(learnerError)}`);
        continue;
      }
      if (!learner?.user_id) {
        summary.skippedNoRecipient++;
        continue;
      }

      const eventKey = `attendance-alert:${record.learner_id}:${record.date}:${record.slot_id}`;
      const { data: existing, error: dupError } = await supabase
        .from('notifications')
        .select('id')
        .eq('event_key', eventKey)
        .maybeSingle();
      if (dupError) {
        summary.errors.push(`dedup lookup failed for ${eventKey}: ${String(dupError)}`);
        continue;
      }
      if (existing) { summary.skippedDuplicate++; continue; }

      const { error: insertError } = await supabase.from('notifications').insert([{
        recipient_id: learner.user_id,
        type: 'attendance_alert',
        title: 'Absence recorded',
        message: `${learner.name || 'A learner'} was marked absent on ${record.date}.`,
        read: false,
        created_at: new Date().toISOString(),
        event_key: eventKey,
      }]);

      if (insertError) {
        summary.errors.push(`notification insert failed for ${eventKey}: ${String(insertError)}`);
        continue;
      }
      summary.sent++;
    } catch (error) {
      summary.errors.push(`unexpected error for ${record.learner_id}: ${String(error)}`);
    }
  }

  logger.info('attendance_alerts_run', { ...summary, errors: summary.errors.length });
  return summary;
}
