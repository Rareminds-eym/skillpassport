import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedPagesContext } from '../lib/types';
const mocks = vi.hoisted(() => ({ client: vi.fn(), subscriptionAccess: vi.fn() }));
vi.mock('../lib/supabase', () => ({ getServiceClient: mocks.client }));
vi.mock('../shared/lib/subscription-access', () => ({ requireSubscriptionAccess: mocks.subscriptionAccess }));
vi.mock('../lib/auth', async importOriginal => ({ ...await importOriginal<typeof import('../lib/auth')>(), withAuth: (handler: unknown) => handler }));
import { onRequestPost } from '../api/educator/actions';
import { onRequestPost as copilotPost } from '../api/educator-copilot/actions';

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let writes: string[];
let failing: string | null;
let pageCap: number;
let failOnRead: { table: string; number: number } | null;
let reads: Record<string, number>;
function query(table: string) {
  const predicates: ((row: Row) => boolean)[] = [];
  let single = false;
  let values: Row | Row[] | null = null;
  let mode = 'read';
  let range: [number, number] | undefined;
  let limit: number | undefined;
  let projection: string | undefined;
  const builder = {
    select: (columns?: string) => { projection = columns; return builder; },
    order: () => builder,
    like: (key: string, pattern: string) => {
      const expression = new RegExp('^' + pattern.split('%').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
      predicates.push(row => expression.test(String(row[key]))); return builder;
    },
    not: (key: string, operator: string, pattern: string) => {
      if (operator !== 'like' || pattern !== 'LEARNER:%') throw new Error('Unsupported synthetic negative filter');
      predicates.push(row => !String(row[key]).startsWith('LEARNER:')); return builder;
    },
    limit: (count: number) => { limit = count; return builder; },
    range: (from: number, to: number) => { range = [from, to]; return builder; },
    eq: (key: string, value: unknown) => { predicates.push(row => row[key] === value); return builder; },
    gte: (key: string, value: string) => { predicates.push(row => String(row[key]) >= value); return builder; },
    lte: (key: string, value: string) => { predicates.push(row => String(row[key]) <= value); return builder; },
    is: (key: string, value: unknown) => { predicates.push(row => (row[key] ?? null) === value); return builder; },
    or: (expression: string) => {
      if (table === 'organizations') {
        const ownership = /^admin_id\.eq\.([^,]+),email\.eq\.(.+)$/.exec(expression);
        if (!ownership) throw new Error('Unsupported synthetic organization ownership filter');
        predicates.push(row => row.admin_id === ownership[1] || row.email === ownership[2]);
        return builder;
      }
      const match = /^name\.ilike\.%(.+)%,email\.ilike\.%(.+)%$/.exec(expression);
      if (!match) throw new Error('Unsupported synthetic search expression');
      predicates.push(row => String(row.name ?? '').toLowerCase().includes(match[1].toLowerCase()) || String(row.email ?? '').toLowerCase().includes(match[2].toLowerCase()));
      return builder;
    },
    in: (key: string, values: unknown[]) => { predicates.push(row => values.includes(row[key])); return builder; },
    maybeSingle: () => { single = true; return builder; },
    single: () => { single = true; return builder; },
    update: (input: Row) => { values = input; mode = 'update'; return builder; },
    insert: (input: Row | Row[]) => { values = input; mode = 'insert'; return builder; },
    delete: () => { mode = 'delete'; return builder; },
    then(resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) {
      reads[table] = (reads[table] ?? 0) + 1;
      if (failing === table || (failOnRead?.table === table && failOnRead.number === reads[table])) return Promise.resolve({ data: null, error: { code: 'XX000', message: 'Synthetic database failure' } }).then(resolve, reject);
      let rows = (tables[table] ?? []).filter(row => predicates.every(predicate => predicate(row)));
      if (range) rows = rows.slice(range[0], Math.min(range[1] + 1, range[0] + pageCap));
      if (limit !== undefined) rows = rows.slice(0, limit);
      if (mode === 'read') rows = rows.slice(0, pageCap);
      if (mode !== 'read') {
        writes.push(table);
        if (mode === 'update') rows.forEach(row => Object.assign(row, values));
        if (mode === 'insert') {
          if (!values) throw new Error('Missing synthetic insert payload');
          rows = Array.isArray(values) ? values : [values];
          tables[table] = [...(tables[table] ?? []), ...rows];
        }
        if (mode === 'delete') tables[table] = (tables[table] ?? []).filter(row => !rows.includes(row));
      }
      if (table === 'users' && projection && projection !== '*') {
        const columns = projection.split(',').map(key => key.trim());
        rows = rows.map(row => Object.fromEntries(columns.map(key => [key, row[key]])));
      }
      return Promise.resolve({ data: single ? rows[0] ?? null : rows, error: null }).then(resolve, reject);
    },
  };
  return builder;
}
async function request(action: string, params: Row = {}, roles = ['school_educator'], org = 'school-a', copilot = false) {
  const context: AuthenticatedPagesContext = {
    request: new Request('https://synthetic.invalid/api/educator/actions', { method: 'POST', body: JSON.stringify({ action, ...params }) }),
    env: {}, params: {}, waitUntil: () => {}, next: async () => new Response(),
    data: { user: { sub: 'actor', email: 'actor@example.invalid', org_id: org, roles,
      products: [], membership_status: 'active', is_email_verified: true } },
  };
  return copilot ? copilotPost(context) : onRequestPost(context);
}
beforeEach(() => {
  mocks.subscriptionAccess.mockResolvedValue({ current: {}, bundle: {} });
  writes = []; failing = null; pageCap = 1000; failOnRead = null; reads = {};
  tables = {
    school_educators: [{ id: 'profile', user_id: 'actor', school_id: 'school-a', email: 'actor@example.invalid' }, { id: 'foreign-profile', user_id: 'foreign', school_id: 'school-b', email: 'foreign@example.invalid' }],
    college_lecturers: [{ id: 'college-profile', user_id: 'actor', collegeId: 'college-a' }],
    organization_members: [{ user_id: 'actor', organization_id: 'school-a', status: 'active', role: 'admin' }],
    organizations: [{ id: 'school-a', organization_type: 'school' }],
    school_educator_class_assignments: [{ educator_id: 'profile', class_id: 'assigned' }],
    learners: [{ id: 'learner-record', user_id: 'learner-user', email: 'learner@example.invalid', name: 'Current', grade: '10', branch_field: 'Science', profile: { department: 'Science', year: '10' }, school_id: 'school-a', school_class_id: 'assigned', is_deleted: false },
      { id: 'unassigned', email: 'unassigned@example.invalid', school_id: 'school-a', school_class_id: 'other', is_deleted: false },
      { id: 'foreign', user_id: 'foreign-user', email: 'foreign@example.invalid', school_id: 'school-b', school_class_id: 'assigned', is_deleted: false },
      { id: 'college-learner', user_id: 'college-user', email: 'college@example.invalid', college_id: 'college-a', is_deleted: false }],
    school_classes: [{ id: 'assigned', school_id: 'school-a', name: 'Current Class', account_status: 'active' },
      { id: 'other', school_id: 'school-a', account_status: 'active' }, { id: 'foreign-class', school_id: 'school-b', account_status: 'active' }],
    assignments: [{ assignment_id: 'assignment', educator_id: 'profile', school_class_id: 'assigned', is_deleted: false },
      { assignment_id: 'foreign-assignment', educator_id: 'foreign-profile', school_class_id: 'foreign-class', is_deleted: false }],
    learner_assignments: [{ id: 'submission', assignment_id: 'assignment', learner_id: 'learner-user', is_deleted: false },
      { id: 'foreign-submission', assignment_id: 'foreign-assignment', learner_id: 'learner-user', is_deleted: false },
      { id: 'foreign-recipient', assignment_id: 'assignment', learner_id: 'foreign-user', is_deleted: false }],
    courses: [{ course_id: 'own-course', educator_id: 'actor', school_id: 'school-a', deleted_at: null },
      { course_id: 'shared-course', educator_id: 'colleague', school_id: 'school-a', deleted_at: null },
      { course_id: 'foreign-course', educator_id: 'foreign', school_id: 'school-b', deleted_at: null }],
    course_co_educators: [{ course_id: 'shared-course', educator_id: 'actor' }],
    users: [{ id: 'actor', firstName: 'Current', lastName: 'Educator', email: 'actor@example.invalid' },
      { id: 'colleague', firstName: 'Shared', lastName: 'Educator', email: 'private@example.invalid' },
      { id: 'foreign', firstName: 'Foreign', email: 'foreign@example.invalid' }],
    projects: [{ id: 'project', learner_id: 'learner-record', approval_status: 'pending' }, { id: 'foreign-project', learner_id: 'foreign' }],
    trainings: [{ id: 'training', learner_id: 'learner-record' }],
    certificates: [{ id: 'certificate', learner_id: 'learner-record' }],
  };
  mocks.client.mockReset().mockReturnValue({ from: query });
});

describe('merged lesson-plan access', () => {
  it.each(['getLessonPlan', 'deleteLessonPlan', 'submitLessonPlan'])('preserves nullable authors and school/owner boundaries for %s', async action => {
    tables.school_educators[0].account_status = 'active';
    tables.organizations[0].admin_id = 'actor';
    tables.lesson_plans = [
      { id: 'admin-plan', educator_id: null, class_id: 'assigned' },
      { id: 'foreign-plan', educator_id: null, class_id: 'foreign-class' },
      { id: 'unscoped-plan', educator_id: null, class_id: null },
      { id: 'own-plan', educator_id: 'profile', class_id: 'assigned' },
      { id: 'legacy-plan', educator_id: 'profile', class_id: null },
    ];
    expect((await request(action, { id: 'foreign-plan' }, ['school_admin'], 'school-a', true)).status).toBe(404);
    expect((await request(action, { id: 'unscoped-plan' }, ['school_admin'], 'school-a', true)).status).toBe(404);
    expect((await request(action, { id: 'admin-plan' }, ['school_educator'], 'school-a', true)).status).toBe(403);
    expect(writes).toEqual([]);
    expect((await request(action, { id: 'admin-plan' }, ['school_admin'], 'school-a', true)).status).toBe(200);
    expect((await request(action, { id: 'own-plan' }, ['school_educator'], 'school-a', true)).status).toBe(200);
    expect((await request(action, { id: 'legacy-plan' }, ['school_educator'], 'school-a', true)).status).toBe(200);
  });
});

describe('educator learner action family', () => {
  it.each([
    ['get-learners-by-emails', { emails: ['learner@example.invalid'] }, [{ id: 'learner-record' }]],
    ['fetch-learner-projects', { learnerId: 'learner-record' }, [{ id: 'project' }]],
    ['fetch-learner-certificates', { learnerId: 'learner-record' }, [{ id: 'certificate' }]],
    ['fetch-learners-by-ids', { ids: ['learner-record'] }, [{ id: 'learner-record' }]],
    ['fetch-learners-with-filters', { filters: {} }, [{ id: 'learner-record' }]],
    ['fetch-classes-by-ids', { ids: ['assigned'] }, [{ name: 'Current Class' }]],
    ['get-assigned-learner-ids', { assignmentId: 'assignment' }, ['learner-record']],
    ['fetch-learner-assignment-submissions', { learnerId: 'learner-record' }, [{ id: 'submission' }]],
    ['fetch-learner-profiles-data', { schoolId: 'school-a', classIds: ['assigned'] }, { departments: ['Science'], years: ['10'] }],
    ['get-educator-learners', { educatorType: 'school', schoolId: 'school-a', assignedClassIds: [] }, [{ id: 'learner-user' }]],
  ])('preserves authorized data and response shape for %s', async (action, params, data) => {
    const response = await request(String(action), params as Row);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data });
    expect(writes).toEqual([]);
  });
  it.each([
    ['get-learners-by-emails', { emails: ['learner@example.invalid', 'foreign@example.invalid'] }],
    ['fetch-learner-projects', { learnerId: 'foreign' }],
    ['fetch-learner-certificates', { learnerId: 'unassigned' }],
    ['fetch-learners-by-ids', { ids: ['learner-record', 'foreign'] }],
    ['fetch-learners-with-filters', { filters: { school_id: 'school-b' } }],
    ['fetch-classes-by-ids', { ids: ['assigned', 'foreign-class'] }],
    ['get-assigned-learner-ids', { assignmentId: 'foreign-assignment' }],
    ['fetch-learner-assignment-submissions', { learnerId: 'foreign-user' }],
    ['fetch-learner-profiles-data', { classIds: ['other'] }],
    ['get-educator-learners', { educatorType: 'college', collegeId: 'college-a' }],
    ['get-user-by-id', { ids: ['foreign'] }],
  ])('denies forged references for %s', async (action, params) => {
    expect((await request(String(action), params as Row)).status).toBe(403);
    expect(writes).toEqual([]);
  });
  it.each(['fetch-learner-projects', 'fetch-learner-certificates'])('resolves the supported user namespace to the record foreign key for %s', async action => {
    const response = await request(action, { learnerId: 'learner-user' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: [{ learner_id: 'learner-record' }] });
  });
  it('uses the user foreign key for assignment submissions and excludes foreign assignment history', async () => {
    expect(await (await request('fetch-learner-assignment-submissions', { learnerId: 'learner-user' })).json()).toMatchObject({ data: [{ id: 'submission', learner_id: 'learner-user' }] });
  });
  it('rejects ambiguous references within the authorized cohort', async () => {
    tables.learners.push({ id: 'learner-user', user_id: 'different-user', school_id: 'school-a', school_class_id: 'assigned', is_deleted: false });
    expect((await request('fetch-learner-projects', { learnerId: 'learner-user' })).status).toBe(403);
  });
  it('does not let forged internal scope fields or duplicate foreign emails expand the cohort', async () => {
    tables.learners[2].email = 'learner@example.invalid';
    const response = await request('get-learners-by-emails', { emails: ['learner@example.invalid'], authorizedLearnerIds: ['foreign'] });
    expect(await response.json()).toMatchObject({ data: [{ id: 'learner-record' }] });
  });
  it('preserves class-array, department, year and search filters used by learner selection', async () => {
    const response = await request('fetch-learners-with-filters', { filters: { school_class_id: ['assigned'], branch_field: 'Science', grade: '10', search: 'Current', limit: 1 } });
    expect(await response.json()).toMatchObject({ data: [{ id: 'learner-record' }] });
  });
  it('retains authorized class-name reads for archived classes without granting another class', async () => {
    tables.school_classes[0].account_status = 'inactive';
    expect((await request('fetch-classes-by-ids', { ids: ['assigned'] })).status).toBe(200);
    expect((await request('fetch-classes-by-ids', { ids: ['other'] })).status).toBe(403);
  });
  it.each([{ ids: [] }, { ids: 'learner-record' }])('rejects malformed batches %j', async params => {
    expect((await request('fetch-learners-by-ids', params)).status).toBe(400);
  });
  it('preserves college cohort reads and explicitly rejects school assignment actions in college context', async () => {
    const response = await request('get-educator-learners', { educatorType: 'college', collegeId: 'college-a', assignedClassIds: [] }, ['college_educator'], 'college-a');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: [{ id: 'college-user' }] });
    expect((await request('get-assigned-learner-ids', { assignmentId: 'assignment' }, ['college_educator'], 'college-a')).status).toBe(403);
  });
  it('retains the academic administrator cohort while excluding foreign school rows', async () => {
    const response = await request('fetch-learners-with-filters', { filters: {} }, ['school_admin']);
    expect(await response.json()).toMatchObject({ data: [{ id: 'learner-record' }, { id: 'unassigned' }] });
  });
  it('keeps course owner and co-educator names available with a fixed public projection', async () => {
    const response = await request('get-user-by-id', { ids: ['actor', 'colleague'], select: 'id, firstName, lastName' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(expect.objectContaining({ data: [
      { id: 'actor', firstName: 'Current', lastName: 'Educator' },
      { id: 'colleague', firstName: 'Shared', lastName: 'Educator' },
    ] }));
    expect((await request('get-user-by-id', { ids: ['actor'], select: '*' })).status).toBe(400);
  });
  it('surfaces scope lookup failures instead of returning an unscoped success', async () => {
    failing = 'school_educator_class_assignments';
    expect((await request('fetch-learners-with-filters', { filters: {} })).status).toBe(500);
    expect(writes).toEqual([]);
  });
});

describe('educator action data authorization through the actual dispatcher', () => {
  it.each(['learner', 'recruiter'])('denies the wrong role %s before obtaining a privileged client', async role => {
    expect((await request('db-select', { table: 'learners' }, [role])).status).toBe(403);
    expect(mocks.client).not.toHaveBeenCalled();
  });
  it('limits unfiltered reads to the authenticated school and assigned classes', async () => {
    const response = await request('db-select', { table: 'learners', select: 'id,user_id' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: [{ id: 'learner-record' }] });
  });
  it('returns no learners to educators with no class assignment', async () => {
    tables.school_educator_class_assignments = [];
    expect(await (await request('db-select', { table: 'learners' })).json()).toMatchObject({ data: [] });
  });
  it('continues membership pagination when the server caps pages below the requested range', async () => {
    pageCap = 1;
    tables.learners.push({ id: 'later-learner', user_id: 'later-user', school_id: 'school-a', school_class_id: 'assigned', is_deleted: false });
    tables.projects.push({ id: 'later-project', learner_id: 'later-learner' });
    const response = await request('db-update', { table: 'projects', values: { approval_status: 'rejected' }, filters: { id: { eq: 'later-project' } } });
    expect(response.status).toBe(200);
    expect(tables.projects[2].approval_status).toBe('rejected');
  });
  it('uses the verified college profile for college activity scope', async () => {
    const response = await request('db-select', { table: 'learners' }, ['college_educator'], 'college-a');
    expect(await response.json()).toMatchObject({ data: [{ id: 'college-learner' }] });
  });
  it.each(['projects', 'trainings', 'certificates'])('allows canonical owned learner activity reads for %s', async table => {
    const response = await request('db-select', { table, filters: { learner_id: { in: ['learner-record'] } } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: [{ learner_id: 'learner-record' }] });
  });
  it.each([{ school_id: { eq: 'school-b' } }, { learner_id: { in: ['foreign'] } }, { learner_id: { eq: 'foreign' } }])('rejects forged scope %j', async filters => {
    expect((await request('db-select', { table: 'projects', filters })).status).toBe(403);
  });
  it('rejects relational projections that could escape the scoped row contract', async () => {
    expect((await request('db-select', { table: 'projects', select: '*,learners(*)' })).status).toBe(400);
  });
  it('denies mismatched active organization and database failures without writes', async () => {
    expect((await request('db-select', { table: 'learners' }, ['school_educator'], 'school-b')).status).toBe(403);
    failing = 'school_educators';
    expect((await request('db-select', { table: 'learners' })).status).toBe(500);
    expect(writes).toEqual([]);
  });
  it.each(['projects', 'trainings', 'certificates'])('preserves the scoped educator approval workflow for %s', async table => {
    const id = String(tables[table][0].id);
    expect((await request('db-update', { table, values: { approval_status: 'sent_to_admin', approval_notes: 'Reviewed' }, filters: { id: { eq: id } } })).status).toBe(200);
    expect(tables[table][0].approval_status).toBe('sent_to_admin');
  });
  it('denies foreign activity updates and owner-column changes before writing', async () => {
    expect((await request('db-update', { table: 'projects', values: { approval_status: 'rejected' }, filters: { id: { eq: 'foreign-project' } } })).status).toBe(403);
    expect((await request('db-update', { table: 'projects', values: { approval_status: 'rejected', learner_id: 'foreign' }, filters: { id: { eq: 'project' } } })).status).toBe(400);
    expect(writes).toEqual([]);
  });
  it('allows own profile editing but denies foreign profile and identity-column writes', async () => {
    expect((await request('update-educator-table', { table: 'school_educators', values: { first_name: 'Updated' }, id: 'actor@example.invalid', idField: 'email' })).status).toBe(200);
    writes = [];
    expect((await request('update-educator-table', { table: 'school_educators', values: { first_name: 'Forged' }, id: 'foreign@example.invalid', idField: 'email' })).status).toBe(403);
    expect((await request('save-educator-profile', { userId: 'actor', isCollege: false, updates: { school_id: 'school-b' } })).status).toBe(400);
    expect(writes).toEqual([]);
  });
  it.each(['save-educator-profile', 'update-educator-media', 'remove-educator-media', 'update-educator-metadata', 'remove-experience-letter'])('denies foreign ownership for %s', async action => {
    expect((await request(action, { userId: 'foreign', table: 'school_educators' })).status).toBe(403);
    expect(writes).toEqual([]);
  });
  it.each([
    ['save-educator-profile', { userId: 'actor', isCollege: false, updates: { first_name: 'Updated' } }],
    ['update-educator-media', { userId: 'actor', table: 'school_educators', field: 'photo_url', value: '/synthetic-photo.png' }],
    ['remove-educator-media', { userId: 'actor', table: 'school_educators', field: 'photo_url' }],
    ['update-educator-metadata', { userId: 'actor', table: 'school_educators', key: 'preferences', value: { emailNotifications: false } }],
  ])('preserves authorized self-profile action %s', async (action, params) => {
    expect((await request(String(action), params as Row)).status).toBe(200);
  });
  it('requires active administrator membership and same-school targets for staff management', async () => {
    expect((await request('delete-school-educator', { id: 'profile' })).status).toBe(403);
    expect((await request('delete-school-educator', { id: 'foreign-profile' }, ['school_admin'])).status).toBe(403);
    expect(writes).toEqual([]);
    expect((await request('update-school-educator', { id: 'profile', values: { first_name: 'Updated' } }, ['school_admin'])).status).toBe(200);
  });
  it('allows scoped staff creation/deletion while denying tenant and membership substitution', async () => {
    expect((await request('create-school-educator', { values: { first_name: 'New', school_id: 'school-b' } }, ['school_admin'])).status).toBe(403);
    expect((await request('create-school-educator', { values: { first_name: 'New', user_id: 'foreign' } }, ['school_admin'])).status).toBe(403);
    expect(writes).toEqual([]);
    expect((await request('create-school-educator', { values: { first_name: 'New' } }, ['school_admin'])).status).toBe(200);
    expect(tables.school_educators[2].school_id).toBe('school-a');
    expect((await request('delete-school-educator', { id: 'profile' }, ['school_admin'])).status).toBe(200);
  });
  it('rejects missing academic context and inactive administrator membership', async () => {
    expect((await request('db-select', { table: 'learners' }, ['school_educator'], '')).status).toBe(403);
    tables.organization_members = [];
    expect((await request('delete-school-educator', { id: 'profile' }, ['school_admin'])).status).toBe(403);
    expect(writes).toEqual([]);
  });
  it('preserves college self-profile edits and college photo metadata updates', async () => {
    expect((await request('save-educator-profile', { userId: 'actor', isCollege: true, updates: { first_name: 'Updated', metadata: { bio: 'Synthetic biography' } } }, ['college_educator'], 'college-a')).status).toBe(200);
    expect((await request('update-educator-metadata', { userId: 'actor', table: 'college_lecturers', key: 'photo_url', value: '/synthetic-photo.png' }, ['college_educator'], 'college-a')).status).toBe(200);
    expect(tables.college_lecturers[0].metadata).toMatchObject({ bio: 'Synthetic biography', photo_url: '/synthetic-photo.png' });
  });
});


describe('educator school assignment authorization', () => {
  beforeEach(() => {
    tables.college_lecturers = [];
    tables.school_educators.push({ id: 'colleague-profile', user_id: 'colleague', school_id: 'school-a' });
    tables.assignments[0].total_points = 100;
    tables.assignments.push({ assignment_id: 'colleague-assignment', educator_id: 'colleague-profile', school_class_id: 'assigned', total_points: 100, is_deleted: false },
      { assignment_id: 'classless-assignment', educator_id: 'profile', school_class_id: null, total_points: 100, is_deleted: false });
    for (const row of tables.learner_assignments) row.learner_assignment_id = row.id;
    tables.learner_assignments[0].status = 'submitted';
    tables.assignment_attachments = [
      { attachment_id: 'instruction', assignment_id: 'assignment', file_name: 'instructions.pdf' },
      { attachment_id: 'submission-file', assignment_id: 'assignment', file_name: 'LEARNER:submission:answer.pdf' },
      { attachment_id: 'foreign-file', assignment_id: 'foreign-assignment', file_name: 'foreign.pdf' },
      { attachment_id: 'foreign-recipient-file', assignment_id: 'assignment', file_name: 'LEARNER:foreign-recipient:answer.pdf' },
    ];
  });
  it('denies another educator in the same assigned class but retains administrator school scope', async () => {
    expect((await request('get-assignment-by-id', { assignmentId: 'colleague-assignment' })).status).toBe(403);
    expect((await request('get-assignment-by-id', { assignmentId: 'colleague-assignment' }, ['school_admin'])).status).toBe(200);
    expect((await request('get-assignment-by-id', { assignmentId: 'foreign-assignment' }, ['school_admin'])).status).toBe(403);
  });
  it('retains owned classless assignments and excludes deleted assignments', async () => {
    expect((await request('get-assignment-by-id', { assignmentId: 'classless-assignment' })).status).toBe(200);
    tables.assignments[0].is_deleted = true;
    expect((await request('get-assignment-by-id', { assignmentId: 'assignment' })).status).toBe(403);
  });
  it('rejects a foreign assignment before updating it', async () => {
    expect((await request('update-assignment', { assignmentId: 'foreign-assignment', updates: { title: 'Forged' } })).status).toBe(403);
    expect(writes).toEqual([]);
  });
  it('rejects a forged creator before inserting', async () => {
    expect((await request('create-assignment', { assignmentData: { title: 'Forged', educator_id: 'foreign-profile' } })).status).toBe(403);
    expect(writes).toEqual([]);
  });
});


describe('educator assignment references and mutations', () => {
  const base = { title: 'Synthetic assignment', course_name: 'Synthetic course', educator_id: 'profile', total_points: 100, due_date: '2099-01-01T00:00:00Z', school_class_id: 'assigned', assign_classes: 'assigned' };
  beforeEach(() => {
    tables.college_lecturers = [];
    tables.assignments[0].total_points = 100;
    tables.learner_assignments.forEach(row => { row.learner_assignment_id = row.id; row.status = 'submitted'; });
    tables.assignment_attachments = [
      { attachment_id: 'instruction', assignment_id: 'assignment', file_name: 'instructions.pdf' },
      { attachment_id: 'submission-file', assignment_id: 'assignment', file_name: 'LEARNER:submission:answer.pdf' },
      { attachment_id: 'foreign-file', assignment_id: 'foreign-assignment', file_name: 'foreign.pdf' },
      { attachment_id: 'foreign-recipient-file', assignment_id: 'assignment', file_name: 'LEARNER:foreign-recipient:answer.pdf' },
    ];
  });
  it.each([
    ['get-educator-assigned-class-ids', { educatorId: 'profile' }],
    ['create-assignment', { assignmentData: base }],
    ['create-assignments-for-classes', { baseData: base, classIds: ['assigned'] }],
    ['get-assignments-by-educator', { educatorId: 'profile' }],
    ['get-assignment-by-id', { assignmentId: 'assignment' }],
    ['update-assignment', { assignmentId: 'assignment', updates: { title: 'Updated', educator_id: 'profile' } }],
    ['delete-assignment', { assignmentId: 'assignment' }],
    ['add-assignment-attachment', { assignmentId: 'assignment', attachmentData: { file_name: 'instructions.pdf' } }],
    ['remove-assignment-attachment', { attachmentId: 'instruction' }],
    ['assign-to-learners', { assignmentId: 'assignment', learnerIds: ['learner-record'] }],
    ['get-assignment-learners', { assignmentId: 'assignment' }],
    ['grade-assignment', { learnerAssignmentId: 'submission', gradingData: { grade_received: 0, instructor_feedback: 'Reviewed' } }],
    ['get-assignment-statistics', { assignmentId: 'assignment' }],
    ['get-assignment-attachments', { assignmentId: 'assignment', fileNamePattern: 'LEARNER:%' }],
    ['get-attachment-by-id', { attachmentId: 'instruction' }],
    ['get-assignment-with-attachments', { assignmentId: 'assignment' }],
  ])('preserves authorized operation %s', async (action, params) => {
    const response = await request(String(action), params as Row);
    expect(response.status).toBe(200);
  });
  it.each([
    ['get-educator-assigned-class-ids', { educatorId: 'foreign-profile' }],
    ['create-assignment', { assignmentData: { ...base, educator_id: 'foreign-profile' } }],
    ['create-assignment', { assignmentData: { ...base, school_class_id: 'other', assign_classes: 'other' } }],
    ['create-assignments-for-classes', { baseData: base, classIds: ['assigned', 'foreign-class'] }],
    ['get-assignments-by-educator', { educatorId: 'foreign-profile' }],
    ['get-assignment-by-id', { assignmentId: 'foreign-assignment' }],
    ['update-assignment', { assignmentId: 'foreign-assignment', updates: { title: 'Forged' } }],
    ['update-assignment', { assignmentId: 'assignment', updates: { educator_id: 'foreign-profile' } }],
    ['update-assignment', { assignmentId: 'assignment', updates: { school_class_id: 'other' } }],
    ['delete-assignment', { assignmentId: 'foreign-assignment' }],
    ['add-assignment-attachment', { assignmentId: 'foreign-assignment', attachmentData: { file_name: 'forged.pdf' } }],
    ['add-assignment-attachment', { assignmentId: 'assignment', attachmentData: { file_name: 'LEARNER:foreign-recipient:forged.pdf' } }],
    ['remove-assignment-attachment', { attachmentId: 'foreign-file' }],
    ['remove-assignment-attachment', { attachmentId: 'foreign-recipient-file' }],
    ['assign-to-learners', { assignmentId: 'assignment', learnerIds: ['learner-record', 'foreign'] }],
    ['assign-to-learners', { assignmentId: 'assignment', learnerIds: ['unassigned'] }],
    ['get-assignment-learners', { assignmentId: 'foreign-assignment' }],
    ['grade-assignment', { learnerAssignmentId: 'foreign-submission', gradingData: { grade_received: 10 } }],
    ['grade-assignment', { learnerAssignmentId: 'foreign-recipient', gradingData: { grade_received: 10 } }],
    ['grade-assignment', { learnerAssignmentId: 'submission', gradingData: { grade_received: 10, graded_by: 'foreign' } }],
    ['get-assignment-statistics', { assignmentId: 'foreign-assignment' }],
    ['get-assignment-attachments', { assignmentId: 'foreign-assignment' }],
    ['get-attachment-by-id', { attachmentId: 'foreign-file' }],
    ['get-assignment-with-attachments', { assignmentId: 'foreign-assignment' }],
  ])('rejects forged operation %s before writes', async (action, params) => {
    expect((await request(String(action), { ...params, authorizedAssignmentIds: ['foreign-assignment'], authorizedLearnerUserIds: ['foreign-user'], authorizedAttachmentIds: ['foreign-file'] })).status).toBe(403);
    expect(writes).toEqual([]);
  });
  it.each([
    ['update-assignment', { assignmentId: 'assignment', updates: { assignment_id: 'replacement' } }],
    ['update-assignment', { assignmentId: 'assignment', updates: { is_deleted: false } }],
    ['update-assignment', { assignmentId: 'assignment', updates: { total_points: 0 } }],
    ['update-assignment', { assignmentId: 'assignment', updates: { school_class_id: null, assign_classes: 'assigned' } }],
    ['create-assignment', { assignmentData: [] }],
    ['create-assignment', { assignmentData: { ...base, school_class_id: ['assigned'] } }],
    ['assign-to-learners', { assignmentId: 'assignment', learnerIds: [] }],
    ['grade-assignment', { learnerAssignmentId: 'submission', gradingData: { grade_received: 101 } }],
    ['grade-assignment', { learnerAssignmentId: 'submission', gradingData: { grade_received: -1 } }],
    ['grade-assignment', { learnerAssignmentId: 'submission', gradingData: { grade_received: '10' } }],
    ['grade-assignment', { learnerAssignmentId: 'submission', gradingData: { grade_received: 10, status: 'todo' } }],
    ['get-assignment-attachments', { assignmentId: 'assignment', fileNamePattern: [] }],
  ])('rejects malformed or system-field input %s', async (action, params) => {
    expect((await request(String(action), params as Row)).status).toBe(400);
    expect(writes).toEqual([]);
  });
  it('creates each class assignment under the authenticated educator and preserves intended update fields', async () => {
    const response = await request('create-assignments-for-classes', { baseData: base, classIds: ['assigned'] });
    expect(response.status).toBe(200);
    expect(tables.assignments.at(-1)).toMatchObject({ educator_id: 'profile', school_class_id: 'assigned', assign_classes: 'assigned' });
    expect((await request('update-assignment', { assignmentId: 'assignment', updates: { title: 'Updated' } })).status).toBe(200);
    expect(tables.assignments[0]).toMatchObject({ educator_id: 'profile', title: 'Updated' });
    expect(tables.assignments[1].title).toBeUndefined();
  });
  it('soft deletes the selected assignment and removes only an authorized attachment', async () => {
    expect((await request('remove-assignment-attachment', { attachmentId: 'instruction' })).status).toBe(200);
    expect(tables.assignment_attachments.map(row => row.attachment_id)).toEqual(['submission-file', 'foreign-file', 'foreign-recipient-file']);
    expect((await request('delete-assignment', { assignmentId: 'assignment' })).status).toBe(200);
    expect(tables.assignments[0].is_deleted).toBe(true);
    expect(tables.assignments[1].is_deleted).toBe(false);
  });
  it('retains later assigned classes under a smaller server page cap', async () => {
    pageCap = 1;
    tables.school_educator_class_assignments.push({ educator_id: 'profile', class_id: 'other' });
    tables.learners.push({ id: 'later-record', user_id: 'later-user', school_id: 'school-a', school_class_id: 'other', is_deleted: false });
    const response = await request('create-assignments-for-classes', { baseData: { ...base, school_class_id: 'other', assign_classes: 'other' }, classIds: ['other'] });
    expect(response.status).toBe(200);
    expect(tables.assignments.at(-1)).toMatchObject({ educator_id: 'profile', school_class_id: 'other' });
  });
  it('continues assignment and file scope enumeration across server page caps', async () => {
    pageCap = 1;
    expect(await (await request('get-assignment-attachments', { assignmentId: 'assignment' })).json()).toMatchObject({ data: [{ attachment_id: 'instruction' }, { attachment_id: 'submission-file' }] });
  });
  it('stores the authenticated grading subject and does not alter another recipient', async () => {
    expect((await request('grade-assignment', { learnerAssignmentId: 'submission', gradingData: { grade_received: 75 } })).status).toBe(200);
    expect(tables.learner_assignments[0]).toMatchObject({ grade_received: 75, graded_by: 'actor', status: 'graded' });
    expect(tables.learner_assignments[2].grade_received).toBeUndefined();
  });
  it('maps record IDs to unique user IDs and detects existing allocations in the same namespace', async () => {
    expect(await (await request('assign-to-learners', { assignmentId: 'assignment', learnerIds: ['learner-record', 'learner-record'] })).json()).toMatchObject({ data: [] });
    expect(writes).toEqual([]);
    tables.learner_assignments = [];
    expect((await request('assign-to-learners', { assignmentId: 'assignment', learnerIds: ['learner-record', 'learner-record'] })).status).toBe(200);
    expect(tables.learner_assignments).toEqual([{ assignment_id: 'assignment', learner_id: 'learner-user', status: 'todo', priority: 'medium' }]);
  });
  it('rejects unlinked learners instead of silently dropping a recipient', async () => {
    tables.learners[0].user_id = null;
    expect((await request('assign-to-learners', { assignmentId: 'assignment', learnerIds: ['learner-record'] })).status).toBe(400);
    expect(writes).toEqual([]);
  });
  it('filters foreign recipients from both submission lists and statistics', async () => {
    const list = await (await request('get-assignment-learners', { assignmentId: 'assignment' })).json();
    expect(list).toMatchObject({ data: [{ learner_id: 'learner-user' }] });
    expect(JSON.stringify(list)).not.toContain('foreign-recipient');
    expect(await (await request('get-assignment-statistics', { assignmentId: 'assignment' })).json()).toMatchObject({ data: { total: 1, submitted: 1 } });
  });
  it.each(['get-assignment-by-id', 'get-assignment-with-attachments', 'get-assignments-by-educator', 'get-assignment-attachments'])('filters foreign submission files from %s', async action => {
    const result = await (await request(action, { assignmentId: 'assignment', educatorId: 'profile' })).json();
    expect(JSON.stringify(result)).toContain('submission-file');
    expect(JSON.stringify(result)).toContain('instruction');
    expect(JSON.stringify(result)).not.toContain('foreign-recipient-file');
    expect(JSON.stringify(result)).not.toContain('foreign-file');
  });
  it('surfaces allocation lookup errors without inserting substitute rows', async () => {
    failOnRead = { table: 'learner_assignments', number: 1 };
    expect((await request('assign-to-learners', { assignmentId: 'assignment', learnerIds: ['learner-record'] })).status).toBe(500);
    expect(writes).toEqual([]);
  });
  it('keeps college educators on their institution-owned assignment boundary', async () => {
    tables.college_lecturers = [{ id: 'college-profile', user_id: 'actor', collegeId: 'college-a' }];
    expect((await request('create-assignment', { assignmentData: base }, ['college_educator'], 'college-a')).status).toBe(403);
    expect(writes).toEqual([]);
  });
  it('rejects a mismatched active organization', async () => {
    expect((await request('get-assignment-by-id', { assignmentId: 'assignment' }, ['school_educator'], 'school-b')).status).toBe(403);
    expect(writes).toEqual([]);
  });
});


describe('review fixes across parallel APIs and capped responses', () => {
  beforeEach(() => {
    tables.college_lecturers = [];
    tables.assignments[0].total_points = 100;
    tables.learner_assignments.forEach(row => { row.learner_assignment_id = row.id; row.assignments = { assignment_id: row.assignment_id }; });
    tables.assignment_attachments = [
      { attachment_id: 'instruction-a', assignment_id: 'assignment', file_name: 'a.pdf' },
      { attachment_id: 'instruction-b', assignment_id: 'assignment', file_name: 'b.pdf' },
      { attachment_id: 'foreign-file', assignment_id: 'foreign-assignment', file_name: 'foreign.pdf' },
    ];
  });
  it('returns only verified assigned school metadata and rejects a foreign profile', async () => {
    expect((await request('get-educator-school-and-classes', { educatorId: 'foreign-profile' })).status).toBe(403);
    expect(await (await request('get-educator-school-and-classes', { educatorId: 'profile' })).json()).toMatchObject({ data: { school_id: 'school-a', classes: [{ id: 'assigned' }] } });
  });
  it.each(['get-assignment-by-id', 'get-assignment-with-attachments', 'get-assignments-by-educator', 'get-assignment-attachments'])('returns all authorized files with caps on every read for %s', async action => {
    pageCap = 1;
    const response = await request(action, { assignmentId: 'assignment', educatorId: 'profile' });
    expect(response.status).toBe(200);
    const serialized = JSON.stringify(await response.json());
    expect(serialized).toContain('instruction-a'); expect(serialized).toContain('instruction-b');
    expect(serialized).not.toContain('foreign-file');
  });
  it.each(['learner', 'recruiter', 'school_educator'])('denies a foreign assignment upload through copilot for %s', async role => {
    expect((await request('uploadInstructionFile', { assignmentId: 'foreign-assignment', fileName: 'forged.pdf' }, [role], 'school-a', true)).status).toBe(403);
    expect(writes).toEqual([]);
  });
  it.each([
    ['educatorGetAssignments', { educatorId: 'foreign-profile' }],
    ['getAssignmentLearners', { assignmentId: 'foreign-assignment' }],
    ['gradeAssignment', { learnerAssignmentId: 'foreign-submission', gradingData: { grade_received: 10 } }],
    ['deleteInstructionFile', { attachmentId: 'foreign-file' }],
  ])('denies the parallel educator operation %s for another owner', async (action, params) => {
    expect((await request(String(action), params as Row, ['school_educator'], 'school-a', true)).status).toBe(403);
    expect(writes).toEqual([]);
  });
  it('preserves legitimate parallel educator uploads and grading with verified grader identity', async () => {
    expect((await request('uploadInstructionFile', { assignmentId: 'assignment', fileName: 'teacher.pdf' }, ['school_educator'], 'school-a', true)).status).toBe(200);
    expect(tables.assignment_attachments.at(-1)).toMatchObject({ assignment_id: 'assignment', file_name: 'teacher.pdf' });
    expect((await request('gradeAssignment', { learnerAssignmentId: 'submission', gradingData: { grade_received: 80 } }, ['school_educator'], 'school-a', true)).status).toBe(200);
    expect(tables.learner_assignments[0]).toMatchObject({ grade_received: 80, graded_by: 'actor' });
  });
});

describe('parallel learner assignment self-service', () => {
  const call = (action: string, params: Row) => request(action, params, ['learner'], 'school-a', true);
  beforeEach(() => {
    tables.learners.push({ id: 'self-record', user_id: 'actor', is_deleted: false });
    tables.learner_assignments.forEach(row => { row.learner_assignment_id = row.id; row.assignments = { assignment_id: row.assignment_id }; });
    tables.learner_assignments.push({ learner_assignment_id: 'self-submission', learner_id: 'actor', assignment_id: 'assignment', is_deleted: false, assignments: { assignment_id: 'assignment' } });
    tables.assignment_attachments = [
      { attachment_id: 'own-file', assignment_id: 'assignment', file_name: 'LEARNER:self-submission:answer.pdf' },
      { attachment_id: 'other-file', assignment_id: 'assignment', file_name: 'LEARNER:submission:answer.pdf' },
      { attachment_id: 'instruction', assignment_id: 'assignment', file_name: 'instructions.pdf' },
    ];
  });
  it.each([
    ['getAssignmentsByLearnerId', { learnerId: 'self-record' }],
    ['getAssignmentsByStatus', { learnerId: 'actor', status: 'todo' }],
    ['getAssignmentsByDateRange', { learnerId: 'actor', startDate: '2000-01-01', endDate: '2099-01-01' }],
    ['getAssignmentStats', { learnerId: 'self-record' }],
    ['updateAssignmentStatus', { learnerAssignmentId: 'self-submission', newStatus: 'todo' }],
    ['getAssignmentWithAttachments', { learnerId: 'actor', assignmentId: 'assignment' }],
    ['getLearnerAssignment', { learnerId: 'actor', assignmentId: 'assignment' }],
    ['deleteLearnerAssignment', { learnerAssignmentId: 'self-submission' }],
    ['submitAssignment', { learnerAssignmentId: 'self-submission', submissionData: { submission_type: 'text', submission_content: 'Answer' } }],
    ['updateLearnerAssignment', { learnerAssignmentId: 'self-submission', updateData: { priority: 'high' } }],
    ['getLearnerSubmissionFiles', { assignmentId: 'assignment', learnerAssignmentId: 'self-submission' }],
    ['getAssignmentWithFiles', { learnerId: 'actor', assignmentId: 'assignment' }],
    ['deleteLearnerSubmissionFile', { learnerAssignmentId: 'self-submission', attachmentId: 'own-file' }],
    ['submitAssignmentWithStagedFiles', { learnerAssignmentId: 'self-submission', assignmentId: 'assignment', files: [{ name: 'answer.pdf', url: 'https://synthetic.invalid/answer.pdf' }] }],
  ])('preserves authorized self operation %s', async (action, params) => {
    expect((await call(String(action), params as Row)).status).toBe(200);
  });
  it.each([
    ['getAssignmentsByLearnerId', { learnerId: 'learner-record' }],
    ['getAssignmentsByStatus', { learnerId: 'learner-user', status: 'todo' }],
    ['getAssignmentsByDateRange', { learnerId: 'learner-user' }],
    ['getAssignmentStats', { learnerId: 'learner-record' }],
    ['updateAssignmentStatus', { learnerAssignmentId: 'submission', newStatus: 'todo' }],
    ['getAssignmentWithAttachments', { learnerId: 'actor', assignmentId: 'foreign-assignment' }],
    ['getLearnerAssignment', { learnerId: 'learner-user', assignmentId: 'assignment' }],
    ['deleteLearnerAssignment', { learnerAssignmentId: 'submission' }],
    ['submitAssignment', { learnerAssignmentId: 'submission', submissionData: { submission_content: 'Forged' } }],
    ['updateLearnerAssignment', { learnerAssignmentId: 'submission', updateData: { priority: 'high' } }],
    ['getLearnerSubmissionFiles', { assignmentId: 'assignment', learnerAssignmentId: 'submission' }],
    ['getAssignmentWithFiles', { learnerId: 'learner-user', assignmentId: 'assignment' }],
    ['deleteLearnerSubmissionFile', { learnerAssignmentId: 'self-submission', attachmentId: 'other-file' }],
    ['submitAssignmentWithStagedFiles', { learnerAssignmentId: 'self-submission', assignmentId: 'foreign-assignment', files: [{ name: 'forged.pdf' }] }],
  ])('rejects foreign references for %s before writes', async (action, params) => {
    expect((await call(String(action), params as Row)).status).toBe(403); expect(writes).toEqual([]);
  });
  it.each(['grade_received', 'graded_by', 'learner_id', 'assignment_id'])('rejects learner mass assignment of %s', async key => {
    expect((await call('updateLearnerAssignment', { learnerAssignmentId: 'self-submission', updateData: { [key]: 'forged' } })).status).toBe(400);
    expect(writes).toEqual([]);
  });
  it('does not leak another learner file through nested detail', async () => {
    const result = await (await call('getAssignmentWithAttachments', { learnerId: 'actor', assignmentId: 'assignment' })).json();
    expect(JSON.stringify(result)).toContain('own-file'); expect(JSON.stringify(result)).not.toContain('other-file');
  });
});


describe('parallel educator assignment data fetchers', () => {
  beforeEach(() => {
    tables.college_lecturers = [];
    tables.learner_assignments.forEach(row => { row.learner_assignment_id = row.id; });
  });
  it.each(['getLearnersWithAssignments', 'getLearnerWithAssignments', 'getAssignmentsWithStats'])('keeps %s within both assignment and learner scope under capped reads', async action => {
    pageCap = 1;
    const response = await request(action, { learnerId: 'learner-record' }, ['school_educator'], 'school-a', true);
    expect(response.status).toBe(200);
    const payload = await response.json();
    const result = JSON.stringify(payload);
    if (action === 'getAssignmentsWithStats') expect(payload).toMatchObject({ data: [{ stats: { totallearners: 1 } }] });
    else expect(result).toContain('"learner_assignment_id":"submission"');
    expect(result).not.toContain('foreign-submission');
    expect(result).not.toContain('foreign-recipient');
    expect(result).not.toContain('foreign-assignment');
  });
  it.each(['getLearnersWithAssignments', 'getLearnerWithAssignments', 'getAssignmentsWithStats'])('rejects learner-role access to educator data fetcher %s', async action => {
    expect((await request(action, { learnerId: 'learner-record' }, ['learner'], 'school-a', true)).status).toBe(403);
  });
  it('rejects a foreign learner reference and a foreign statistics owner', async () => {
    expect((await request('getLearnerWithAssignments', { learnerId: 'foreign' }, ['school_educator'], 'school-a', true)).status).toBe(403);
    expect((await request('getAssignmentsWithStats', { educatorId: 'foreign-profile' }, ['school_educator'], 'school-a', true)).status).toBe(403);
  });
  it('surfaces data-fetcher read failure instead of returning empty success', async () => {
    failing = 'learner_assignments';
    expect((await request('getLearnersWithAssignments', {}, ['school_educator'], 'school-a', true)).status).toBe(500);
  });
});


it('preserves authorized submission files in the parallel educator learner detail', async () => {
  tables.college_lecturers = [];
  tables.learner_assignments.forEach(row => { row.learner_assignment_id = row.id; });
  tables.assignment_attachments = [
    { attachment_id: 'own-submission-file', assignment_id: 'assignment', file_name: 'LEARNER:submission:answer.pdf' },
    { attachment_id: 'foreign-submission-file', assignment_id: 'assignment', file_name: 'LEARNER:foreign-recipient:answer.pdf' },
  ];
  pageCap = 1;
  const response = await request('getAssignmentLearners', { assignmentId: 'assignment' }, ['school_educator'], 'school-a', true);
  expect(response.status).toBe(200);
  const result = JSON.stringify(await response.json());
  expect(result).toContain('own-submission-file');
  expect(result).not.toContain('foreign-submission-file');
});

describe('educator_ai gate on buildEducatorContext only', () => {
  it('denies AI-chat context with FEATURE_ACCESS_DENIED when educator_ai is not granted', async () => {
    mocks.subscriptionAccess.mockResolvedValue(new Response(JSON.stringify({ error: { code: 'FEATURE_ACCESS_DENIED' } }), { status: 403 }));
    const response = await request('buildEducatorContext', { educatorId: 'actor' }, ['school_educator'], 'school-a', true);
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe('FEATURE_ACCESS_DENIED');
    expect(mocks.subscriptionAccess).toHaveBeenCalledWith(expect.objectContaining({
      actorId: 'actor', subject: { kind: 'organization', id: 'school-a' }, feature: { key: 'educator_ai' },
    }));
  });

  it('allows AI-chat context when educator_ai is granted', async () => {
    const response = await request('buildEducatorContext', { educatorId: 'actor' }, ['school_educator'], 'school-a', true);
    expect(response.status).toBe(200);
  });

  it('denies context for another educator before the entitlement check', async () => {
    mocks.subscriptionAccess.mockClear();
    const response = await request('buildEducatorContext', { educatorId: 'foreign' }, ['school_educator'], 'school-a', true);
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe('FORBIDDEN');
    expect(mocks.subscriptionAccess).not.toHaveBeenCalled();
  });
});

describe('copilot teacher and alternate lesson-plan school scope', () => {
  it('getTeachers ignores a foreign schoolId parameter', async () => {
    const response = await request('getTeachers', { schoolId: 'school-b' }, ['school_educator'], 'school-a', true);
    expect(response.status).toBe(200);
    const data = (await response.json()).data as Array<{ id: string; school_id: string }>;
    expect(data.map(row => row.id)).not.toContain('foreign-profile');
    expect(data.every(row => row.school_id === 'school-a')).toBe(true);
  });

  it('createTeacher by a non-admin educator is denied without writes', async () => {
    const response = await request('createTeacher', { teacherData: { first_name: 'New', school_id: 'school-b' } }, ['school_educator'], 'school-a', true);
    expect(response.status).toBe(403);
    expect(writes).toEqual([]);
  });

  it('createTeacher by a school admin forces the caller school', async () => {
    tables.organizations[0].admin_id = 'actor';
    const response = await request('createTeacher', { teacherData: { first_name: 'New', school_id: 'school-b' } }, ['school_admin'], 'school-a', true);
    expect(response.status).toBe(200);
    expect(tables.school_educators.at(-1)).toMatchObject({ first_name: 'New', school_id: 'school-a' });
  });

  it('lpDeleteLessonPlan denies a foreign-school plan and allows the owner', async () => {
    tables.school_educators[0].account_status = 'active';
    tables.lesson_plans = [
      { id: 'own-plan', educator_id: 'profile', class_id: 'assigned' },
      { id: 'foreign-plan', educator_id: 'foreign-profile', class_id: 'foreign-class' },
    ];
    expect((await request('lpDeleteLessonPlan', { id: 'foreign-plan' }, ['school_educator'], 'school-a', true)).status).toBe(404);
    expect(writes).toEqual([]);
    expect((await request('lpDeleteLessonPlan', { id: 'own-plan' }, ['school_educator'], 'school-a', true)).status).toBe(200);
    expect(tables.lesson_plans.map(row => row.id)).toEqual(['foreign-plan']);
  });

  it('lpCreateLessonPlan rejects a foreign educator_id', async () => {
    tables.school_educators[0].account_status = 'active';
    const response = await request('lpCreateLessonPlan', { lessonPlan: { educator_id: 'foreign-profile', title: 'X' } }, ['school_educator'], 'school-a', true);
    expect(response.status).toBe(400);
    expect(writes).toEqual([]);
  });

  it('getLearners returns only the authorized assigned cohort', async () => {
    const response = await request('getLearners', {}, ['school_educator'], 'school-a', true);
    expect(response.status).toBe(200);
    const data = (await response.json()).data as Array<{ id: string }>;
    expect(data.map(row => row.id)).toEqual(['learner-record']);
  });

  it('saveMentorNote overrides spoofed mentor identity with the session profile', async () => {
    tables.mentor_notes = [];
    const response = await request('saveMentorNote', {
      learner_id: 'learner-record', school_educator_id: 'foreign-profile', college_lecturer_id: 'spoofed',
    }, ['school_educator'], 'school-a', true);
    expect(response.status).toBe(200);
    expect(tables.mentor_notes[0]).toMatchObject({ learner_id: 'learner-record', school_educator_id: 'profile', college_lecturer_id: null });
  });

  it('saveMentorNote rejects a learner outside the educator scope', async () => {
    tables.mentor_notes = [];
    const response = await request('saveMentorNote', { learner_id: 'foreign' }, ['school_educator'], 'school-a', true);
    expect(response.status).toBe(403);
    expect(writes).toEqual([]);
  });
});
