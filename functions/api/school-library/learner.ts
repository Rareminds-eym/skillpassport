import { withAuth, getContextUser } from '../../lib/auth';
import { getServiceClient } from '../../lib/supabase';
import { apiSuccess, apiError, apiDbError, apiMethodNotAllowed } from '../../lib/response';

const MS_PER_DAY = 1000 * 60 * 60 * 24;
const DEFAULT_RULES = { max_books_per_learner: 3, default_loan_period_days: 14, fine_per_day: 10 };

const parseRuleNumber = (settings: any[] | null | undefined, key: string, fallback: number): number => {
  const parsed = Number.parseInt(String(settings?.find((s) => s.setting_key === key)?.setting_value ?? ''), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

const toUtcDayMs = (dateValue: string | null | undefined): number | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateValue ?? ''));
  return match ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : null;
};

function enrichIssue(row: any, finePerDay: number, todayMs: number) {
  const isReturned = row.status === 'returned' || Boolean(row.return_date);
  const dueMs = toUtcDayMs(row.due_date);
  const diffDays = dueMs === null ? 0 : Math.floor((todayMs - dueMs) / MS_PER_DAY);
  const daysOverdue = !isReturned && diffDays > 0 ? diffDays : 0;
  const isOverdue = !isReturned && (row.status === 'overdue' || daysOverdue > 0);
  const recordedFine = Number(row.fine_amount || 0);
  const book = row.book;

  return {
    id: row.id,
    book_id: row.book_id,
    issue_date: row.issue_date,
    due_date: row.due_date,
    return_date: row.return_date || null,
    status: isOverdue ? 'overdue' : (row.status || 'issued'),
    is_overdue: isOverdue,
    days_remaining: !isReturned && dueMs !== null && diffDays <= 0 ? Math.abs(diffDays) : null,
    days_overdue: daysOverdue,
    fine_amount: recordedFine,
    estimated_fine: daysOverdue > 0 ? Math.max(recordedFine, daysOverdue * finePerDay) : recordedFine,
    fine_paid: Boolean(row.fine_paid),
    remarks: row.remarks || null,
    issued_by: row.issued_by || null,
    returned_by: row.returned_by || null,
    book: book
      ? {
          id: book.id,
          title: book.title,
          author: book.author,
          isbn: book.isbn || null,
          category: book.category || null,
          publisher: book.publisher || null,
          publication_year: book.publication_year ?? null,
          description: book.description || null,
          location_shelf: book.location_shelf ?? book.location ?? null,
        }
      : null,
  };
}

function buildLibraryPayload(issues: any[], rules: typeof DEFAULT_RULES, message: string | null) {
  const currently_issued = issues.filter((i) => !i.return_date && i.status !== 'returned').length;
  return {
    issues,
    rules,
    summary: {
      currently_issued,
      overdue_count: issues.filter((i) => i.is_overdue).length,
      returned_count: issues.filter((i) => i.status === 'returned' || Boolean(i.return_date)).length,
      pending_fine_total: issues.reduce(
        (sum, i) => sum + (!i.fine_paid && i.estimated_fine > 0 ? i.estimated_fine : 0),
        0
      ),
      remaining_quota: Math.max(0, rules.max_books_per_learner - currently_issued),
    },
    message,
  };
}

export const onRequest = async (context: any) =>
  context.request.method === 'GET' ? onRequestGet(context) : apiMethodNotAllowed();

export const onRequestGet = withAuth(async (context) => {
  const actor = getContextUser(context);
  const db = getServiceClient(context.env as any);

  try {
    const learnerFields = 'id,user_id,school_id,college_id';
    let learnerRes = await db
      .from('learners')
      .select(learnerFields)
      .eq('user_id', actor.id)
      .not('is_deleted', 'is', true)
      .maybeSingle();
    if (learnerRes.error) return apiDbError(learnerRes.error, context.request);

    if (!learnerRes.data && actor.email) {
      learnerRes = await db
        .from('learners')
        .select(learnerFields)
        .is('user_id', null)
        .eq('email', actor.email)
        .not('is_deleted', 'is', true)
        .maybeSingle();
      if (learnerRes.error) return apiDbError(learnerRes.error, context.request);
    }

    const learner = learnerRes.data;
    if (!learner) {
      return apiError(403, 'LEARNER_REQUIRED', 'An enrolled learner account is required.', context.request);
    }

    if (!learner.school_id && !learner.college_id) {
      return apiSuccess(
        buildLibraryPayload([], DEFAULT_RULES, 'Your institution needs to be assigned before library books can be shown.'),
        context.request
      );
    }

    const isSchool = Boolean(learner.school_id);
    const source = isSchool
      ? {
          issuesTable: 'library_book_issues_school',
          booksJoin: 'book:library_books_school(id,title,author,isbn,category,publisher,publication_year,description,location_shelf)',
          settingsTable: 'library_settings_school',
          scopeColumn: 'school_id',
          scopeId: learner.school_id,
        }
      : {
          issuesTable: 'library_book_issues_college',
          booksJoin: 'book:library_books_college(id,title,author,isbn,category,publisher,publication_year,description,location_shelf)',
          settingsTable: 'library_settings_college',
          scopeColumn: 'college_id',
          scopeId: learner.college_id,
        };

    const issuesQuery = db
      .from(source.issuesTable)
      .select(`id,book_id,issue_date,due_date,return_date,status,fine_amount,fine_paid,remarks,issued_by,returned_by,${source.booksJoin}`)
      .eq('learner_id', String(learner.id))
      .eq(source.scopeColumn, source.scopeId)
      .order('issue_date', { ascending: false });
    const settingsQuery = db
      .from(source.settingsTable)
      .select('setting_key,setting_value')
      .eq(source.scopeColumn, source.scopeId);

    const [issuesRes, settingsRes] = await Promise.all([issuesQuery, settingsQuery]);
    if (issuesRes.error) return apiDbError(issuesRes.error, context.request);
    if (settingsRes.error) return apiDbError(settingsRes.error, context.request);

    const rules = {
      max_books_per_learner: parseRuleNumber(settingsRes.data, 'max_books_per_learner', DEFAULT_RULES.max_books_per_learner),
      default_loan_period_days: parseRuleNumber(settingsRes.data, 'default_loan_period_days', DEFAULT_RULES.default_loan_period_days),
      fine_per_day: parseRuleNumber(settingsRes.data, 'fine_per_day', DEFAULT_RULES.fine_per_day),
    };
    const todayMs = toUtcDayMs(new Date().toISOString().slice(0, 10))!;
    const issues = (issuesRes.data || []).map((row: any) => enrichIssue(row, rules.fine_per_day, todayMs));

    return apiSuccess(buildLibraryPayload(issues, rules, null), context.request);
  } catch (error) {
    return apiDbError(error, context.request);
  }
});
