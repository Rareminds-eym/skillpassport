import { describe, it, expect } from 'vitest';
import { FakeSupabase } from './helpers/fake-supabase';
import { shouldNotifySchool } from '../schoolNotificationSettings';

describe('shouldNotifySchool', () => {
  it('defaults to enabled when no organization row exists', async () => {
    const db = new FakeSupabase();
    await expect(shouldNotifySchool(db as any, 'school-1', '2')).resolves.toBe(true);
  });

  it('defaults to enabled when notificationSettings is missing', async () => {
    const db = new FakeSupabase().seed('organizations', [{ id: 'school-1', metadata: {} }]);
    await expect(shouldNotifySchool(db as any, 'school-1', '2')).resolves.toBe(true);
  });

  it('respects an explicit disabled toggle', async () => {
    const db = new FakeSupabase().seed('organizations', [
      { id: 'school-1', metadata: { notificationSettings: [{ id: '2', enabled: false }] } },
    ]);
    await expect(shouldNotifySchool(db as any, 'school-1', '2')).resolves.toBe(false);
  });

  it('does not confuse one toggle id with another', async () => {
    const db = new FakeSupabase().seed('organizations', [
      { id: 'school-1', metadata: { notificationSettings: [{ id: '1', enabled: false }, { id: '2', enabled: true }] } },
    ]);
    await expect(shouldNotifySchool(db as any, 'school-1', '1')).resolves.toBe(false);
    await expect(shouldNotifySchool(db as any, 'school-1', '2')).resolves.toBe(true);
  });

  it('fails safe (does not notify) on a lookup error', async () => {
    const db = new FakeSupabase();
    db.injected.push({ table: 'organizations', op: 'select', error: { message: 'boom' } });
    await expect(shouldNotifySchool(db as any, 'school-1', '2')).resolves.toBe(false);
  });
});
