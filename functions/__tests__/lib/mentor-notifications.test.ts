// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  notifyRealtime: vi.fn(),
}));

vi.mock('../../lib/realtime', () => ({
  notifyRealtime: mocks.notifyRealtime,
}));

import { notifyLearnersMentorAssigned, notifyInterventionNoteEvent } from '../../lib/mentor-notifications';

interface MockChain {
  select: () => MockChain;
  eq: () => MockChain;
  in: () => MockChain;
  insert: (rows: Array<Record<string, unknown>>) => MockChain;
  then: (resolve: (value: { data: unknown; error: { message: string } | null }) => void) => Promise<void>;
}

function makeChain(result: unknown, error: { message: string } | null = null): MockChain {
  const resolved = { data: result, error };
  const chain: MockChain = {
    select: () => chain,
    eq: () => chain,
    in: () => chain,
    insert: () => chain,
    then: (resolve) => Promise.resolve(resolved).then(resolve),
  };
  return chain;
}

describe('notifyLearnersMentorAssigned', () => {
  let insertedRows: Array<Record<string, unknown>> | null;
  let existingNotificationRows: Array<{ event_key: string }>;

  beforeEach(() => {
    vi.clearAllMocks();
    insertedRows = null;
    existingNotificationRows = [];
    mocks.notifyRealtime.mockResolvedValue(undefined);
  });

  function createDb() {
    return {
      from: (table: string) => {
        if (table === 'learners') {
          return makeChain([
            { id: 'learner-1', user_id: 'user-1', name: 'john', email: 'john@college.edu' },
            { id: 'learner-2', user_id: null, name: 'alice', email: 'migrated@college.edu' },
          ]);
        }
        if (table === 'users') {
          return makeChain([
            { id: 'user-2', email: 'migrated@college.edu' },
            { id: 'mentor-user-2', email: 'mentor2@college.edu' },
          ]);
        }
        if (table === 'college_lecturers') {
          return makeChain([
            {
              id: 'mentor-1',
              user_id: 'mentor-user-1',
              email: 'seema@college.edu',
              first_name: 'Seema',
              last_name: 'Kr',
              department: 'Computer Science & Engineering',
            },
            {
              id: 'mentor-2',
              user_id: null,
              email: 'mentor2@college.edu',
              first_name: 'Arjun',
              last_name: 'Rao',
              department: 'ECE',
            },
          ]);
        }
        if (table === 'college_mentor_periods') {
          return makeChain([
            {
              id: 'period-1',
              name: 'Mentoring Period 2026-2027',
              academic_year: '2026-2027',
              start_date: '2026-12-04',
              end_date: '2027-06-02',
            },
          ]);
        }
        if (table === 'notifications') {
          return {
            select: () => ({
              in: async () => ({ data: existingNotificationRows, error: null }),
            }),
            insert: (rows: Array<Record<string, unknown>>) => {
              insertedRows = rows;
              return {
                select: async () => ({
                  data: rows.map((row, index) => ({ ...row, id: `notif-${index + 1}` })),
                  error: null,
                }),
              };
            },
          };
        }
        return makeChain([]);
      },
    } as never;
  }

  it('creates mentor_assigned and mentee_assigned notifications with email fallback and broadcasts realtime events', async () => {
    await notifyLearnersMentorAssigned(createDb(), {}, [
      { id: 'alloc-1', learner_id: 'learner-1', mentor_id: 'mentor-1', period_id: 'period-1', status: 'active' },
      { id: 'alloc-2', learner_id: 'learner-2', mentor_id: 'mentor-2', period_id: 'period-1', status: 'active' },
    ]);

    expect(insertedRows).toHaveLength(4);
    expect(insertedRows?.[0]).toMatchObject({
      recipient_id: 'user-1',
      type: 'mentor_assigned',
      title: 'Faculty Mentor Assigned',
      action_url: '/learner/my-class?tab=mentor',
      event_key: 'mentor-assigned:alloc-1',
      read: false,
      metadata: {
        allocation_id: 'alloc-1',
        mentor_id: 'mentor-1',
        period_id: 'period-1',
      },
    });
    expect(insertedRows?.[0].message).toContain('Seema Kr');
    expect(insertedRows?.[1]).toMatchObject({
      recipient_id: 'mentor-user-1',
      type: 'mentee_assigned',
      title: 'New Mentee Assigned',
      action_url: '/educator/my-mentees',
      event_key: 'mentee-assigned:alloc-1',
      read: false,
      metadata: {
        allocation_id: 'alloc-1',
        mentor_id: 'mentor-1',
        learner_id: 'learner-1',
        period_id: 'period-1',
      },
    });
    expect(insertedRows?.[1].message).toContain('john');
    expect(insertedRows?.[2]).toMatchObject({
      recipient_id: 'user-2',
      type: 'mentor_assigned',
      event_key: 'mentor-assigned:alloc-2',
    });
    expect(insertedRows?.[3]).toMatchObject({
      recipient_id: 'mentor-user-2',
      type: 'mentee_assigned',
      event_key: 'mentee-assigned:alloc-2',
    });
    expect(mocks.notifyRealtime).toHaveBeenCalledTimes(4);
  });

  it('skips duplicate notifications when event_key already exists', async () => {
    existingNotificationRows = [
      { event_key: 'mentor-assigned:alloc-1' },
      { event_key: 'mentee-assigned:alloc-1' },
    ];

    await notifyLearnersMentorAssigned(createDb(), {}, [
      { id: 'alloc-1', learner_id: 'learner-1', mentor_id: 'mentor-1', period_id: 'period-1', status: 'active' },
    ]);

    expect(insertedRows).toBeNull();
    expect(mocks.notifyRealtime).not.toHaveBeenCalled();
  });

  it('never throws when database lookups fail', async () => {
    const failingDb = {
      from: () => makeChain(null, { message: 'db unavailable' }),
    } as never;

    await expect(
      notifyLearnersMentorAssigned(failingDb, {}, [
        { id: 'alloc-1', learner_id: 'learner-1', mentor_id: 'mentor-1', status: 'active' },
      ]),
    ).resolves.toBeUndefined();
  });
});

describe('notifyInterventionNoteEvent', () => {
  let insertedRows: Array<Record<string, unknown>> | null;

  beforeEach(() => {
    vi.clearAllMocks();
    insertedRows = null;
    mocks.notifyRealtime.mockResolvedValue(undefined);
  });

  function createInterventionDb() {
    return {
      from: (table: string) => {
        if (table === 'college_lecturers') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: 'mentor-1',
                    user_id: 'mentor-user-1',
                    email: 'seema@college.edu',
                    collegeId: 'college-1',
                    first_name: 'Seema',
                    last_name: 'Kr',
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'learners') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: 'learner-1', name: 'john', email: 'john@college.edu' },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'user_roles_shadow') {
          return makeChain([{ user_id: 'admin-1' }, { user_id: 'admin-2' }]);
        }
        if (table === 'users') {
          return makeChain([{ id: 'admin-1' }, { id: 'admin-2' }]);
        }
        if (table === 'notifications') {
          return {
            select: () => ({
              in: async () => ({ data: [], error: null }),
            }),
            insert: (rows: Array<Record<string, unknown>>) => {
              insertedRows = rows;
              return {
                select: async () => ({
                  data: rows.map((row, index) => ({ ...row, id: `notif-${index + 1}` })),
                  error: null,
                }),
              };
            },
          };
        }
        return makeChain([]);
      },
    } as never;
  }

  it('notifies college admins when educator replies to an intervention note', async () => {
    await notifyInterventionNoteEvent(createInterventionDb(), {}, {
      event: 'response',
      actorId: 'mentor-user-1',
      note: {
        id: 'note-1',
        allocation_id: 'alloc-1',
        mentor_id: 'mentor-1',
        learner_id: 'learner-1',
        created_by_id: 'admin-1',
      },
    });

    expect(insertedRows).toHaveLength(2);
    expect(insertedRows?.[0]).toMatchObject({
      recipient_id: 'admin-1',
      type: 'intervention_response_submitted',
      title: 'Educator Replied to Intervention',
      action_url: '/college-admin/mentors',
      event_key: 'intervention-response:note-1:admin-1',
    });
    expect(insertedRows?.[0].message).toContain('Seema Kr');
    expect(insertedRows?.[0].message).toContain('john');
    expect(mocks.notifyRealtime).toHaveBeenCalledTimes(2);
  });

  it('notifies educator when admin creates, gives feedback on, or resolves an intervention note', async () => {
    await notifyInterventionNoteEvent(createInterventionDb(), {}, {
      event: 'created',
      actorId: 'admin-1',
      note: {
        id: 'note-2',
        mentor_id: 'mentor-1',
        learner_id: 'learner-1',
        created_by_id: 'admin-1',
      },
    });

    expect(insertedRows).toHaveLength(1);
    expect(insertedRows?.[0]).toMatchObject({
      recipient_id: 'mentor-user-1',
      type: 'intervention_assigned',
      title: 'New Intervention Note Assigned',
      action_url: '/educator/my-mentees',
      event_key: 'intervention-assigned:note-2',
    });

    await notifyInterventionNoteEvent(createInterventionDb(), {}, {
      event: 'resolved',
      actorId: 'admin-1',
      note: {
        id: 'note-2',
        mentor_id: 'mentor-1',
        learner_id: 'learner-1',
      },
    });

    expect(insertedRows?.[0]).toMatchObject({
      recipient_id: 'mentor-user-1',
      type: 'intervention_resolved',
      title: 'Intervention Note Resolved',
      event_key: 'intervention-resolved:note-2',
    });
  });
});
