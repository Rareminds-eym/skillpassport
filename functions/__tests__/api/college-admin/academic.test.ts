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

import { onRequestPost } from '../../../api/college-admin/academic';

const USER_ID = 'd82aa8a4-8240-4536-8948-780772250922';
const LECTURER_ID = '93bef425-e6c1-42e9-b427-67f7838fc2af';
const LEARNER_ID = '71e0c815-b4a5-4a5a-b40f-071bba2bf6a9';

interface QueryChain {
  select: () => QueryChain;
  eq: () => QueryChain;
  in: () => QueryChain;
  or: (filter: string) => QueryChain;
  order: () => QueryChain;
  maybeSingle: () => Promise<{ data: unknown; error: null }>;
  then: (resolve: (val: { data: unknown; error: null }) => void) => Promise<void>;
}

function makeChain(result: unknown): QueryChain {
  const resolved = { data: result, error: null };
  const chain: QueryChain = {
    select: () => chain,
    eq: () => chain,
    in: () => chain,
    or: () => chain,
    order: () => chain,
    maybeSingle: async () => resolved,
    then: (resolve) => Promise.resolve(resolved).then(resolve),
  };
  return chain;
}

describe('college-admin academic get-program-section-learners', () => {
  let capturedOrFilter: string | null;

  beforeEach(() => {
    vi.clearAllMocks();
    capturedOrFilter = null;

    mocks.from.mockImplementation((table: string) => {
      if (table === 'program_sections') return makeChain([]);
      if (table === 'college_lecturers') return makeChain({ id: LECTURER_ID });
      if (table === 'college_mentor_learner_allocations') {
        return makeChain([{ learner_id: LEARNER_ID }]);
      }
      if (table === 'learners') {
        const chain = makeChain([{ id: LEARNER_ID, name: 'john' }]);
        chain.or = (filter: string) => {
          capturedOrFilter = filter;
          return chain;
        };
        return chain;
      }
      return makeChain([]);
    });
  });

  it('includes mentored learners even when program_sections is empty', async () => {
    const ctx = {
      request: new Request('https://fixture.invalid/api/college-admin/academic', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'get-program-section-learners',
          user_id: USER_ID,
        }),
      }),
      env: {},
      data: {
        user: {
          sub: USER_ID,
          email: 'seema@college.edu',
          roles: ['college_educator'],
        },
      },
    } as unknown as AuthenticatedContext;

    const res = await onRequestPost(ctx);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(capturedOrFilter).toBe(`id.in.(${LEARNER_ID})`);
    expect(json.data).toEqual([{ id: LEARNER_ID, name: 'john' }]);
  });
});
