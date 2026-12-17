import { describe, expect, it } from 'vitest';
import { pickPrimaryRole } from '@/shared/model';
import { resolveGuardRole } from '../guardRole';

// Mirrors recruiterRoutes.jsx: recruiter-admin signup assigns only `owner`.
const RECRUITER_ROLES = ['recruiter', 'company_admin', 'owner'];

const guard = (allowed: string[], roles: string[]) => {
  const role = resolveGuardRole(allowed, pickPrimaryRole(roles), roles);
  return !!role && allowed.includes(role);
};

describe('resolveGuardRole', () => {
  it.each([
    ['school_admin'], ['college_admin'], ['university_admin'],
  ])('an institution admin (owner + %s) cannot enter the recruiter area through owner', (admin) => {
    expect(guard(RECRUITER_ROLES, ['owner', admin])).toBe(false);
  });

  it.each([
    [['owner']], [['owner', 'company_admin']], [['recruiter']], [['company_admin']],
  ])('recruitment users %j still enter the recruiter area', (roles) => {
    expect(guard(RECRUITER_ROLES, roles)).toBe(true);
  });

  it('institution admins keep their own dashboard', () => {
    expect(guard(['school_admin'], ['owner', 'school_admin'])).toBe(true);
  });

  it('a non-administrator primary role may still enter with another allowed role', () => {
    expect(guard(RECRUITER_ROLES, ['learner', 'recruiter'])).toBe(true);
  });

  it('a learner is still denied the recruiter area', () => {
    expect(guard(RECRUITER_ROLES, ['learner'])).toBe(false);
  });
});
