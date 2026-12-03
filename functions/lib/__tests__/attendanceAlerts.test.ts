import { describe, it, expect } from 'vitest';
import { FakeSupabase } from './helpers/fake-supabase';
import { notifyAbsences } from '../attendanceAlerts';

describe('notifyAbsences', () => {
  const absence = { learner_id: 'learner-1', school_id: 'school-1', date: '2026-01-10', slot_id: 'slot-1' };

  it('sends a notification for an absent learner when the toggle is on', async () => {
    const db = new FakeSupabase()
      .seed('organizations', [{ id: 'school-1', metadata: { notificationSettings: [{ id: '1', enabled: true }] } }])
      .seed('learners', [{ id: 'learner-1', user_id: 'user-1', name: 'Asha' }]);

    const summary = await notifyAbsences(db as any, [absence]);

    expect(summary.sent).toBe(1);
    expect(db.rows('notifications')).toHaveLength(1);
    expect(db.rows('notifications')[0]).toMatchObject({
      recipient_id: 'user-1', type: 'attendance_alert', event_key: 'attendance-alert:learner-1:2026-01-10:slot-1',
    });
  });

  it('does not send when the school has turned Attendance Alerts off', async () => {
    const db = new FakeSupabase()
      .seed('organizations', [{ id: 'school-1', metadata: { notificationSettings: [{ id: '1', enabled: false }] } }])
      .seed('learners', [{ id: 'learner-1', user_id: 'user-1', name: 'Asha' }]);

    const summary = await notifyAbsences(db as any, [absence]);

    expect(summary.sent).toBe(0);
    expect(summary.skippedToggleOff).toBe(1);
    expect(db.rows('notifications')).toHaveLength(0);
  });

  it('does not send a duplicate when the same day/slot is resubmitted', async () => {
    const db = new FakeSupabase()
      .seed('organizations', [{ id: 'school-1', metadata: { notificationSettings: [{ id: '1', enabled: true }] } }])
      .seed('learners', [{ id: 'learner-1', user_id: 'user-1', name: 'Asha' }])
      .seed('notifications', [{ id: 'existing-1', recipient_id: 'user-1', event_key: 'attendance-alert:learner-1:2026-01-10:slot-1' }]);

    const summary = await notifyAbsences(db as any, [absence]);

    expect(summary.sent).toBe(0);
    expect(summary.skippedDuplicate).toBe(1);
    expect(db.rows('notifications')).toHaveLength(1);
  });

  it('skips a learner with no linked login', async () => {
    const db = new FakeSupabase()
      .seed('organizations', [{ id: 'school-1', metadata: { notificationSettings: [{ id: '1', enabled: true }] } }])
      .seed('learners', [{ id: 'learner-1', user_id: null, name: 'Asha' }]);

    const summary = await notifyAbsences(db as any, [absence]);

    expect(summary.sent).toBe(0);
    expect(summary.skippedNoRecipient).toBe(1);
  });

  it('processes multiple absences independently', async () => {
    const db = new FakeSupabase()
      .seed('organizations', [{ id: 'school-1', metadata: { notificationSettings: [{ id: '1', enabled: true }] } }])
      .seed('learners', [
        { id: 'learner-1', user_id: 'user-1', name: 'Asha' },
        { id: 'learner-2', user_id: 'user-2', name: 'Vihaan' },
      ]);

    const summary = await notifyAbsences(db as any, [
      absence,
      { learner_id: 'learner-2', school_id: 'school-1', date: '2026-01-10', slot_id: 'slot-1' },
    ]);

    expect(summary.checked).toBe(2);
    expect(summary.sent).toBe(2);
    expect(db.rows('notifications')).toHaveLength(2);
  });
});
