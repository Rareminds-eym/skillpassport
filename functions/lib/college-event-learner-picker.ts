/**
 * College Admin -> Events -> "Add Learners" modal.
 *
 * Five actions served through /api/college-admin/events. Every action derives the
 * admin's college from the verified login (never from the request body) and checks
 * that the event, department, program and learners belong to that college.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { apiDbError, apiError, apiSuccess } from './response';
import { resolveAdminOrganizationId } from './hybrid-features';
import { isValidUUID } from './validation';
import { sanitizeFilterValue, sanitizeLearnerSearch, toSpecializationPattern } from './learner-search';

export const EVENT_LEARNER_PICKER_ACTIONS = new Set([
  'get-event-learner-filters',
  'get-event-learner-facets',
  'list-event-candidates',
  'list-event-candidate-ids',
  'bulk-register-for-event',
]);

/** Largest number of learners that can be selected and added in one request. */
export const MAX_EVENT_BULK_LEARNERS = 2000;
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 50;
/** Rows per request when reading id lists; matches the Supabase API max_rows (1000). */
const ID_CHUNK = 1000;

export interface PickerActor { id: string; roles?: readonly string[]; org_id?: string }
interface PickerContext { supabase: SupabaseClient; user: PickerActor; request: Request; startTime: number }
type Params = Record<string, unknown>;
type Fail = { fail: Response };

const isUuid = (value: unknown): value is string => typeof value === 'string' && isValidUUID(value);
const isBlank = (value: unknown) => value === undefined || value === null || value === '';
const optionalUuid = (value: unknown): string | null | false =>
  isBlank(value) ? null : isUuid(value) ? value : false;
/** Optional semester filter: null when not given, false when invalid. */
const optionalSemester = (value: unknown): number | null | false => {
  if (isBlank(value)) return null;
  const n = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 12 ? n : false;
};
/** Optional specialization/section filter: null when not given, false when invalid. */
const optionalText = (value: unknown): string | null | false =>
  isBlank(value) ? null : sanitizeFilterValue(value) ?? false;

/** The admin's college from the login, or null when the caller is not a college admin of exactly one college. */
async function resolveCollegeScope(supabase: SupabaseClient, user: PickerActor): Promise<string | null> {
  if (!user.roles?.includes('college_admin')) return null;
  try {
    return await resolveAdminOrganizationId(supabase, user.id, 'college', user.org_id);
  } catch {
    return null;
  }
}

/**
 * Program ids for the chosen filter, or null for "no filter" (all learners incl. those without a program).
 * Department and program must be active and belong to the admin's college.
 */
async function resolveProgramFilter(
  ctx: PickerContext, collegeId: string, departmentId: string | null, programId: string | null,
): Promise<{ programIds: string[] | null } | Fail> {
  const { supabase, request, startTime } = ctx;
  const notFound = { fail: apiError(404, 'FILTER_NOT_FOUND', 'Department or program not found', request, { startTime }) };

  const activeDepartment = async (id: string) => {
    const { data, error } = await supabase.from('departments').select('id')
      .eq('id', id).eq('college_id', collegeId).eq('status', 'active').maybeSingle();
    if (error) throw error;
    return Boolean(data);
  };

  if (departmentId && !(await activeDepartment(departmentId))) return notFound;

  if (programId) {
    const { data: program, error } = await supabase.from('programs').select('id, department_id')
      .eq('id', programId).eq('status', 'active').maybeSingle();
    if (error) throw error;
    if (!program?.department_id) return notFound;
    if (departmentId && program.department_id !== departmentId) return notFound;
    if (!departmentId && !(await activeDepartment(program.department_id))) return notFound;
    return { programIds: [programId] };
  }

  if (departmentId) {
    const { data, error } = await supabase.from('programs').select('id')
      .eq('department_id', departmentId).eq('status', 'active');
    if (error) throw error;
    return { programIds: (data ?? []).map((p: { id: string }) => p.id) };
  }
  return { programIds: null };
}

interface CandidateFilters {
  collegeId: string;
  programIds: string[] | null;
  search: string | null;
  specialization: string | null;
  semester: number | null;
  section: string | null;
}

/** Approved, non-deleted learners of the college, narrowed by program set, search and the learner filters. */
function candidateQuery(supabase: SupabaseClient, columns: string, f: CandidateFilters, count?: 'exact') {
  let q = supabase.from('learners').select(columns, count ? { count } : undefined)
    .eq('college_id', f.collegeId)
    .not('is_deleted', 'is', true)
    .eq('approval_status', 'approved');
  if (f.programIds) q = q.in('program_id', f.programIds);
  if (f.search) q = q.or(`name.ilike.%${f.search}%,email.ilike.%${f.search}%`);
  if (f.semester !== null) q = q.eq('semester', f.semester);
  if (f.section) q = q.eq('section', f.section);
  if (f.specialization) q = q.filter('specialization', 'imatch', toSpecializationPattern(f.specialization));
  return q;
}

/** Shared validation for the list actions: event ownership + filters. */
async function prepareCandidates(ctx: PickerContext, collegeId: string, params: Params): Promise<{ filters: CandidateFilters; eventId: string } | Fail> {
  const { supabase, request, startTime } = ctx;
  const departmentId = optionalUuid(params.department_id);
  const programId = optionalUuid(params.program_id);
  if (!isUuid(params.event_id) || departmentId === false || programId === false) {
    return { fail: apiError(400, 'VALIDATION_ERROR', 'Invalid event, department or program', request, { startTime }) };
  }
  if (params.search !== undefined && params.search !== null && typeof params.search !== 'string') {
    return { fail: apiError(400, 'VALIDATION_ERROR', 'Invalid search', request, { startTime }) };
  }
  const specialization = optionalText(params.specialization);
  const semester = optionalSemester(params.semester);
  const section = optionalText(params.section);
  if (specialization === false || semester === false || section === false) {
    return { fail: apiError(400, 'VALIDATION_ERROR', 'Invalid specialization, semester or section', request, { startTime }) };
  }

  const { data: event, error } = await supabase.from('college_events').select('id')
    .eq('id', params.event_id).eq('college_id', collegeId).maybeSingle();
  if (error) throw error;
  if (!event) return { fail: apiError(404, 'EVENT_NOT_FOUND', 'Event not found', request, { startTime }) };

  const program = await resolveProgramFilter(ctx, collegeId, departmentId, programId);
  if ('fail' in program) return program;

  return {
    eventId: params.event_id,
    filters: {
      collegeId, programIds: program.programIds, search: sanitizeLearnerSearch(params.search), specialization, semester, section,
    },
  };
}

async function registeredIds(supabase: SupabaseClient, eventId: string, learnerIds?: string[]): Promise<Set<string>> {
  const ids = new Set<string>();
  for (let from = 0; ; from += ID_CHUNK) {
    let q = supabase.from('college_event_registrations').select('learner_id').eq('event_id', eventId);
    if (learnerIds) q = q.in('learner_id', learnerIds);
    const { data, error } = await q.order('learner_id').range(from, from + ID_CHUNK - 1);
    if (error) throw error;
    (data ?? []).forEach((r: { learner_id: string }) => ids.add(r.learner_id));
    if (!data || data.length < ID_CHUNK) return ids;
  }
}

async function getFilters(ctx: PickerContext, collegeId: string): Promise<Response> {
  const { supabase, request, startTime } = ctx;
  const { data: departments, error } = await supabase.from('departments').select('id, name')
    .eq('college_id', collegeId).eq('status', 'active').order('name');
  if (error) return apiDbError(error, request, { startTime });
  const departmentIds = (departments ?? []).map((d: { id: string }) => d.id);
  if (departmentIds.length === 0) return apiSuccess({ departments: [], programs: [] }, request, { startTime });

  const { data: programs, error: programError } = await supabase.from('programs').select('id, name, department_id')
    .in('department_id', departmentIds).eq('status', 'active').order('name');
  if (programError) return apiDbError(programError, request, { startTime });
  return apiSuccess({ departments: departments ?? [], programs: programs ?? [] }, request, { startTime });
}

/** Case-insensitive alphabetical order for dropdown options. */
const byText = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });

/**
 * Specialization / semester / section values that exist among the college's approved
 * learners in the chosen department/program. Section options are narrowed by semester.
 */
async function getFacets(ctx: PickerContext, collegeId: string, params: Params): Promise<Response> {
  const { supabase, request, startTime } = ctx;
  const departmentId = optionalUuid(params.department_id);
  const programId = optionalUuid(params.program_id);
  const semester = optionalSemester(params.semester);
  if (departmentId === false || programId === false || semester === false) {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid department, program or semester', request, { startTime });
  }
  const program = await resolveProgramFilter(ctx, collegeId, departmentId, programId);
  if ('fail' in program) return program.fail;
  const empty = { specializations: [], semesters: [], sections: [] };
  if (program.programIds?.length === 0) return apiSuccess(empty, request, { startTime });

  const filters: CandidateFilters = {
    collegeId, programIds: program.programIds, search: null, specialization: null, semester: null, section: null,
  };
  const specializations = new Map<string, string>(); // lower-case key -> first spelling seen
  const semesters = new Set<number>();
  const sections = new Set<string>();
  for (let from = 0; ; from += ID_CHUNK) {
    const { data, error } = await candidateQuery(supabase, 'specialization, semester, section', filters)
      .order('id').range(from, from + ID_CHUNK - 1);
    if (error) return apiDbError(error, request, { startTime });
    const rows = (data ?? []) as unknown as Array<{ specialization: string | null; semester: number | null; section: string | null }>;
    for (const row of rows) {
      for (const part of (row.specialization ?? '').split(',')) {
        const value = part.trim();
        const key = value.toLowerCase();
        if (value && !specializations.has(key)) specializations.set(key, value);
      }
      if (Number.isInteger(row.semester)) semesters.add(row.semester as number);
      if (row.section?.trim() && (semester === null || row.semester === semester)) sections.add(row.section);
    }
    if (rows.length < ID_CHUNK) break;
  }
  return apiSuccess({
    specializations: [...specializations.values()].sort(byText),
    semesters: [...semesters].sort((a, b) => a - b),
    sections: [...sections].sort(byText),
  }, request, { startTime });
}

interface CandidateRow {
  id: string; name: string | null; email: string | null; semester: number | null; section: string | null;
  program: { name: string | null; department: { name: string | null } | null } | null;
}

async function listCandidates(ctx: PickerContext, collegeId: string, params: Params): Promise<Response> {
  const { supabase, request, startTime } = ctx;
  const page = params.page === undefined ? 1 : Number(params.page);
  const pageSize = params.page_size === undefined ? DEFAULT_PAGE_SIZE : Number(params.page_size);
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
    return apiError(400, 'VALIDATION_ERROR', `page must be >= 1 and page_size 1-${MAX_PAGE_SIZE}`, request, { startTime });
  }
  const prepared = await prepareCandidates(ctx, collegeId, params);
  if ('fail' in prepared) return prepared.fail;
  const { filters, eventId } = prepared;
  const empty = { learners: [], total: 0, page, page_size: pageSize };
  if (filters.programIds?.length === 0) return apiSuccess(empty, request, { startTime });

  const from = (page - 1) * pageSize;
  const { data, count, error } = await candidateQuery(
    supabase, 'id, name, email, semester, section, program:program_id(name, department:department_id(name))', filters, 'exact',
  ).order('name', { ascending: true, nullsFirst: false }).order('id').range(from, from + pageSize - 1);
  if (error) return apiDbError(error, request, { startTime });

  const rows = (data ?? []) as unknown as CandidateRow[];
  const registered = rows.length ? await registeredIds(supabase, eventId, rows.map((r) => r.id)) : new Set<string>();
  return apiSuccess({
    learners: rows.map((r) => ({
      id: r.id,
      name: r.name,
      email: r.email,
      program_name: r.program?.name ?? null,
      department_name: r.program?.department?.name ?? null,
      semester: r.semester ?? null,
      section: r.section ?? null,
      is_registered: registered.has(r.id),
    })),
    total: count ?? 0,
    page,
    page_size: pageSize,
  }, request, { startTime });
}

async function listCandidateIds(ctx: PickerContext, collegeId: string, params: Params): Promise<Response> {
  const { supabase, request, startTime } = ctx;
  const prepared = await prepareCandidates(ctx, collegeId, params);
  if ('fail' in prepared) return prepared.fail;
  const { filters, eventId } = prepared;
  if (filters.programIds?.length === 0) return apiSuccess({ learner_ids: [], total: 0 }, request, { startTime });

  const registered = await registeredIds(supabase, eventId);
  const ids: string[] = [];
  for (let from = 0; ; from += ID_CHUNK) {
    const { data, error } = await candidateQuery(supabase, 'id', filters).order('id').range(from, from + ID_CHUNK - 1);
    if (error) return apiDbError(error, request, { startTime });
    for (const row of (data ?? []) as unknown as Array<{ id: string }>) {
      if (!registered.has(row.id)) ids.push(row.id);
    }
    if (ids.length > MAX_EVENT_BULK_LEARNERS) {
      return apiError(400, 'SELECTION_TOO_LARGE',
        `More than ${MAX_EVENT_BULK_LEARNERS} learners match. Narrow the list with filters.`, request, { startTime });
    }
    if (!data || data.length < ID_CHUNK) break;
  }
  return apiSuccess({ learner_ids: ids, total: ids.length }, request, { startTime });
}

/** Maps the stable codes raised by register_learners_for_event to API errors. */
function mapRegisterError(error: { message?: string; details?: string | null }, ctx: PickerContext, requested: number): Response | null {
  const { request, startTime } = ctx;
  switch (error.message) {
    case 'EVENT_NOT_FOUND': return apiError(404, 'EVENT_NOT_FOUND', 'Event not found', request, { startTime });
    case 'EVENT_NOT_OPEN': return apiError(409, 'EVENT_NOT_OPEN', 'Learners can only be added to published events', request, { startTime });
    case 'INVALID_SELECTION': return apiError(400, 'VALIDATION_ERROR', `Select between 1 and ${MAX_EVENT_BULK_LEARNERS} learners`, request, { startTime });
    case 'LEARNER_OUT_OF_SCOPE':
      return apiError(403, 'LEARNER_OUT_OF_SCOPE', 'Some selected learners are not in your college. Refresh and try again.', request, { startTime });
    case 'CAPACITY_EXCEEDED': {
      let remaining = 0;
      let newCount = requested;
      try {
        const detail = JSON.parse(error.details ?? '{}') as { remaining?: unknown; requested?: unknown };
        if (typeof detail.remaining === 'number') remaining = detail.remaining;
        if (typeof detail.requested === 'number') newCount = detail.requested;
      } catch { /* keep defaults */ }
      return apiError(409, 'CAPACITY_EXCEEDED',
        `Only ${remaining} ${remaining === 1 ? 'seat' : 'seats'} left for this event. You selected ${newCount} learners.`, request, { startTime });
    }
    default: return null;
  }
}

async function bulkRegister(ctx: PickerContext, collegeId: string, params: Params): Promise<Response> {
  const { supabase, request, startTime } = ctx;
  const raw = params.learner_ids;
  if (!isUuid(params.event_id) || !Array.isArray(raw) || !raw.every(isUuid)) {
    return apiError(400, 'VALIDATION_ERROR', 'event_id and valid learner_ids are required', request, { startTime });
  }
  const learnerIds = [...new Set(raw)];
  if (learnerIds.length === 0 || learnerIds.length > MAX_EVENT_BULK_LEARNERS) {
    return apiError(400, 'VALIDATION_ERROR', `Select between 1 and ${MAX_EVENT_BULK_LEARNERS} learners`, request, { startTime });
  }

  const { data, error } = await supabase.rpc('register_learners_for_event', {
    p_event_id: params.event_id, p_college_id: collegeId, p_learner_ids: learnerIds,
  });
  if (error) return mapRegisterError(error, ctx, learnerIds.length) ?? apiDbError(error, request, { startTime });
  return apiSuccess(data, request, { startTime });
}

export async function handleEventLearnerPickerAction(action: string, params: Params, ctx: PickerContext): Promise<Response> {
  const collegeId = await resolveCollegeScope(ctx.supabase, ctx.user);
  if (!collegeId) return apiError(403, 'FORBIDDEN', 'Unable to verify college access', ctx.request, { startTime: ctx.startTime });
  switch (action) {
    case 'get-event-learner-filters': return getFilters(ctx, collegeId);
    case 'get-event-learner-facets': return getFacets(ctx, collegeId, params);
    case 'list-event-candidates': return listCandidates(ctx, collegeId, params);
    case 'list-event-candidate-ids': return listCandidateIds(ctx, collegeId, params);
    case 'bulk-register-for-event': return bulkRegister(ctx, collegeId, params);
    default: return apiError(400, 'VALIDATION_ERROR', `Unknown action: ${action}`, ctx.request, { startTime: ctx.startTime });
  }
}
