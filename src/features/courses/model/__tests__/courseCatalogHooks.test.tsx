import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PropsWithChildren } from 'react';
import { apiSuccess } from '../../../../../functions/lib/response';
import { presentCatalogCourse } from '../../../../../functions/lib/course-catalog';
import { queryKeys } from '@/shared/lib';
import { useCourses, useCourse, useCourseModules, useCourseFilterOptions } from '../useCourses';
import { useCourseEnrollment, useLearnerEnrollments, useCourseEnrollments, useEducatorEnrollmentStats } from '../useCourseEnrollment';

const transport = vi.hoisted(() => ({ fetch: vi.fn() }));
const enrollment = vi.hoisted(() => ({ getEnrollment: vi.fn(), getlearnerEnrollments: vi.fn(),
  getCourseEnrollments: vi.fn(), getEducatorEnrollmentStats: vi.fn(), enrollLearner: vi.fn(), updateProgress: vi.fn() }));
vi.mock('@/shared/api/ssoClient', () => ({ ssoClient: transport }));
vi.mock('../../api/enrollmentService', () => ({ enrollmentService: enrollment }));
let client: QueryClient;
function Wrapper({ children }: PropsWithChildren) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
const moduleRow = { module_id: 'module', course_id: 'course', title: 'Module', order_index: 0,
  lessons: [{ lesson_id: 'lesson', title: 'Lesson', order_index: 0, content: 'Body' }] };
const course = presentCatalogCourse({ course_id: 'course', title: 'Course', status: 'Database status',
  description: 'Description', duration: 'Short', course_skills: [{ skill_name: 'Skill' }], modules: [moduleRow] });
beforeEach(() => {
  vi.resetAllMocks();
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  Object.values(enrollment).forEach(method => method.mockResolvedValue({ success: true, data: [] }));
});
afterEach(() => { cleanup(); client.clear(); });

it('separates catalog/enrollment resources, identities and pagination while retaining existing keys', () => {
  const keys = queryKeys.courses;
  const resources = [keys.list.filtered({}, 20, 0), keys.list.byId('course'), keys.list.modules('course'),
    keys.list.filterOptions(), keys.enrollment.bylearnerAndCourse('email', 'course'), keys.enrollment.educatorStats('educator')];
  expect(new Set(resources.map(key => JSON.stringify(key))).size).toBe(resources.length);
  expect(keys.list.byCollege('college')).toEqual(['courses', 'list', 'college']);
  expect(keys.enrollment.byCourse('course')).toEqual(['courses', 'enrollment', 'course']);
  expect(keys.enrollment.byLearner('learner')).toEqual(['courses', 'enrollment', 'learner', 'learner']);
  expect(keys.list.filtered({}, 20, 20)).not.toEqual(resources[0]);
  expect(keys.list.filtered({}, 10, 0)).not.toEqual(resources[0]);
  expect(keys.list.filtered({ search: 'Skill' }, 20, 0)).not.toEqual(resources[0]);
  expect(keys.enrollment.bylearnerAndCourse('other', 'course')).not.toEqual(resources[4]);
  expect(keys.enrollment.bylearnerAndCourse('email', 'other')).not.toEqual(resources[4]);
  expect(keys.enrollment.educatorStats('other')).not.toEqual(resources[5]);
  const first = keys.list.filtered({ category: 'A', search: 'B' }, 20, 0);
  client.setQueryData(first, 'same filters');
  expect(client.getQueryData(keys.list.filtered({ search: 'B', category: 'A' }, 20, 0))).toBe('same filters');
});

it('constructs disabled catalog/enrollment queries without missing builders or requests', async () => {
  renderHook(() => { useCourses({ enabled: false }); useCourse(null); useCourseModules(null);
    useCourseEnrollment(null, null); useLearnerEnrollments(null); useCourseEnrollments(null); useEducatorEnrollmentStats(null);
  }, { wrapper: Wrapper });
  await act(async () => {});
  expect(transport.fetch).not.toHaveBeenCalled();
  Object.values(enrollment).forEach(method => expect(method).not.toHaveBeenCalled());
});

it('decodes the real Pages catalog envelope and preserves filters, pagination and database fields', async () => {
  transport.fetch.mockResolvedValue(apiSuccess({ courses: [course], total: 37 }));
  const { result } = renderHook(() => useCourses({ filters: { category: 'A & B', skillType: 'technical',
    duration: 'Short', search: 'C / D', status: ['Active', 'Upcoming'] }, limit: 7, offset: 14 }), { wrapper: Wrapper });
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  expect(result.current.isError).toBe(false);
  expect(result.current.courses).toEqual([course]);
  expect(result.current.total).toBe(37);
  const request = new URL(transport.fetch.mock.calls[0][0], 'https://catalog.test');
  expect(request.pathname).toBe('/api/courses/list');
  expect(Object.fromEntries(request.searchParams)).toEqual({ category: 'A & B', skillType: 'technical',
    duration: 'Short', search: 'C / D', status: 'Active,Upcoming', limit: '7', offset: '14' });
});

it('decodes detail, module/lesson and filter resources through the real browser client', async () => {
  transport.fetch.mockImplementation(async (path: string) => {
    if (path.endsWith('/filter-options')) return apiSuccess({ categories: ['A'], skillTypes: ['technical'], durations: ['Short'] });
    if (path.endsWith('/modules')) return apiSuccess([moduleRow]);
    return apiSuccess(course);
  });
  const { result } = renderHook(() => ({ detail: useCourse('course /'), modules: useCourseModules('course /'),
    filters: useCourseFilterOptions() }), { wrapper: Wrapper });
  await waitFor(() => expect(result.current.detail.isLoading || result.current.modules.isLoading || result.current.filters.isLoading).toBe(false));
  expect(result.current.detail.course).toEqual(course);
  expect(result.current.modules.modules).toEqual([moduleRow]);
  expect(result.current.filters.filterOptions).toEqual({ categories: ['A'], skillTypes: ['technical'], durations: ['Short'] });
  expect(transport.fetch).toHaveBeenCalledWith('/api/courses/list/course%20%2F', undefined);
  expect(transport.fetch).toHaveBeenCalledWith('/api/courses/list/course%20%2F/modules', undefined);
});

it('keeps legitimate empty catalog, modules and filter lists as successful reads', async () => {
  transport.fetch.mockImplementation(async (path: string) => apiSuccess(path.includes('?')
    ? { courses: [], total: 0 } : path.endsWith('/modules') ? [] : { categories: [], skillTypes: [], durations: [] }));
  const { result } = renderHook(() => ({ list: useCourses(), modules: useCourseModules('course'), filters: useCourseFilterOptions() }), { wrapper: Wrapper });
  await waitFor(() => expect(result.current.list.isLoading || result.current.modules.isLoading || result.current.filters.isLoading).toBe(false));
  expect(result.current.list.courses).toEqual([]); expect(result.current.list.total).toBe(0);
  expect(result.current.modules.modules).toEqual([]);
  expect(result.current.filters.filterOptions).toEqual({ categories: [], skillTypes: [], durations: [] });
  expect(result.current.list.isError || result.current.modules.isError || result.current.filters.isError).toBe(false);
});

it.each([
  { label: 'raw payload', response: () => Response.json({ courses: [], total: 0 }) },
  { label: 'double envelope', response: () => apiSuccess({ success: true, data: { courses: [], total: 0 } }) },
  { label: 'invalid count', response: () => apiSuccess({ courses: [], total: '0' }) },
  { label: 'invalid course', response: () => apiSuccess({ courses: [{ title: 'Missing identity' }], total: 1 }) },
  { label: 'HTTP error', response: () => Response.json({ error: { message: 'Denied' } }, { status: 403 }) },
])('surfaces $label as an error instead of caching a successful empty catalog', async ({ response }) => {
  transport.fetch.mockResolvedValue(response());
  const { result } = renderHook(() => useCourses(), { wrapper: Wrapper });
  await waitFor(() => expect(result.current.isError).toBe(true));
  const state = client.getQueryState(queryKeys.courses.list.filtered({}, 20, 0));
  expect(state?.status).toBe('error'); expect(state?.data).toBeUndefined();
});

it('rejects malformed detail, lesson relations and filter arrays without successful cache data', async () => {
  transport.fetch.mockImplementation(async (path: string) => {
    if (path.endsWith('/filter-options')) return apiSuccess({ categories: [1], skillTypes: [], durations: [] });
    if (path.endsWith('/modules')) return apiSuccess([{ ...moduleRow, lessons: [{ title: 'Missing lesson identity' }] }]);
    return apiSuccess({ ...course, modules: null });
  });
  const { result } = renderHook(() => ({ detail: useCourse('course'), modules: useCourseModules('course'),
    filters: useCourseFilterOptions() }), { wrapper: Wrapper });
  await waitFor(() => expect(result.current.detail.isError && result.current.modules.isError && result.current.filters.isError).toBe(true));
  for (const key of [queryKeys.courses.list.byId('course'), queryKeys.courses.list.modules('course'), queryKeys.courses.list.filterOptions()]) {
    expect(client.getQueryState(key)?.status).toBe('error');
    expect(client.getQueryData(key)).toBeUndefined();
  }
});

it('preserves enrollment reads and existing dependent cache invalidation after successful writes', async () => {
  enrollment.getEnrollment.mockResolvedValue({ success: true, data: { id: 'enrollment' } });
  const progressKey = queryKeys.courses.progress.summary('learner', 'course');
  const catalogKey = queryKeys.courses.list.byId('course');
  client.setQueryData(progressKey, {}); client.setQueryData(catalogKey, course);
  const { result } = renderHook(() => useCourseEnrollment('email', 'course'), { wrapper: Wrapper });
  await waitFor(() => expect(result.current.isEnrolled).toBe(true));
  expect(enrollment.getEnrollment).toHaveBeenCalledWith('email', 'course');
  await act(async () => { await result.current.enrollAsync({ email: 'email', course: 'course' }); });
  await act(async () => { await result.current.updateProgressAsync({ email: 'email', course: 'course', completedLessons: ['lesson'] }); });
  expect(enrollment.updateProgress).toHaveBeenCalledWith('email', 'course', ['lesson']);
  expect(client.getQueryState(progressKey)?.isInvalidated).toBe(true);
  expect(client.getQueryState(catalogKey)?.isInvalidated).toBe(false);
});
