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

import { onRequestPost } from '../../../api/college-admin/actions';

function makeContext(body: Record<string, unknown>): AuthenticatedContext {
  return {
    request: new Request('https://fixture.invalid/api/college-admin/actions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    env: {},
    data: {
      user: {
        sub: 'admin-user-1',
        email: 'admin@college.edu',
        role: 'college_admin',
      },
    },
  } as unknown as AuthenticatedContext;
}

describe('college-admin actions delete-mentor-period', () => {
  let allocationsForPeriod: Array<{ id: string }>;
  let notesForAllocations: Array<{ id: string }>;
  let deletedAllocations: boolean;
  let deletedPeriod: boolean;

  beforeEach(() => {
    vi.clearAllMocks();
    allocationsForPeriod = [{ id: 'alloc-1' }];
    notesForAllocations = [];
    deletedAllocations = false;
    deletedPeriod = false;

    mocks.from.mockImplementation((table: string) => {
      if (table === 'college_mentor_learner_allocations') {
        return {
          select: () => ({
            eq: async () => ({ data: allocationsForPeriod, error: null }),
          }),
          delete: () => ({
            eq: async () => {
              deletedAllocations = true;
              return { error: null };
            },
          }),
        };
      }
      if (table === 'college_mentor_notes') {
        return {
          select: () => ({
            in: () => ({
              limit: async () => ({ data: notesForAllocations, error: null }),
            }),
          }),
        };
      }
      if (table === 'college_mentor_periods') {
        return {
          delete: () => ({
            eq: async () => {
              deletedPeriod = true;
              return { error: null };
            },
          }),
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    });
  });

  it('blocks deletion with 409 CONFLICT when intervention notes exist for the period', async () => {
    notesForAllocations = [{ id: 'note-1' }];

    const res = await onRequestPost(
      makeContext({
        action: 'delete-mentor-period',
        period_id: 'period-1',
      }),
    );

    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.error.code).toBe('CONFLICT');
    expect(json.error.message).toBe(
      'Cannot delete period while intervention notes exist for learners in this session.',
    );
    expect(deletedAllocations).toBe(false);
    expect(deletedPeriod).toBe(false);
  });

  it('deletes allocations and period when no intervention notes exist', async () => {
    const res = await onRequestPost(
      makeContext({
        action: 'delete-mentor-period',
        period_id: 'period-1',
      }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(deletedAllocations).toBe(true);
    expect(deletedPeriod).toBe(true);
  });
});
