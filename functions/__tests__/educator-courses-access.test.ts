import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedPagesContext } from '../lib/types';

const mocks = vi.hoisted(() => ({ client: vi.fn() }));
vi.mock('../lib/supabase', () => ({ getServiceClient: mocks.client }));
import * as courseHandlers from '../api/educator/handlers/courses';
const handlers = { ...courseHandlers };

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let writes: string[];
let reads: string[];
let unavailable: string | undefined;
const context = (roles: string[] = ['school_educator'], org = 'school-a'): AuthenticatedPagesContext => ({
  request: new Request('https://synthetic.invalid/api/educator/actions', { method: 'POST' }), env: {},
  params: {}, waitUntil: () => {}, next: async () => new Response(),
  data: { user: { sub: 'actor', email: 'actor@example.invalid', roles, org_id: org,
    products: [], membership_status: 'active', is_email_verified: true } },
});

// An isolated query engine applies actual predicates to records. Assertions on
// foreign rows and writes therefore detect removed/broken authorization filters.
function query(table: string) {
  const filters: ((row: Row) => boolean)[] = [];
  let mode: 'read' | 'insert' | 'update' | 'delete' = 'read';
  let payload: Row | Row[];
  let single = false;
  let bounds: [number, number] | undefined;
  const ordering: { key: string; ascending: boolean }[] = [];
  const builder = {
    select: () => builder,
    eq: (key: string, value: unknown) => { filters.push(row => row[key] === value); return builder; },
    is: (key: string, value: unknown) => { filters.push(row => (row[key] ?? null) === value); return builder; },
    in: (key: string, values: unknown[]) => { filters.push(row => values.includes(row[key])); return builder; },
    order: (key: string, options?: { ascending?: boolean }) => { ordering.push({ key, ascending: options?.ascending !== false }); return builder; },
    range: (start: number, end: number) => { bounds = [start, end]; return builder; },
    or: (expression: string) => {
      const term = /ilike\."%(.*?)%"/.exec(expression)?.[1]?.toLowerCase() ?? '';
      filters.push(row => ['title', 'code', 'description'].some(key => String(row[key] ?? '').toLowerCase().includes(term)));
      return builder;
    },
    maybeSingle: () => { single = true; return builder; },
    single: () => { single = true; return builder; },
    insert: (value: Row | Row[]) => { mode = 'insert'; payload = value; return builder; },
    update: (value: Row) => { mode = 'update'; payload = value; return builder; },
    delete: () => { mode = 'delete'; return builder; },
    then(resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) {
      try {
        if (unavailable === table) return Promise.resolve({ data: null, error: { message: 'synthetic database failure' } }).then(resolve, reject);
        const rows = tables[table] ?? [];
        let selected = rows.filter(row => filters.every(filter => filter(row)));
        const count = selected.length;
        selected.sort((a, b) => {
          for (const { key, ascending } of ordering) {
            if (a[key] == null && b[key] == null) continue;
            if (a[key] == null) return 1;
            if (b[key] == null) return -1;
            const comparison = a[key]! < b[key]! ? -1 : a[key]! > b[key]! ? 1 : 0;
            if (comparison) return ascending ? comparison : -comparison;
          }
          return 0;
        });
        if (bounds) selected = selected.slice(bounds[0], bounds[1] + 1);
        if (mode === 'read') reads.push(table);
        else {
          writes.push(table);
          if (mode === 'insert') {
            selected = (Array.isArray(payload) ? payload : [payload]).map(row => ({
              course_id: 'new-course', module_id: 'new-module', lesson_id: 'new-lesson', resource_id: 'new-resource', ...row,
            }));
            tables[table] = [...rows, ...selected];
          } else if (mode === 'update') selected.forEach(row => Object.assign(row, payload));
          else tables[table] = rows.filter(row => !selected.includes(row));
        }
        return Promise.resolve({ data: single ? selected[0] ?? null : selected, error: null, count }).then(resolve, reject);
      } catch (error) { return Promise.reject(error).then(resolve, reject); }
    },
  };
  return builder;
}

beforeEach(() => {
  writes = []; reads = []; unavailable = undefined;
  tables = {
    school_educators: [{ user_id: 'actor', school_id: 'school-a' }],
    courses: [
      { course_id: 'owned', educator_id: 'actor', school_id: 'school-a', deleted_at: null },
      { course_id: 'shared', educator_id: 'colleague', school_id: 'school-a', deleted_at: null },
      { course_id: 'foreign', educator_id: 'outsider', school_id: 'school-b', deleted_at: null },
      { course_id: 'unshared', educator_id: 'colleague', school_id: 'school-a', deleted_at: null },
    ],
    course_co_educators: [{ course_id: 'shared', educator_id: 'actor' }],
    course_modules: [{ module_id: 'module', course_id: 'owned' }, { module_id: 'foreign-module', course_id: 'foreign' }],
    lessons: [{ lesson_id: 'lesson', module_id: 'module' }, { lesson_id: 'foreign-lesson', module_id: 'foreign-module' }],
    lesson_resources: [{ resource_id: 'resource', lesson_id: 'lesson' }, { resource_id: 'foreign-resource', lesson_id: 'foreign-lesson' }],
    course_skills: [], course_classes: [],
  };
  mocks.client.mockReset().mockReturnValue({ from: query, rpc: vi.fn().mockResolvedValue({ data: { course_id: 'owned' }, error: null }) });
});

const cases = [
  ['handleBrowseCourses', {}],
  ['handleGetAllCourses', {}],
  ['handleGetCoursesBySchool', { schoolId: 'school-a' }],
  ['handleGetCoursesByEducator', { educatorId: 'actor' }],
  ['handleGetCourseFullData', { courseIds: ['owned'] }],
  ['handleGetCourse', { courseId: 'owned' }],
  ['handleFetchCourseSchoolId', { courseId: 'owned' }],
  ['handleCreateCourse', { courseData: { title: 'Synthetic course' }, educatorId: 'actor', schoolId: 'school-a' }],
  ['handleUpdateCourse', { courseId: 'owned', updates: { title: 'Edited' } }],
  ['handleDeleteCourse', { courseId: 'owned' }],
  ['handleAddModule', { courseId: 'owned', moduleData: { title: 'Module' } }],
  ['handleAddLesson', { moduleId: 'module', lessonData: { title: 'Lesson' } }],
  ['handleUpdateLesson', { lessonId: 'lesson', updates: { title: 'Edited' } }],
  ['handleDeleteLesson', { lessonId: 'lesson' }],
  ['handleAddResource', { lessonId: 'lesson', resourceData: { name: 'Synthetic' } }],
  ['handleDeleteResource', { resourceId: 'resource' }],
  ['handleUpdateCourseField', { courseId: 'owned', field: 'enrollment_count', value: 4 }],
] satisfies [keyof typeof handlers, Record<string, unknown>][];

describe.each(cases)('%s', (name, params) => {
  it('runs with an authorized request-scoped client', async () => {
    expect((await handlers[name](params, context(), 0)).status).toBe(200);
    expect(mocks.client).toHaveBeenCalledExactlyOnceWith({});
  });
  it.each([[], ['learner'], ['recruiter']])('denies wrong roles before opening the database', async (...roleArgs) => {
    const roles = roleArgs as string[];
    expect((await handlers[name](params, context(roles), 0)).status).toBe(403);
    expect(mocks.client).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });
});

it('lists only owned or co-taught courses in the verified school', async () => {
  const response = await handlers.handleGetAllCourses({}, context(), 0);
  const result = await response.json() as { data: Row[] };
  expect(result.data.map(row => row.course_id).sort()).toEqual(['owned', 'shared']);
});

it.each(['school_educator', 'college_educator', 'educator'])('lets %s browse platform resources without ownership or co-teaching grants', async role => {
  tables.courses.push(
    { course_id: 'library', educator_id: 'publisher', school_id: null, status: 'Active', deleted_at: null },
    { course_id: 'upcoming', educator_id: 'publisher', school_id: null, status: 'Upcoming', deleted_at: null },
    { course_id: 'draft', educator_id: 'publisher', school_id: null, status: 'Draft', deleted_at: null },
    { course_id: 'deleted', educator_id: 'publisher', school_id: null, status: 'Active', deleted_at: '2026-12-18' },
    { course_id: 'private', educator_id: 'publisher', school_id: 'school-b', status: 'Active', deleted_at: null },
  );
  const response = await handlers.handleBrowseCourses({ status: { in: ['Draft'] }, schoolId: 'school-b' }, context([role]), 0);
  expect(response.status).toBe(200);
  expect((await response.json() as { data: { courses: Row[] } }).data.courses.map(row => row.course_id).sort()).toEqual(['library', 'upcoming']);
  expect(writes).toEqual([]);
  // Catalog access must never confer authoring rights.
  expect((await handlers.handleUpdateCourse({ courseId: 'library', updates: { title: 'Denied' } }, context([role]), 0)).status).toBe(403);
  expect((await handlers.handleDeleteCourse({ courseId: 'library' }, context([role]), 0)).status).toBe(403);
  expect(writes).toEqual([]);
});

it('reports a Resource Studio database failure instead of an empty catalog', async () => {
  unavailable = 'courses';
  expect((await handlers.handleBrowseCourses({}, context(), 0)).status).toBe(500);
});

it('pages beyond 1,000 rows and reports the full filtered count', async () => {
  tables.courses = Array.from({ length: 1013 }, (_, i) => ({
    course_id: String(i).padStart(4, '0'), title: 'Shared course', status: 'Active', school_id: null, deleted_at: null,
  }));
  const response = await handlers.handleBrowseCourses({ page: 168, pageSize: 6 }, context(), 0);
  const result = (await response.json()).data;
  expect(result.total).toBe(1013);
  expect(result.courses.map((row: Row) => row.course_id)).toEqual(['1002', '1003', '1004', '1005', '1006', '1007']);
});

it('applies search, status and ordering before slicing a catalog page', async () => {
  tables.courses = [
    { course_id: 'a', title: 'Physics B', status: 'Active' },
    { course_id: 'b', title: 'Physics A', status: 'Active' },
    { course_id: 'c', title: 'Physics C', status: 'Upcoming' },
    { course_id: 'd', title: 'Mathematics', status: 'Active' },
  ];
  const response = await handlers.handleBrowseCourses({ search: 'Physics', filterStatus: 'Active', sortBy: 'title', pageSize: 1, page: 2 }, context(), 0);
  expect((await response.json()).data).toMatchObject({ total: 2, courses: [{ course_id: 'a' }] });
});

it.each([{page: 0}, {page: 1.5}, {pageSize: 1001}, {pageSize: -1}, {sortBy: 'password_hash'}, {filterStatus: 'Draft'}, {search: 'x'.repeat(201)}])('rejects invalid catalog input %j', async params => {
  expect((await handlers.handleBrowseCourses(params, context(), 0)).status).toBe(400);
  expect(mocks.client).not.toHaveBeenCalled();
});

it.each([
  ['handleGetCourse', { courseId: 'foreign' }],
  ['handleGetCourse', { courseId: 'unshared' }],
  ['handleGetCourseFullData', { courseIds: ['owned', 'foreign'] }],
  ['handleUpdateCourse', { courseId: 'foreign', updates: { title: 'Denied' } }],
  ['handleAddLesson', { moduleId: 'foreign-module', courseId: 'owned', lessonData: {} }],
  ['handleUpdateLesson', { lessonId: 'foreign-lesson', courseId: 'owned', updates: {} }],
  ['handleAddResource', { lessonId: 'foreign-lesson', resourceData: {} }],
  ['handleDeleteResource', { resourceId: 'foreign-resource', courseId: 'owned' }],
  ['handleCreateCourse', { educatorId: 'outsider', courseData: {} }],
  ['handleCreateCourse', { educatorId: 'actor', schoolId: 'school-b', courseData: {} }],
  ['handleGetCoursesBySchool', { schoolId: 'school-b' }],
] satisfies [keyof typeof handlers, Record<string, unknown>][])('denies forged scope in %s without writes', async (name, params) => {
  expect((await handlers[name](params, context(), 0)).status).toBe(403);
  expect(writes).toEqual([]);
  expect(reads).not.toContain('course_skills');
  expect(mocks.client.mock.results[0].value.rpc).not.toHaveBeenCalled();
});

it('permits co-educator editing but reserves deletion for the owner', async () => {
  expect((await handlers.handleUpdateCourse({ courseId: 'shared', updates: { title: 'Shared edit' } }, context(), 0)).status).toBe(200);
  expect((await handlers.handleDeleteCourse({ courseId: 'shared' }, context(), 0)).status).toBe(403);
  expect(tables.courses.find(row => row.course_id === 'shared')?.deleted_at).toBeNull();
});

it('preserves the co-educator refresh through the owner filter without exposing other courses', async () => {
  const response = await handlers.handleGetCoursesByEducator({ educatorId: 'colleague' }, context(), 0);
  const result = await response.json() as { data: Row[] };
  expect(result.data.map(row => row.course_id)).toEqual(['shared']);
});

it('does not let an educator filter grant access to another educator courses', async () => {
  const response = await handlers.handleGetCoursesByEducator({ educatorId: 'outsider' }, context(), 0);
  expect((await response.json() as { data: Row[] }).data).toEqual([]);
  expect(writes).toEqual([]);
});

it('denies cross-school grants even when a course was incorrectly assigned', async () => {
  tables.course_co_educators.push({ course_id: 'foreign', educator_id: 'actor' });
  expect((await handlers.handleGetCourse({ courseId: 'foreign' }, context(), 0)).status).toBe(403);
});

it('allows an independent educator to create their own course without inventing a school', async () => {
  tables.school_educators = [];
  const response = await handlers.handleCreateCourse({ educatorId: 'actor', courseData: { title: 'Independent' } }, context(['educator'], ''), 0);
  expect(response.status).toBe(200);
  expect(tables.courses.find(row => row.title === 'Independent')?.school_id).toBeNull();
});

it('does not treat a missing school membership as an independent educator', async () => {
  tables.school_educators = [];
  expect((await handlers.handleCreateCourse({ educatorId: 'actor', courseData: {} }, context(), 0)).status).toBe(403);
  expect(writes).toEqual([]);
});

it.each(['school_educators', 'courses', 'course_co_educators'])('surfaces %s lookup failure and does not mutate', async table => {
  unavailable = table;
  expect((await handlers.handleUpdateCourse({ courseId: 'owned', updates: {} }, context(), 0)).status).toBe(500);
  expect(writes).toEqual([]);
});

it('rejects mismatched verified organization and school membership', async () => {
  expect((await handlers.handleGetAllCourses({}, context(['school_educator'], 'school-b'), 0)).status).toBe(403);
});

it.each(['educator_id', 'school_id', 'deleted_at', 'title'])('rejects arbitrary field writes to %s', async field => {
  expect((await handlers.handleUpdateCourseField({ courseId: 'owned', field, value: 4 }, context(), 0)).status).toBe(400);
  expect(writes).toEqual([]);
});

it('allows the second existing statistics setter', async () => {
  expect((await handlers.handleUpdateCourseField({ courseId: 'owned', field: 'completion_rate', value: 80 }, context(), 0)).status).toBe(200);
});

it.each([{}, { courseIds: [] }, { courseIds: ['owned', 42] }])('rejects invalid full-data identifiers', async params => {
  expect((await handlers.handleGetCourseFullData(params, context(), 0)).status).toBe(400);
  expect(writes).toEqual([]);
});

it.each(['course_skills', 'course_classes', 'course_modules'])('does not substitute empty content when %s fails', async table => {
  unavailable = table;
  expect((await handlers.handleGetCourseFullData({ courseIds: ['owned'] }, context(), 0)).status).toBe(500);
});

const nestedCourse = {
  title: 'Nested course', skillsCovered: ['Synthetic skill'], linkedClasses: ['Synthetic class'],
  modules: [{ title: 'Module', lessons: [{ title: 'Lesson', resources: [{ name: 'Resource' }] }] }],
};
it('creates the complete course hierarchy with the verified owner and school', async () => {
  expect((await handlers.handleCreateCourse({ educatorId: 'actor', courseData: nestedCourse }, context(), 0)).status).toBe(200);
  expect(writes).toEqual(['courses', 'course_skills', 'course_classes', 'course_modules', 'lessons', 'lesson_resources']);
  expect(tables.courses.find(row => row.title === 'Nested course')).toMatchObject({ educator_id: 'actor', school_id: 'school-a' });
});

it.each(['course_skills', 'course_classes', 'course_modules', 'lessons', 'lesson_resources'])('does not report successful creation when %s fails', async table => {
  unavailable = table;
  expect((await handlers.handleCreateCourse({ educatorId: 'actor', courseData: nestedCourse }, context(), 0)).status).toBe(500);
});

it.each(['course_skills', 'course_classes'])('does not report successful replacement when %s fails', async table => {
  unavailable = table;
  expect((await handlers.handleUpdateCourse({ courseId: 'owned', updates: { skillsCovered: ['Skill'], linkedClasses: ['Class'] } }, context(), 0)).status).toBe(500);
});

it('does not report successful lesson creation when resources fail', async () => {
  unavailable = 'lesson_resources';
  expect((await handlers.handleAddLesson({ moduleId: 'module', lessonData: { resources: [{}] } }, context(), 0)).status).toBe(500);
});
