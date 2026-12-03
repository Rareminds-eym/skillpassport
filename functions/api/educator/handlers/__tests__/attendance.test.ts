// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { FakeSupabase } from '../../../../lib/__tests__/helpers/fake-supabase';

let fake: FakeSupabase;
vi.mock('../../../../lib/supabase', () => ({ getServiceClient: () => fake }));
vi.mock('../../../../lib/auth', () => ({ getContextUser: () => ({ id: 'educator-1' }) }));

import { handleSubmitSchoolAttendance } from '../attendance';

const context = { env: {}, request: new Request('https://example.test') } as any;

beforeEach(() => {
  fake = new FakeSupabase()
    .seed('organizations', [{ id: 'school-1', metadata: { notificationSettings: [{ id: '1', enabled: true }] } }])
    .seed('learners', [
      { id: 'learner-1', user_id: 'user-1', name: 'Asha' },
      { id: 'learner-2', user_id: 'user-2', name: 'Vihaan' },
    ]);
});

describe('handleSubmitSchoolAttendance', () => {
  it('notifies absent learners but not present ones', async () => {
    await handleSubmitSchoolAttendance({
      schoolId: 'school-1', educatorUserId: 'educator-1', selectedDate: '2026-01-10', slotId: 'slot-1',
      records: [
        { learner_id: 'learner-1', status: 'absent' },
        { learner_id: 'learner-2', status: 'present' },
      ],
    }, context, Date.now());

    const notifications = fake.rows('notifications');
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ recipient_id: 'user-1', type: 'attendance_alert' });
  });

  it('does not notify when the school has Attendance Alerts turned off', async () => {
    fake.tables.organizations = [{ id: 'school-1', metadata: { notificationSettings: [{ id: '1', enabled: false }] } }];

    await handleSubmitSchoolAttendance({
      schoolId: 'school-1', educatorUserId: 'educator-1', selectedDate: '2026-01-10', slotId: 'slot-1',
      records: [{ learner_id: 'learner-1', status: 'absent' }],
    }, context, Date.now());

    expect(fake.rows('notifications')).toHaveLength(0);
  });

  it('does not double-notify when the same day/slot register is resubmitted', async () => {
    const params = {
      schoolId: 'school-1', educatorUserId: 'educator-1', selectedDate: '2026-01-10', slotId: 'slot-1',
      records: [{ learner_id: 'learner-1', status: 'absent' }],
    };

    await handleSubmitSchoolAttendance(params, context, Date.now());
    await handleSubmitSchoolAttendance(params, context, Date.now());

    expect(fake.rows('notifications')).toHaveLength(1);
  });
});
