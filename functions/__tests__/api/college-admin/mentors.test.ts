// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedContext } from '@rareminds-eym/auth-core';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  notifyLearnersMentorAssigned: vi.fn(),
  notifyInterventionNoteEvent: vi.fn(),
}));

vi.mock('../../../lib/auth', () => ({
  withAuth: <T extends (...args: never[]) => unknown>(handler: T) => handler,
  getContextUser: (ctx: { data: { user: Record<string, unknown> & { sub: string } } }) => ({
    ...ctx.data.user,
    id: ctx.data.user.sub,
  }),
}));

vi.mock('../../../lib/supabase', () => ({
  getServiceClient: () => ({ from: mocks.from }),
}));

vi.mock('../../../lib/mentor-notifications', () => ({
  notifyLearnersMentorAssigned: mocks.notifyLearnersMentorAssigned,
  notifyInterventionNoteEvent: mocks.notifyInterventionNoteEvent,
}));

import { onRequestPost } from '../../../api/college-admin/mentors';

const ADMIN_USER_ID = '10000000-0000-4000-8000-000000000001';
const COLLEGE_ID = '20000000-0000-4000-8000-000000000002';
const LECTURER_ID = '30000000-0000-4000-8000-000000000003';
const OVERRIDE_LECTURER_ID = '40000000-0000-4000-8000-000000000004';
const PERIOD_ID = '50000000-0000-4000-8000-000000000005';

function makeContext(body: Record<string, unknown>): AuthenticatedContext {
  return {
    request: new Request('https://fixture.invalid/api/college-admin/mentors', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    env: {},
    data: {
      user: {
        sub: ADMIN_USER_ID,
        email: 'admin@college.edu',
        role: 'college_admin',
      },
    },
  } as unknown as AuthenticatedContext;
}

describe('college-admin mentors API create-period', () => {
  let capturedInsertRows: Array<Record<string, unknown>> | null;
  let dbResponse: { data: Record<string, unknown> | null; error: { code: string; message: string } | null };

  beforeEach(() => {
    vi.clearAllMocks();
    capturedInsertRows = null;
    dbResponse = {
      data: {
        id: PERIOD_ID,
        college_id: COLLEGE_ID,
        created_by: LECTURER_ID,
        name: 'Mentoring Period 2026-2027',
      },
      error: null,
    };

    mocks.from.mockImplementation((table: string) => {
      if (table === 'college_mentor_periods') {
        return {
          insert: (rows: Array<Record<string, unknown>>) => {
            capturedInsertRows = rows;
            return {
              select: () => ({
                single: async () => dbResponse,
              }),
            };
          },
        };
      }
      throw new Error(`Unexpected table query: ${table}`);
    });
  });

  it('preserves period.created_by instead of overwriting with logged-in admin user.id', async () => {
    const res = await onRequestPost(
      makeContext({
        action: 'create-period',
        college_id: COLLEGE_ID,
        period: {
          college_id: COLLEGE_ID,
          name: 'Mentoring Period 2026-2027',
          academic_year: '2026-2027',
          start_date: '2026-12-04',
          end_date: '2027-02-02',
          default_mentor_capacity: 15,
          default_office_location: 'library',
          default_available_hours: 'tue-3.00pm',
          is_active: true,
          created_by: LECTURER_ID,
        },
      }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(capturedInsertRows).toHaveLength(1);
    expect(capturedInsertRows?.[0].created_by).toBe(LECTURER_ID);
    expect(capturedInsertRows?.[0].created_by).not.toBe(ADMIN_USER_ID);
    expect(capturedInsertRows?.[0].college_id).toBe(COLLEGE_ID);
  });

  it('prefers top-level params.created_by when provided', async () => {
    const res = await onRequestPost(
      makeContext({
        action: 'create-period',
        college_id: COLLEGE_ID,
        created_by: OVERRIDE_LECTURER_ID,
        period: {
          college_id: COLLEGE_ID,
          name: 'Mentoring Period 2026-2027',
          academic_year: '2026-2027',
          start_date: '2026-12-04',
          end_date: '2027-02-02',
          created_by: LECTURER_ID,
        },
      }),
    );

    expect(res.status).toBe(200);
    expect(capturedInsertRows?.[0].created_by).toBe(OVERRIDE_LECTURER_ID);
  });

  it('falls back to null rather than admin user.id when created_by is omitted', async () => {
    const res = await onRequestPost(
      makeContext({
        action: 'create-period',
        college_id: COLLEGE_ID,
        period: {
          college_id: COLLEGE_ID,
          name: 'Mentoring Period 2026-2027',
          academic_year: '2026-2027',
          start_date: '2026-12-04',
          end_date: '2027-02-02',
        },
      }),
    );

    expect(res.status).toBe(200);
    expect(capturedInsertRows?.[0].created_by).toBeNull();
  });

  it('returns 400 VALIDATION_ERROR when period or college_id is missing', async () => {
    const res = await onRequestPost(
      makeContext({
        action: 'create-period',
        period: { name: 'Missing college' },
      }),
    );

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.error.code).toBe('VALIDATION_ERROR');
    expect(capturedInsertRows).toBeNull();
  });

  it('maps database FK error 23503 to 400 REFERENCE_ERROR', async () => {
    dbResponse = {
      data: null,
      error: { code: '23503', message: 'violates foreign key constraint' },
    };

    const res = await onRequestPost(
      makeContext({
        action: 'create-period',
        college_id: COLLEGE_ID,
        period: {
          college_id: COLLEGE_ID,
          name: 'Mentoring Period 2026-2027',
          academic_year: '2026-2027',
          start_date: '2026-12-04',
          end_date: '2027-02-02',
          created_by: LECTURER_ID,
        },
      }),
    );

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.error.code).toBe('REFERENCE_ERROR');
    expect(json.error.message).toBe('Referenced resource not found');
  });
});

describe('college-admin mentors API create-allocations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.notifyLearnersMentorAssigned.mockResolvedValue(undefined);
  });

  it('notifies assigned learners after inserting mentor allocations', async () => {
    const createdRows = [
      {
        id: 'alloc-new-1',
        mentor_id: LECTURER_ID,
        learner_id: 'learner-1',
        period_id: PERIOD_ID,
        status: 'active',
      },
    ];

    mocks.from.mockImplementation((table: string) => {
      if (table === 'college_mentor_learner_allocations') {
        return {
          select: () => ({
            in: () => ({
              in: async () => ({ data: [], error: null }),
            }),
          }),
          insert: () => ({
            select: async () => ({ data: createdRows, error: null }),
          }),
        };
      }
      throw new Error(`Unexpected table query: ${table}`);
    });

    const res = await onRequestPost(
      makeContext({
        action: 'create-allocations',
        allocations: [
          {
            mentor_id: LECTURER_ID,
            learner_id: 'learner-1',
            period_id: PERIOD_ID,
            status: 'active',
          },
        ],
      }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data).toEqual(createdRows);
    expect(mocks.notifyLearnersMentorAssigned).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      createdRows,
      undefined,
    );
  });
});

describe('college-admin mentors API intervention notifications', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.notifyInterventionNoteEvent.mockResolvedValue(undefined);
  });

  it('notifies college admin when educator submits update-note-response', async () => {
    const currentNote = {
      id: 'note-1',
      mentor_id: LECTURER_ID,
      learner_id: 'learner-1',
      status: 'pending',
      educator_response: null,
      created_by_id: ADMIN_USER_ID,
    };
    const updatedNote = {
      ...currentNote,
      educator_response: 'Spoke with learner',
      status: 'acknowledged',
      last_updated_by: 'educator-user-1',
    };

    mocks.from.mockImplementation((table: string) => {
      if (table === 'college_mentor_notes') {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({ data: currentNote, error: null }),
            }),
          }),
          update: () => ({
            eq: () => ({
              select: () => ({
                single: async () => ({ data: updatedNote, error: null }),
              }),
            }),
          }),
        };
      }
      throw new Error(`Unexpected table query: ${table}`);
    });

    const res = await onRequestPost(
      makeContext({
        action: 'update-note-response',
        note_id: 'note-1',
        educator_response: 'Spoke with learner',
        last_updated_by: 'educator-user-1',
      }),
    );

    expect(res.status).toBe(200);
    expect(mocks.notifyInterventionNoteEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      { event: 'response', note: updatedNote, actorId: 'educator-user-1' },
      undefined,
    );
  });

  it('notifies educator when admin creates an intervention note', async () => {
    const createdNote = {
      id: 'note-2',
      mentor_id: LECTURER_ID,
      learner_id: 'learner-1',
      created_by_id: ADMIN_USER_ID,
      status: 'pending',
    };

    mocks.from.mockImplementation((table: string) => {
      if (table === 'college_mentor_notes') {
        return {
          insert: () => ({
            select: () => ({
              single: async () => ({ data: createdNote, error: null }),
            }),
          }),
        };
      }
      throw new Error(`Unexpected table query: ${table}`);
    });

    const res = await onRequestPost(
      makeContext({
        action: 'create-mentor-note',
        note: {
          mentor_id: LECTURER_ID,
          learner_id: 'learner-1',
          note_text: 'Needs attendance check',
          created_by_id: ADMIN_USER_ID,
        },
      }),
    );

    expect(res.status).toBe(200);
    expect(mocks.notifyInterventionNoteEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      { event: 'created', note: createdNote, actorId: ADMIN_USER_ID },
      undefined,
    );
  });
});
