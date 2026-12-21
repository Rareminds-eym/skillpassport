// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ type: 'college', calls: [] as unknown[][], queue: vi.fn(), create: vi.fn(), batch: vi.fn(), classes: [] as unknown[], nameError: null as null | { message: string } }));
vi.mock('../lib/auth', () => ({ withAuth: (fn: unknown) => fn, getContextUser: () => ({ id: 'member', roles: [`${f.type}_admin`], org_id: 'org' }) }));
vi.mock('../lib/supabase', () => ({ getServiceClient: () => ({ from(table: string) {
  class Query {
    columns: unknown;
    select(...args: unknown[]) { this.columns = args[0]; f.calls.push([table, 'select', ...args]); return this; }
    eq(...args: unknown[]) { f.calls.push([table, 'eq', ...args]); return this; }
    async maybeSingle() {
      if (this.columns === 'name') return { data: f.nameError ? null : { name: 'QA School' }, error: f.nameError };
      return { data: { id: 'org', organization_type: f.type }, error: null };
    }
    then(resolve: (r: unknown) => unknown) {
      return Promise.resolve({ data: f.classes, error: null }).then(resolve);
    }
  }
  return new Query();
} }) }));
import { onRequestPost } from '../api/college-admin/admissions';
const post = (body: unknown) => onRequestPost({ env: { SSO_SERVICE: { queueBulkLearnerUpload: f.queue, createLearnerUser: f.create, getBulkUploadStatus: f.batch } }, request: new Request('https://app.test/api/college-admin/admissions', { method: 'POST', body: JSON.stringify(body) }) } as never);
beforeEach(() => { vi.clearAllMocks(); f.type = 'college'; f.nameError = null; f.calls = []; f.classes = [{ id: 'class', grade: '1', section: 'A' }]; f.queue.mockResolvedValue({ success: true, batch_id: 'batch' }); });
it.each(['college', 'school'])('uses scoped %s class identifiers without faculty joins', async type => {
  f.type = type;
  expect((await post({ action: 'get-admission-classes' })).status).toBe(200);
  const table = `${type}_classes`;
  expect(f.calls).toContainEqual([table, 'eq', `${type}_id`, 'org']);
  expect(f.calls).toContainEqual([table, 'select', type === 'college' ? 'id, grade, section' : 'id, grade, section, academic_year, max_learners, current_learners']);
  expect(f.calls).toContainEqual([table, 'eq', type === 'college' ? 'status' : 'account_status', 'active']);
});
it('rejects cross-tenant bulk and manual creation requests before any SSO mutation', async () => {
  expect((await post({ action: 'bulk-upload-csv', organization_id: 'other', csv_data: 'name,email' })).status).toBe(403);
  expect((await post({ action: 'create-application', organization_id: 'other', name: 'Learner', email: 'learner@example.test' })).status).toBe(403);
  expect(f.queue).not.toHaveBeenCalled(); expect(f.create).not.toHaveBeenCalled();
});
it('queues CSV under the verified tenant and actor', async () => {
  expect((await post({ action: 'bulk-upload-csv', organization_id: 'org', csv_data: 'name,email' })).status).toBe(200);
  expect(f.queue).toHaveBeenCalledWith({ organization_id: 'org', admin_id: 'member', csv_data: 'name,email' });
});
it.each(['bulk-upload-status', 'bulk-upload-errors'])('denies foreign tenant %s results', async action => {
  f.batch.mockResolvedValue({ organization_id: 'other' });
  expect((await post({ action, batch_id: 'foreign' })).status).toBe(403);
});

describe('school bulk upload class check', () => {
  const csv = (...rows: string[]) => ['name,email,grade,section,academicYear', ...rows].join('\n');
  beforeEach(() => {
    f.type = 'school';
    f.classes = [{ id: '5A', grade: '5', section: 'A', academic_year: '2026-2027', max_learners: 30, current_learners: 29 }];
  });
  it('queues rows that fit their class', async () => {
    expect((await post({ action: 'bulk-upload-csv', organization_id: 'org', csv_data: csv('Kabir,k@example.test,5,A,2026-27') })).status).toBe(200);
    expect(f.calls).toContainEqual(['school_classes', 'eq', 'school_id', 'org']);
    expect(f.queue).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['the class has no seat left', csv('Kabir,k@example.test,5,A,2026-2027', 'Ananya,a@example.test,5,A,2026-2027'), 'Row 3: Class 5-A (2026-2027) is full'],
    ['the academic year has no such class', csv('Kabir,k@example.test,5,A,2027-2028'), 'Row 2: Class 5-A does not exist for academic year 2027-2028'],
  ])('rejects the whole upload before any account is created when %s', async (_case, csvData, message) => {
    const response = await post({ action: 'bulk-upload-csv', organization_id: 'org', csv_data: csvData });
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toContain(message);
    expect(f.queue).not.toHaveBeenCalled();
  });
  it('does not read classes for rows without a class', async () => {
    expect((await post({ action: 'bulk-upload-csv', organization_id: 'org', csv_data: 'name,email\nKabir,k@example.test' })).status).toBe(200);
    expect(f.calls.filter(([table]) => table === 'school_classes')).toEqual([]);
  });
});

describe('get-admission-context', () => {
  const context = async (body = {}) => {
    const response = await post({ action: 'get-admission-context', ...body });
    return { status: response.status, body: await response.json() as { data: unknown; error: unknown } };
  };
  it('returns the name of the verified organization', async () => {
    expect(await context()).toMatchObject({ status: 200, body: { data: { id: 'org', organization_type: 'college', name: 'QA School' } } });
    expect(f.calls).toContainEqual(['organizations', 'select', 'name']);
  });
  it('still answers when the name cannot be read', async () => {
    f.nameError = { message: 'boom' };
    expect(await context()).toMatchObject({ status: 200, body: { data: { id: 'org', name: null } } });
  });
  it('rejects another organization', async () => {
    expect(await context({ organization_id: 'other' })).toMatchObject({ status: 403, body: { error: { code: 'FORBIDDEN' } } });
  });
});
