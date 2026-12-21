/**
 * SyncService.syncTeacher: teacher.created events from the bulk CSV teacher import.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeSupabase } from './helpers/fake-supabase';

let fake: FakeSupabase;
vi.mock('../db', () => ({ createDb: () => fake }));

import { SyncService } from '../sync-service';

const USER = '11111111-1111-4111-8111-111111111111';
const SCHOOL = '22222222-2222-4222-8222-222222222222';
const COLLEGE = '33333333-3333-4333-8333-333333333333';
const ADMIN = '44444444-4444-4444-8444-444444444444';

const event = (overrides: Record<string, unknown> = {}) => ({
  user_id: USER, email: 'Asha.Rao@Example.com', school_id: SCHOOL, admin_id: ADMIN,
  first_name: 'Asha', last_name: 'Rao', phone: '9876543210', designation: 'Teacher', department: 'Science',
  qualification: 'B.Ed', experience_years: 2, employee_id: 'EMP001', gender: 'female', dob: '1995-01-10',
  role: 'principal', subject_expertise: [{ name: 'Physics', proficiency: 'advanced', years_experience: 2 }],
  ...overrides,
});
const service = () => new SyncService({} as never);

beforeEach(() => {
  fake = new FakeSupabase();
  fake.seed('organizations', [{ id: SCHOOL, organization_type: 'school' }, { id: COLLEGE, organization_type: 'college' }]);
});

describe('syncTeacher', () => {
  it('creates the users shadow and an active school_educators row with all CSV fields', async () => {
    expect(await service().syncTeacher(event())).toEqual({ success: true });
    expect(fake.rows('users')[0]).toMatchObject({ id: USER, email: 'asha.rao@example.com', organizationId: SCHOOL });
    expect(fake.rows('users')[0]).not.toHaveProperty('role');
    const teacher = fake.rows('school_educators')[0];
    expect(teacher).toMatchObject({
      user_id: USER, school_id: SCHOOL, email: 'asha.rao@example.com', role: 'principal', employee_id: 'EMP001',
      onboarding_status: 'active', account_status: 'active', subjects_handled: ['Physics'], dob: '1995-01-10',
      metadata: { source: 'bulk_teacher_import', created_by: ADMIN, documents_pending: true },
    });
    expect(JSON.stringify(teacher)).not.toMatch(/password/i);
  });

  it('is idempotent on redelivery', async () => {
    await service().syncTeacher(event());
    expect(await service().syncTeacher(event())).toEqual({ success: true });
    expect(fake.rows('school_educators')).toHaveLength(1);
    expect(fake.rows('users')).toHaveLength(1);
  });

  it('retries when the school org has not synced yet, and refuses non-school orgs permanently', async () => {
    expect(await service().syncTeacher(event({ school_id: '55555555-5555-4555-8555-555555555555' }))).toMatchObject({ success: false, errorCode: 'NOT_FOUND', retryable: true });
    expect(await service().syncTeacher(event({ school_id: COLLEGE }))).toMatchObject({ success: false, errorCode: 'VALIDATION_ERROR', retryable: false });
    expect(fake.rows('school_educators')).toHaveLength(0);
  });

  it('rejects malformed events without retrying', async () => {
    expect(await service().syncTeacher(event({ role: 'janitor' }))).toMatchObject({ success: false, errorCode: 'VALIDATION_ERROR', retryable: false });
    expect(await service().syncTeacher(event({ email: 'nope' }))).toMatchObject({ success: false, retryable: false });
  });

  it('keeps the teacher when the employee ID was taken after the precheck', async () => {
    fake.injected.push({ table: 'school_educators', op: 'insert', once: true, error: { code: '23505', message: 'duplicate key value violates unique constraint "school_educators_school_id_employee_id_key"' } });
    expect(await service().syncTeacher(event())).toEqual({ success: true });
    expect(fake.rows('school_educators')[0]).toMatchObject({ employee_id: null, metadata: { requested_employee_id: 'EMP001' } });
  });

  it('retries other insert failures', async () => {
    fake.injected.push({ table: 'school_educators', op: 'insert', error: { code: '08006', message: 'connection lost' } });
    await expect(service().syncTeacher(event())).rejects.toThrow('school_educators write failed');
  });
});
