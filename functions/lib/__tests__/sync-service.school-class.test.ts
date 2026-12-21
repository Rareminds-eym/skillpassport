/**
 * SyncService.syncMembership: a bulk-imported school learner is linked to the class named by
 * the grade, section and academic year in their learner_profile.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeSupabase } from './helpers/fake-supabase';

let fake: FakeSupabase;
vi.mock('../db', () => ({ createDb: () => fake }));

import { SyncService } from '../sync-service';

const USER = 'user-learner-1';
const SCHOOL = 'org-school-1';
const OTHER_SCHOOL = 'org-school-2';
const COLLEGE = 'org-college-1';

const membership = (organization_id: string, profile: Record<string, unknown>) => ({
  user_id: USER, organization_id, roles: ['learner'], status: 'active', learner_profile: profile,
});
const placed = { grade: '5', section: 'A', admission_academic_year: '2026-27' };
const learner = () => fake.rows('learners').find((row) => row.user_id === USER);
const schoolClass = (id: string) => fake.rows('school_classes').find((row) => row.id === id);
const service = () => new SyncService({} as never);

beforeEach(() => {
  fake = new FakeSupabase();
  fake.seed('users', [{ id: USER, email: 'kabir@example.test', firstName: 'Kabir', lastName: 'Mehta' }]);
  fake.seed('organizations', [
    { id: SCHOOL, organization_type: 'school' },
    { id: OTHER_SCHOOL, organization_type: 'school' },
    { id: COLLEGE, organization_type: 'college' },
  ]);
  fake.seed('school_classes', [
    { id: '5A-2025', school_id: SCHOOL, grade: '5', section: 'A', academic_year: '2025-2026', max_learners: 30, current_learners: 0, account_status: 'active' },
    { id: '5A-2026', school_id: SCHOOL, grade: '5', section: 'A', academic_year: '2026-2027', max_learners: 30, current_learners: 0, account_status: 'active' },
    { id: 'other-5A', school_id: OTHER_SCHOOL, grade: '5', section: 'A', academic_year: '2026-2027', max_learners: 30, current_learners: 0, account_status: 'active' },
  ]);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('school learner class linking', () => {
  it('links the learner to the class of that academic year and updates its count', async () => {
    expect(await service().syncMembership(membership(SCHOOL, placed))).toEqual({ success: true });
    expect(learner()).toMatchObject({ school_id: SCHOOL, school_class_id: '5A-2026', grade: '5', section: 'A' });
    expect(schoolClass('5A-2026')?.current_learners).toBe(1);
    expect(schoolClass('5A-2025')?.current_learners).toBe(0);
  });

  it('only looks at classes of the learner\'s own school', async () => {
    fake.tables.school_classes = fake.rows('school_classes').filter((row) => row.school_id === OTHER_SCHOOL);
    expect(await service().syncMembership(membership(SCHOOL, placed))).toEqual({ success: true });
    expect(learner()?.school_class_id).toBeUndefined();
    expect(schoolClass('other-5A')?.current_learners).toBe(0);
  });

  it.each([
    ['no class for that year', { ...placed, admission_academic_year: '2030-2031' }],
    ['no academic year', { grade: '5', section: 'A' }],
    ['no grade or section', {}],
  ])('still enrolls the learner without a class when there is %s', async (_case, profile) => {
    expect(await service().syncMembership(membership(SCHOOL, profile))).toEqual({ success: true });
    expect(learner()).toMatchObject({ school_id: SCHOOL });
    expect(learner()?.school_class_id).toBeUndefined();
  });

  it('undoes the link when the class filled up before the sync ran', async () => {
    Object.assign(schoolClass('5A-2026')!, { max_learners: 1 });
    fake.seed('learners', [{ id: 'seated', user_id: 'someone-else', school_class_id: '5A-2026' }]);
    expect(await service().syncMembership(membership(SCHOOL, placed))).toEqual({ success: true });
    expect(learner()?.school_class_id).toBeNull();
    expect(schoolClass('5A-2026')?.current_learners).toBe(1);
  });

  it('is safe to replay: the same learner keeps one seat', async () => {
    await service().syncMembership(membership(SCHOOL, placed));
    expect(await service().syncMembership(membership(SCHOOL, placed))).toEqual({ success: true });
    expect(learner()?.school_class_id).toBe('5A-2026');
    expect(schoolClass('5A-2026')?.current_learners).toBe(1);
  });

  it('moves the count when the learner changes class', async () => {
    fake.seed('learners', [{ id: 'l1', user_id: USER, school_class_id: '5A-2025' }]);
    Object.assign(schoolClass('5A-2025')!, { current_learners: 1 });
    expect(await service().syncMembership(membership(SCHOOL, placed))).toEqual({ success: true });
    expect(learner()?.school_class_id).toBe('5A-2026');
    expect(schoolClass('5A-2025')?.current_learners).toBe(0);
    expect(schoolClass('5A-2026')?.current_learners).toBe(1);
  });

  it('retries when the class list cannot be read', async () => {
    fake.injected.push({ table: 'school_classes', op: 'select', error: { message: 'down' } });
    expect(await service().syncMembership(membership(SCHOOL, placed))).toMatchObject({ success: false, retryable: true });
  });

  it('never links college learners to school classes', async () => {
    expect(await service().syncMembership(membership(COLLEGE, placed))).toEqual({ success: true });
    expect(learner()).toMatchObject({ college_id: COLLEGE });
    expect(fake.accessesTo('school_classes')).toEqual([]);
  });
});
