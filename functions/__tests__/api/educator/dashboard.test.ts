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

import { onRequestGet } from '../../../api/educator/dashboard/[[path]]';

const USER_ID = 'd82aa8a4-8240-4536-8948-780772250922';
const LECTURER_ID = '93bef425-e6c1-42e9-b427-67f7838fc2af';
const COLLEGE_ID = '39a6bf81-e195-4409-b26c-7293fc383ac6';
const LEARNER_ID = '71e0c815-b4a5-4a5a-b40f-071bba2bf6a9';
const LEARNER_USER_ID = '24679fe1-46d2-4e98-ad35-bd07d36ff2ae';

interface QueryChain {
  select: () => QueryChain;
  eq: () => QueryChain;
  in: () => QueryChain;
  not: () => QueryChain;
  gte: () => QueryChain;
  or: (filter: string) => QueryChain;
  maybeSingle: () => Promise<{ data: unknown; error: null }>;
  then: (resolve: (val: { data: unknown; error: null }) => void) => Promise<void>;
}

function makeChain(result: unknown): QueryChain {
  const resolved = { data: result, error: null };
  const chain: QueryChain = {
    select: () => chain,
    eq: () => chain,
    in: () => chain,
    not: () => chain,
    gte: () => chain,
    or: () => chain,
    maybeSingle: async () => resolved,
    then: (resolve) => Promise.resolve(resolved).then(resolve),
  };
  return chain;
}

describe('educator dashboard KPIs with mentored learners', () => {
  let capturedLearnersOrFilter: string | null;

  beforeEach(() => {
    vi.clearAllMocks();
    capturedLearnersOrFilter = null;

    mocks.from.mockImplementation((table: string) => {
      if (table === 'school_educators') return makeChain(null);
      if (table === 'college_lecturers') {
        return makeChain({ id: LECTURER_ID, collegeId: COLLEGE_ID, department: 'Computer Science & Engineering' });
      }
      if (table === 'college_course_mappings') return makeChain([]);
      if (table === 'program_sections') return makeChain([]);
      if (table === 'college_mentor_learner_allocations') {
        return makeChain([{ learner_id: LEARNER_ID }]);
      }
      if (table === 'learners') {
        const chain = makeChain([
          {
            id: LEARNER_ID,
            user_id: LEARNER_USER_ID,
            name: 'john',
            email: 'john@college.edu',
            college_id: COLLEGE_ID,
            program_id: '7a600558-ebc0-4084-8a6b-1e580bf2c385',
            semester: 1,
            section: 'A',
          },
        ]);
        chain.or = (filter: string) => {
          capturedLearnersOrFilter = filter;
          return chain;
        };
        return chain;
      }
      if (table === 'college_mentor_notes') {
        return makeChain([{ id: 'cmn-1' }]);
      }
      return makeChain([]);
    });
  });

  it('includes mentored learners and college_mentor_notes even when program_sections is empty', async () => {
    const ctx = {
      request: new Request('https://fixture.invalid/api/educator/dashboard/kpis'),
      params: { path: ['kpis'] },
      env: {},
      data: {
        user: {
          sub: USER_ID,
          email: 'seema@college.edu',
          roles: ['college_educator'],
        },
      },
    } as unknown as AuthenticatedContext;

    const res = await onRequestGet(ctx);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(capturedLearnersOrFilter).toContain(`id.in.(${LEARNER_ID})`);
    expect(json.data.totallearners).toBe(1);
    expect(json.data.totalMentorNotes).toBe(1);
  });
});
