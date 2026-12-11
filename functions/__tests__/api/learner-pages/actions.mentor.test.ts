// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedContext } from '@rareminds-eym/auth-core';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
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

import { onRequestPost } from '../../../api/learner-pages/actions';

const USER_ID = '24679fe1-46d2-4e98-ad35-bd07d36ff2ae';
const LEARNER_ID = '71e0c815-b4a5-4a5a-b40f-071bba2bf6a9';
const MENTOR_ID = '93bef425-e6c1-42e9-b427-67f7838fc2af';
const PERIOD_ID = 'e43f286d-2c13-4048-9ddc-1f893579b2e2';

interface QueryChain {
  select: (cols?: string) => QueryChain;
  eq: () => QueryChain;
  is: () => QueryChain;
  not: () => QueryChain;
  in: () => QueryChain;
  order: () => QueryChain;
  maybeSingle: () => Promise<{ data: unknown; error: null }>;
  then: (resolve: (val: { data: unknown; error: null }) => void) => Promise<void>;
}

function makeChain(result: unknown, onSelect?: (cols?: string) => void): QueryChain {
  const resolved = { data: result, error: null };
  const chain: QueryChain = {
    select: (cols?: string) => {
      onSelect?.(cols);
      return chain;
    },
    eq: () => chain,
    is: () => chain,
    not: () => chain,
    in: () => chain,
    order: () => chain,
    maybeSingle: async () => resolved,
    then: (resolve) => Promise.resolve(resolved).then(resolve),
  };
  return chain;
}

function makeContext(body: Record<string, unknown>): AuthenticatedContext {
  return {
    request: new Request('https://fixture.invalid/api/learner-pages/actions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    env: {},
    data: {
      user: {
        sub: USER_ID,
        email: 'john@college.edu',
        role: 'student',
      },
    },
  } as unknown as AuthenticatedContext;
}

describe('learner-pages get-assigned-mentor action', () => {
  let lecturerSelectCols: string | undefined;
  let allocationsResult: unknown[];

  beforeEach(() => {
    vi.clearAllMocks();
    lecturerSelectCols = undefined;
    allocationsResult = [
      {
        id: 'alloc-1',
        mentor_id: MENTOR_ID,
        period_id: PERIOD_ID,
        assigned_date: '2026-12-04',
        status: 'active',
        created_at: '2026-12-04T10:47:12Z',
      },
    ];

    mocks.from.mockImplementation((table: string) => {
      if (table === 'learners') {
        return makeChain({ id: LEARNER_ID, user_id: USER_ID, college_id: 'college-1' });
      }
      if (table === 'college_mentor_learner_allocations') {
        return makeChain(allocationsResult);
      }
      if (table === 'college_lecturers') {
        return makeChain(
          [
            {
              id: MENTOR_ID,
              user_id: 'lecturer-user-1',
              employeeId: 'FAC-101',
              first_name: 'Seema',
              last_name: 'Kr',
              email: 'seema@college.edu',
              phone: '9876543210',
              department: 'Computer Science & Engineering',
              designation: 'Assistant Professor',
              specialization: 'AI',
              qualification: 'M.Tech',
              experienceYears: 6,
              dateOfJoining: '2020-08-01',
              metadata: {},
            },
          ],
          (cols) => {
            lecturerSelectCols = cols;
          },
        );
      }
      if (table === 'college_mentor_periods') {
        return makeChain([
          {
            id: PERIOD_ID,
            name: 'Mentoring Period 2026-2027',
            academic_year: '2026-2027',
            start_date: '2026-12-04',
            end_date: '2027-06-02',
            default_office_location: 'CS Block 201',
            default_available_hours: 'Fri 3:00 PM',
            is_active: true,
          },
        ]);
      }
      return makeChain([]);
    });
  });

  it('returns assigned mentor and period with safe non-sensitive fields only', async () => {
    const res = await onRequestPost(makeContext({ action: 'get-assigned-mentor' }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(lecturerSelectCols).toBeDefined();
    expect(lecturerSelectCols).not.toContain('temporary_password');
    expect(lecturerSelectCols).not.toContain('id_proof_url');
    expect(lecturerSelectCols).not.toContain('subject_expertise');
    expect(json.data.assignments).toHaveLength(1);
    expect(json.data.assignments[0]).toMatchObject({
      id: 'alloc-1',
      status: 'active',
      mentor: {
        id: MENTOR_ID,
        employee_id: 'FAC-101',
        first_name: 'Seema',
        last_name: 'Kr',
        phone: '9876543210',
        department: 'Computer Science & Engineering',
        experience_years: 6,
        date_of_joining: '2020-08-01',
      },
      period: {
        id: PERIOD_ID,
        office_location: 'CS Block 201',
        available_hours: 'Fri 3:00 PM',
      },
    });
    expect(json.data.assignments[0].mentor.metadata).toBeUndefined();
    expect(json.data.assignments[0].mentor.user_id).toBeUndefined();
  });

  it('returns empty assignments array when learner has no mentor allocated', async () => {
    allocationsResult = [];
    const res = await onRequestPost(makeContext({ action: 'get-assigned-mentor' }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.assignments).toEqual([]);
  });
});
