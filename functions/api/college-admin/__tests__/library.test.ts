// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { onRequestPost } from '../library';

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  inserts: [] as Array<{ table: string; rows: Row[] }>,
  updates: [] as Array<{ table: string; values: Row }>,
  deletes: [] as Array<{ table: string }>,
  orFilters: [] as Array<{ table: string; expr: string }>,
  rpcs: [] as Array<{ fn: string; args: Row }>,
  resolvedOrgId: 'college-1' as string | null,
  actor: { id: 'admin-user-1', email: 'admin@college.test' },
}));

vi.mock('../../../lib/auth', () => ({
  withAuth: (handler: unknown) => handler,
  getContextUser: () => state.actor,
}));

vi.mock('../../../lib/resolve-organization', () => ({
  resolveUserOrganization: async (_supabase: unknown, opts: { knownOrgId?: string | null }) => {
    if (opts.knownOrgId) return { organizationId: opts.knownOrgId, source: 'provided' };
    return state.resolvedOrgId ? { organizationId: state.resolvedOrgId, source: 'admin' } : null;
  },
}));

vi.mock('../../../lib/supabase', () => ({
  getServiceClient: () => ({
    rpc: async (fn: string, args: Row) => {
      state.rpcs.push({ fn, args });
      return { data: 20, error: null };
    },
    from: (table: string) => {
      let rows = [...(state.tables[table] || [])];
      let headOnly = false;
      let wantCount = false;
      let isDelete = false;
      let pendingUpdate: Row | null = null;

      const makeResult = () => {
        if (isDelete) {
          return { data: null, error: null, count: rows.length };
        }
        if (pendingUpdate) {
          const updated = rows.map((r) => ({ ...r, ...pendingUpdate }));
          return { data: updated, error: null, count: updated.length };
        }
        return {
          data: headOnly ? null : rows,
          error: null,
          count: wantCount ? rows.length : undefined,
        };
      };

      const chain: Record<string, unknown> = {};
      chain.select = (_cols?: string, opts?: { count?: string; head?: boolean }) => {
        if (opts?.count) wantCount = true;
        if (opts?.head) headOnly = true;
        return chain;
      };
      chain.insert = (newRows: Row[]) => {
        state.inserts.push({ table, rows: newRows });
        rows = newRows.map((r, i) => ({ id: r.id || `${table}-${i + 1}`, ...r }));
        return chain;
      };
      chain.update = (values: Row) => {
        pendingUpdate = values;
        state.updates.push({ table, values });
        return chain;
      };
      chain.delete = () => {
        isDelete = true;
        state.deletes.push({ table });
        return chain;
      };
      chain.eq = (field: string, value: unknown) => {
        rows = rows.filter((row) => row[field] === value);
        return chain;
      };
      chain.or = (expr: string) => {
        state.orFilters.push({ table, expr });
        return chain;
      };
      chain.order = () => chain;
      chain.range = () => chain;
      chain.limit = (n: number) => {
        rows = rows.slice(0, n);
        return chain;
      };
      chain.single = async () => {
        const res = makeResult();
        const row = Array.isArray(res.data) ? res.data[0] : res.data;
        return { data: row ?? null, error: row ? null : { code: 'PGRST116', message: 'Not found' } };
      };
      chain.maybeSingle = async () => {
        const res = makeResult();
        const row = Array.isArray(res.data) ? res.data[0] : res.data;
        return { data: row ?? null, error: null };
      };
      chain.then = (resolve: (res: ReturnType<typeof makeResult>) => unknown) =>
        Promise.resolve(makeResult()).then(resolve);

      return chain;
    },
  }),
}));

const postLibrary = (body: Row) =>
  onRequestPost({
    request: new Request('https://example.test/api/college-admin/library', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    env: {},
  } as never) as Promise<Response>;

describe('college-admin library endpoint', () => {
  beforeEach(() => {
    state.inserts = [];
    state.updates = [];
    state.deletes = [];
    state.orFilters = [];
    state.rpcs = [];
    state.resolvedOrgId = 'college-1';
    state.tables = {
      library_books_college: [
        {
          id: 'book-1',
          college_id: 'college-1',
          title: 'Clean Code',
          author: 'Robert C. Martin',
          isbn: '9780132350884',
          total_copies: 3,
          available_copies: 2,
          status: 'available',
          location_shelf: 'A1',
        },
      ],
      library_book_issues_college: [
        {
          id: 'issue-1',
          college_id: 'college-1',
          book_id: 'book-1',
          learner_id: 'learner-1',
          learner_name: 'Asha',
          roll_number: 'CS01',
          class: 'BCA',
          academic_year: '2026',
          issue_date: '2026-11-01',
          due_date: '2026-11-15',
          status: 'issued',
        },
      ],
      overdue_books_college: [
        {
          id: 'issue-1',
          college_id: 'college-1',
          title: 'Clean Code',
          current_fine: 30,
          days_overdue: 3,
        },
      ],
      library_settings_college: [
        { college_id: 'college-1', setting_key: 'max_books_per_learner', setting_value: '3' },
        { college_id: 'college-1', setting_key: 'default_loan_period_days', setting_value: '14' },
      ],
      learners: [
        {
          id: 'learner-1',
          college_id: 'college-1',
          name: 'Asha',
          roll_number: 'CS01',
          enrollmentNumber: 'ENR-1',
          is_deleted: false,
        },
      ],
    };
  });

  it('adds a college book to library_books_college without issued_copies or legacy fields', async () => {
    const res = await postLibrary({
      action: 'add-book-college',
      data: {
        college_id: 'college-1',
        book_id: 'BK-ignored',
        location: 'Main Library',
        title: 'Design Patterns',
        author: 'GoF',
        isbn: '9780201633610',
        total_copies: 4,
        available_copies: 4,
        location_shelf: 'B-12',
        category: 'CS',
      },
    });

    expect(res.status).toBe(200);
    const json = (await res.json()) as { success: boolean };
    expect(json.success).toBe(true);
    expect(state.inserts).toHaveLength(1);
    expect(state.inserts[0].table).toBe('library_books_college');
    const inserted = state.inserts[0].rows[0];
    expect(inserted).toMatchObject({
      college_id: 'college-1',
      title: 'Design Patterns',
      author: 'GoF',
      isbn: '9780201633610',
      total_copies: 4,
      available_copies: 4,
      location_shelf: 'B-12',
      status: 'available',
    });
    expect(inserted).not.toHaveProperty('issued_copies');
    expect(inserted).not.toHaveProperty('book_id');
    expect(inserted).not.toHaveProperty('location');
  });

  it('searches library_books_college without non-existent book_id column', async () => {
    const res = await postLibrary({
      action: 'get-books-college',
      college_id: 'college-1',
      search: 'Clean',
    });
    expect(res.status).toBe(200);
    expect(state.orFilters[0]).toEqual({
      table: 'library_books_college',
      expr: 'title.ilike.%Clean%,author.ilike.%Clean%,isbn.ilike.%Clean%',
    });
  });

  it('issues and returns books using college tables and calculate_fine_college', async () => {
    const issueRes = await postLibrary({
      action: 'issue-book-v2',
      college_id: 'college-1',
      book_id: 'book-1',
      learner_id: 'learner-1',
      learner_name: 'Asha',
      roll_number: 'CS01',
      class: 'BCA',
      academic_year: '2026',
    });
    expect(issueRes.status).toBe(200);
    expect(state.inserts[0].table).toBe('library_book_issues_college');
    expect(state.inserts[0].rows[0].college_id).toBe('college-1');

    const returnRes = await postLibrary({
      action: 'return-book-v2',
      college_id: 'college-1',
      issueId: 'issue-1',
      return_date: '2026-11-17',
    });
    expect(returnRes.status).toBe(200);
    expect(state.rpcs[0]).toEqual({
      fn: 'calculate_fine_college',
      args: { p_college_id: 'college-1', issue_date: '2026-11-01', return_date: '2026-11-17' },
    });
    expect(state.updates[0].table).toBe('library_book_issues_college');
  });

  it('computes college stats and overdue books from *_college tables/views', async () => {
    const statsRes = await postLibrary({
      action: 'get-library-stats-college',
      college_id: 'college-1',
    });
    expect(statsRes.status).toBe(200);
    const { data: stats } = (await statsRes.json()) as { data: Row };
    expect(stats).toEqual({
      college_id: 'college-1',
      total_books: 1,
      total_copies: 3,
      available_copies: 2,
      currently_issued: 1,
      overdue_count: 1,
      total_pending_fines: 30,
    });

    const overdueRes = await postLibrary({
      action: 'get-overdue-books-college',
      college_id: 'college-1',
    });
    expect(overdueRes.status).toBe(200);
    const { data: overdue } = (await overdueRes.json()) as { data: { overdue: Row[] } };
    expect(overdue.overdue).toHaveLength(1);
  });

  it('resolves college_id via resolveUserOrganization and searches learners with enrollmentNumber', async () => {
    const collegeRes = await postLibrary({ action: 'get-college-id', userId: 'admin-user-1' });
    expect(collegeRes.status).toBe(200);
    expect(((await collegeRes.json()) as { data: { college_id: string } }).data.college_id).toBe('college-1');

    const learnersRes = await postLibrary({
      action: 'search-learners',
      college_id: 'college-1',
      search_term: 'Asha',
    });
    expect(learnersRes.status).toBe(200);
    expect(state.orFilters[0].expr).toContain('enrollmentNumber.ilike');
    expect(state.orFilters[0].expr).not.toContain('enrollment_number');
  });

  it('preserves legacy delete-book target on library_books for university admin', async () => {
    const res = await postLibrary({ action: 'delete-book', id: 'legacy-1' });
    expect(res.status).toBe(200);
    expect(state.deletes[0].table).toBe('library_books');
  });
});
