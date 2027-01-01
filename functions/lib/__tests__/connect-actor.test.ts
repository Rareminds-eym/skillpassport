// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { getActorFromUser } from '../connect-sessions';

const PLATFORM = '70000000-0000-4000-8000-000000000001';
const OTHER = '22222222-2222-4222-8222-222222222222';
const env = { PLATFORM_ORG_ID: PLATFORM };
const user = (roles: string[], org_id: string | null) => ({ id: 'u1', roles, org_id });

describe('Connect sp2 actor is platform-org only', () => {
  it.each(['super_admin', 'rm_admin', 'platform_admin'])('%s in the platform org is sp2', (role) => {
    expect(getActorFromUser(user([role], PLATFORM), env)).toBe('sp2');
    expect(getActorFromUser(user([role], PLATFORM.toUpperCase()), env)).toBe('sp2');
  });

  it('a platform role in a customer org falls back to its other roles', () => {
    expect(getActorFromUser(user(['super_admin'], OTHER), env)).toBe('LRN');
    expect(getActorFromUser(user(['super_admin', 'college_admin'], OTHER), env)).toBe('COL');
  });

  it('no sp2 without a configured platform org or a token org', () => {
    expect(getActorFromUser(user(['super_admin'], PLATFORM), {})).toBe('LRN');
    expect(getActorFromUser(user(['super_admin'], null), env)).toBe('LRN');
  });

  it('leaves ordinary roles unchanged', () => {
    expect(getActorFromUser(user(['school_admin'], OTHER), env)).toBe('SCH');
    expect(getActorFromUser(user(['learner'], OTHER), env)).toBe('LRN');
  });
});
