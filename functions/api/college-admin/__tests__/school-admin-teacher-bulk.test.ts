import { beforeEach, describe, expect, it, vi } from 'vitest';

type Call = { table: string; op: string; filters: Array<[string, string, unknown]>; values?: unknown };
const m = vi.hoisted(() => ({
  school: 'school-a' as string | null,
  calls: [] as Call[],
  results: {} as Record<string, { data: unknown; error: unknown }>,
}));

vi.mock('../../../lib/auth', () => ({ withAuth: (h: unknown) => h, getContextUser: () => ({ id: 'admin-1', email: 'admin@school.test' }) }));
vi.mock('../../../lib/school-curriculum', () => ({ resolveCurriculumSchool: vi.fn() }));
vi.mock('../../../lib/resolve-organization', () => ({
  resolveUserOrganization: vi.fn(async (_db: unknown, opts: { knownOrgId?: string; orgType: string }) => {
    // The handler must never let the request choose the school.
    if (opts.knownOrgId) throw new Error('knownOrgId must not be used');
    return m.school ? { organizationId: m.school, source: 'user' } : null;
  }),
}));
vi.mock('../../../lib/supabase', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      const call: Call = { table, op: 'select', filters: [] };
      m.calls.push(call);
      const chain: Record<string, unknown> = {};
      const result = () => m.results[`${table}:${call.op}`] ?? { data: [], error: null };
      Object.assign(chain, {
        select: () => chain,
        update: (values: unknown) => { call.op = 'update'; call.values = values; return chain; },
        eq: (col: string, val: unknown) => { call.filters.push(['eq', col, val]); return chain; },
        gte: (col: string, val: unknown) => { call.filters.push(['gte', col, val]); return chain; },
        in: (col: string, val: unknown) => { call.filters.push(['in', col, val]); return chain; },
        maybeSingle: async () => result(),
        then: (resolve: (v: unknown) => unknown) => Promise.resolve(result()).then(resolve),
      });
      return chain;
    },
  }),
}));

import { onRequestPost } from '../school-admin';

const sso = { queueBulkTeacherUpload: vi.fn(), getBulkUploadStatus: vi.fn() };

async function call(body: Record<string, unknown>, env: Record<string, unknown> = { SSO_SERVICE: sso }) {
  const response = await onRequestPost({
    request: new Request('https://test/api/college-admin/school-admin', { method: 'POST', body: JSON.stringify(body) }),
    env,
  } as never) as Response;
  return { status: response.status, body: await response.json() as { data?: any; error?: any } };
}

const batch = (over: Record<string, unknown> = {}) => ({
  batch_id: 'B1', organization_id: 'school-a', status: 'completed', total_rows: 4, processed_rows: 4,
  success_count: 3, failed_count: 1, created_at: '2026-12-02', errors: [{ row: 3, email: 'x@y.com', error: 'Email already registered' }], ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  m.school = 'school-a';
  m.calls = [];
  m.results = { 'organizations:select': { data: { id: 'school-a' }, error: null } };
});

describe('bulk-teacher-precheck', () => {
  it('returns the emails and employee IDs already in use (employee IDs scoped to the school)', async () => {
    m.results['school_educators:select'] = { data: [{ email: 'a@x.com', employee_id: 'EMP1' }], error: null };
    m.results['users:select'] = { data: [{ email: 'B@X.com' }], error: null };
    const res = await call({ action: 'bulk-teacher-precheck', emails: ['A@x.com', 'b@x.com', 'c@x.com'], employee_ids: ['EMP1', 'EMP2'] });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ existing_emails: ['a@x.com', 'b@x.com'], existing_employee_ids: ['EMP1'] });
    const employeeQuery = m.calls.find((c) => c.table === 'school_educators' && c.filters.some(([, col]) => col === 'employee_id'));
    expect(employeeQuery?.filters).toContainEqual(['eq', 'school_id', 'school-a']);
  });

  it('rejects oversized or malformed lists', async () => {
    expect((await call({ action: 'bulk-teacher-precheck', emails: Array(501).fill('a@x.com'), employee_ids: [] })).status).toBe(400);
    expect((await call({ action: 'bulk-teacher-precheck', emails: [1], employee_ids: [] })).status).toBe(400);
  });
});

describe('bulk-upload-teacher-csv', () => {
  const csv = 'firstName,email\nAsha,a@x.com';

  it('queues for the caller\'s school, ignoring any organization in the body', async () => {
    sso.queueBulkTeacherUpload.mockResolvedValue({ success: true, batch_id: 'B1' });
    const res = await call({ action: 'bulk-upload-teacher-csv', csv_data: csv, organization_id: 'school-b', school_id: 'school-b' });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ batch_id: 'B1', status: 'processing' });
    expect(sso.queueBulkTeacherUpload).toHaveBeenCalledWith({ csv_data: csv, organization_id: 'school-a', admin_id: 'admin-1' });
  });

  it('403 without a school, or when the resolved org is not a school', async () => {
    m.school = null;
    expect((await call({ action: 'bulk-upload-teacher-csv', csv_data: csv })).status).toBe(403);
    m.school = 'school-a';
    m.results['organizations:select'] = { data: null, error: null };
    expect((await call({ action: 'bulk-upload-teacher-csv', csv_data: csv })).status).toBe(403);
    expect(sso.queueBulkTeacherUpload).not.toHaveBeenCalled();
  });

  it('validates size and row count, and fails safe when the SSO worker is not deployed yet', async () => {
    expect((await call({ action: 'bulk-upload-teacher-csv', csv_data: 'header-only' })).status).toBe(400);
    const many = ['h', ...Array(501).fill('r')].join('\n');
    expect((await call({ action: 'bulk-upload-teacher-csv', csv_data: many })).status).toBe(400);
    const res = await call({ action: 'bulk-upload-teacher-csv', csv_data: csv }, { SSO_SERVICE: {} });
    expect(res.status).toBe(500);
    expect(res.body.error.message).toMatch(/not available yet/);
  });
});

describe('bulk-upload-teacher-status / errors', () => {
  it('returns progress for the caller\'s own batch', async () => {
    sso.getBulkUploadStatus.mockResolvedValue(batch({ status: 'processing', processed_rows: 1, success_count: 1, failed_count: 0, errors: [] }));
    const res = await call({ action: 'bulk-upload-teacher-status', batch_id: 'B1' });
    expect(res.body.data).toMatchObject({ status: 'processing', total_rows: 4, processed_rows: 1, pending_count: 3, progress_percentage: 25, errors_count: 0 });
  });

  it('reports how many teacher profiles exist once the logins are done (this school, this import)', async () => {
    sso.getBulkUploadStatus.mockResolvedValue(batch({ success_count: 10, failed_count: 0, errors: [] }));
    m.results['school_educators:select'] = { data: null, count: 7, error: null } as never;
    const res = await call({ action: 'bulk-upload-teacher-status', batch_id: 'B1' });
    expect(res.body.data.profiles_ready).toBe(7);
    const countQuery = m.calls.find((c) => c.table === 'school_educators');
    expect(countQuery?.filters).toEqual([
      ['eq', 'school_id', 'school-a'],
      ['eq', 'metadata->>source', 'bulk_teacher_import'],
      ['gte', 'created_at', '2026-12-02'],
    ]);
  });

  it('does not count profiles while the import is still running', async () => {
    sso.getBulkUploadStatus.mockResolvedValue(batch({ status: 'processing' }));
    const res = await call({ action: 'bulk-upload-teacher-status', batch_id: 'B1' });
    expect(res.body.data.profiles_ready).toBeNull();
    expect(m.calls.some((c) => c.table === 'school_educators')).toBe(false);
  });

  it('returns failed rows', async () => {
    sso.getBulkUploadStatus.mockResolvedValue(batch());
    const res = await call({ action: 'bulk-upload-teacher-errors', batch_id: 'B1' });
    expect(res.body.data).toEqual({ batch_id: 'B1', errors: [{ row: 3, email: 'x@y.com', error: 'Email already registered' }], total_errors: 1 });
  });

  it('hides another school\'s batch as not found', async () => {
    sso.getBulkUploadStatus.mockResolvedValue(batch({ organization_id: 'school-b' }));
    expect((await call({ action: 'bulk-upload-teacher-status', batch_id: 'B1' })).status).toBe(404);
    expect((await call({ action: 'bulk-upload-teacher-errors', batch_id: 'B1' })).status).toBe(404);
    sso.getBulkUploadStatus.mockResolvedValue(null);
    expect((await call({ action: 'bulk-upload-teacher-status', batch_id: 'nope' })).status).toBe(404);
  });
});

describe('update-teacher-document-urls (ownership check)', () => {
  it('updates only a teacher of the caller\'s school', async () => {
    m.results['school_educators:update'] = { data: [{ id: 't1' }], error: null };
    const res = await call({ action: 'update-teacher-document-urls', teacher_id: 't1', degree_certificate_url: 'https://cdn/d.pdf' });
    expect(res.status).toBe(200);
    const update = m.calls.find((c) => c.op === 'update');
    expect(update?.values).toEqual({ degree_certificate_url: 'https://cdn/d.pdf' });
    expect(update?.filters).toEqual([['eq', 'id', 't1'], ['eq', 'school_id', 'school-a']]);
  });

  it('404 for a teacher of another school, 403 without a school', async () => {
    m.results['school_educators:update'] = { data: [], error: null };
    expect((await call({ action: 'update-teacher-document-urls', teacher_id: 'other', id_proof_url: 'x' })).status).toBe(404);
    m.school = null;
    expect((await call({ action: 'update-teacher-document-urls', teacher_id: 't1', id_proof_url: 'x' })).status).toBe(403);
  });
});
