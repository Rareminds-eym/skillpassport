// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { onRequest, onRequestGet } from '../learner';

const state = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  fail: '',
  actor: { id: 'signed-in', email: 'sam@test' },
}));

vi.mock('../../../lib/auth', () => ({
  withAuth: (handler: unknown) => handler,
  getContextUser: () => state.actor,
}));

vi.mock('../../../lib/supabase', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      let rows = [...(state.tables[table] || [])];
      const response = () => ({
        data: rows,
        error: state.fail === table ? { code: 'XX000', message: 'Database unavailable' } : null,
      });
      const chain: any = {
        select: () => chain,
        eq: (field: string, value: unknown) => {
          rows = rows.filter((row) => row[field] === value);
          return chain;
        },
        is: (field: string, value: unknown) => {
          rows = rows.filter((row) => row[field] === value);
          return chain;
        },
        not: (field: string, _op: string, value: unknown) => {
          rows = rows.filter((row) => row[field] !== value);
          return chain;
        },
        order: () => chain,
        maybeSingle: async () => ({ ...response(), data: rows[0] || null }),
        then: (resolve: any) => Promise.resolve(response()).then(resolve),
      };
      return chain;
    },
  }),
}));

const makeGetRequest = (query = '?learnerId=other&schoolId=other') =>
  onRequestGet({
    request: new Request(`https://example.test/api/school-library/learner${query}`),
    env: {},
  } as never) as Promise<Response>;

describe('learner library endpoint', () => {
  beforeEach(() => {
    state.fail = '';
    state.actor = { id: 'signed-in', email: 'sam@test' };
    const today = new Date();
    const pastDue = new Date(today.getTime() - 3 * 86400000).toISOString().slice(0, 10);
    const futureDue = new Date(today.getTime() + 10 * 86400000).toISOString().slice(0, 10);
    const issuedOn = new Date(today.getTime() - 4 * 86400000).toISOString().slice(0, 10);

    state.tables = {
      learners: [
        { id: 'learner-1', user_id: 'signed-in', email: 'sam@test', school_id: 'school-1', college_id: null, is_deleted: false },
        { id: 'learner-2', user_id: 'other-user', email: 'other@test', school_id: 'school-1', college_id: null, is_deleted: false },
      ],
      library_book_issues_school: [
        {
          id: 'issue-active',
          school_id: 'school-1',
          book_id: 'book-1',
          learner_id: 'learner-1',
          issue_date: issuedOn,
          due_date: futureDue,
          return_date: null,
          status: 'issued',
          fine_amount: 0,
          fine_paid: false,
          remarks: null,
          issued_by: 'Admin',
          returned_by: null,
          book: {
            id: 'book-1',
            title: 'DBMS Basics',
            author: 'Babu',
            isbn: '4322',
            category: 'Computer Science',
            publisher: 'Shiva Press',
            publication_year: 2026,
            description: 'Intro to DBMS',
            location_shelf: 'B3',
          },
        },
        {
          id: 'issue-overdue',
          school_id: 'school-1',
          book_id: 'book-2',
          learner_id: 'learner-1',
          issue_date: issuedOn,
          due_date: pastDue,
          return_date: null,
          status: 'issued',
          fine_amount: 0,
          fine_paid: false,
          remarks: null,
          issued_by: 'Admin',
          returned_by: null,
          book: {
            id: 'book-2',
            title: 'Operating Systems',
            author: 'Silberschatz',
            isbn: '9988',
            category: 'CS',
            publisher: 'Wiley',
            publication_year: 2024,
            description: null,
            location_shelf: 'A1',
          },
        },
        {
          id: 'issue-other-learner',
          school_id: 'school-1',
          book_id: 'book-1',
          learner_id: 'learner-2',
          issue_date: issuedOn,
          due_date: futureDue,
          return_date: null,
          status: 'issued',
          fine_amount: 0,
          fine_paid: false,
          book: { id: 'book-1', title: 'Other Book', author: 'Other', isbn: '0000' },
        },
      ],
      library_settings_school: [
        { school_id: 'school-1', setting_key: 'max_books_per_learner', setting_value: '4' },
        { school_id: 'school-1', setting_key: 'default_loan_period_days', setting_value: '21' },
        { school_id: 'school-1', setting_key: 'fine_per_day', setting_value: '15' },
      ],
    };
  });

  it('returns only signed-in learner school books, rules, and computed overdue fines', async () => {
    const res = await makeGetRequest();
    expect(res.status).toBe(200);
    const { data } = await res.json();

    expect(data.issues.map((i: any) => i.id)).toEqual(['issue-active', 'issue-overdue']);
    expect(data.issues[0].book.title).toBe('DBMS Basics');
    expect(data.issues[0].book.location_shelf).toBe('B3');
    expect(data.issues[0].days_remaining).toBe(10);

    expect(data.issues[1].is_overdue).toBe(true);
    expect(data.issues[1].status).toBe('overdue');
    expect(data.issues[1].days_overdue).toBe(3);
    expect(data.issues[1].estimated_fine).toBe(45);

    expect(data.rules).toEqual({
      max_books_per_learner: 4,
      default_loan_period_days: 21,
      fine_per_day: 15,
    });
    expect(data.summary).toEqual({
      currently_issued: 2,
      overdue_count: 1,
      returned_count: 0,
      pending_fine_total: 45,
      remaining_quota: 2,
    });
  });

  it('falls back to default library rules when school settings are empty', async () => {
    state.tables.library_settings_school = [];
    const res = await makeGetRequest();
    const { data } = await res.json();
    expect(data.rules).toEqual({
      max_books_per_learner: 3,
      default_loan_period_days: 14,
      fine_per_day: 10,
    });
  });

  it('supports unlinked learner profile by verified email and blocks missing/deleted profiles', async () => {
    state.tables.learners[0].user_id = null;
    expect((await makeGetRequest()).status).toBe(200);

    state.tables.learners[0].is_deleted = true;
    expect((await makeGetRequest()).status).toBe(403);
  });

  it('supports college learner books and rules using college tables', async () => {
    state.tables.learners = [
      { id: 'college-learner', user_id: 'signed-in', email: 'sam@test', school_id: null, college_id: 'college-1', is_deleted: false },
    ];
    state.tables.library_book_issues_college = [
      {
        id: 'college-issue-1',
        college_id: 'college-1',
        book_id: 'cbook-1',
        learner_id: 'college-learner',
        issue_date: '2026-12-01',
        due_date: '2099-12-15',
        return_date: null,
        status: 'issued',
        fine_amount: 0,
        fine_paid: false,
        book: {
          id: 'cbook-1',
          title: 'Algorithms',
          author: 'CLRS',
          isbn: '1111',
          category: 'Engineering',
          publisher: 'MIT Press',
          publication_year: 2022,
          description: 'Core algorithms',
          location_shelf: 'Rack C2',
        },
      },
    ];
    state.tables.library_settings_college = [
      { college_id: 'college-1', setting_key: 'max_books_per_learner', setting_value: '5' },
    ];

    const res = await makeGetRequest('');
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.issues).toHaveLength(1);
    expect(data.issues[0].book.location_shelf).toBe('Rack C2');
    expect(data.rules.max_books_per_learner).toBe(5);
  });

  it('rejects non-GET methods with 405 and returns DB errors cleanly', async () => {
    const postRes = (await onRequest({
      request: new Request('https://example.test/api/school-library/learner', { method: 'POST' }),
      env: {},
    })) as Response;
    expect(postRes.status).toBe(405);

    state.fail = 'library_book_issues_school';
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const errRes = await makeGetRequest();
    expect(errRes.status).toBeGreaterThanOrEqual(400);
    log.mockRestore();
  });
});
