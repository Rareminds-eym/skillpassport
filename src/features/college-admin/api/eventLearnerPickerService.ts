import { z } from 'zod';
import { apiPost } from '@/shared/api/apiClient';

/**
 * "Add Learners" modal API (POST /college-admin/events).
 * The college is always resolved server-side from the signed-in admin;
 * nothing here sends a college id.
 */

const ENDPOINT = '/college-admin/events';

/** Largest selection the server accepts in one add (matches MAX_EVENT_BULK_LEARNERS). */
export const MAX_EVENT_BULK_LEARNERS = 2000;
export const EVENT_LEARNER_PAGE_SIZE = 20;

const FiltersSchema = z.object({
  departments: z.array(z.object({ id: z.string(), name: z.string() })),
  programs: z.array(z.object({ id: z.string(), name: z.string(), department_id: z.string() })),
});
export type EventLearnerFilters = z.infer<typeof FiltersSchema>;

const FacetsSchema = z.object({
  specializations: z.array(z.string()),
  semesters: z.array(z.number().int()),
  sections: z.array(z.string()),
});
export type EventLearnerFacets = z.infer<typeof FacetsSchema>;

/** Department / program / semester narrowing for the Specialization, Semester and Section options. */
export interface EventLearnerFacetQuery {
  departmentId?: string | null;
  programId?: string | null;
  semester?: number | null;
}

const CandidateSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  email: z.string().nullable(),
  program_name: z.string().nullable(),
  department_name: z.string().nullable(),
  semester: z.number().int().nullable(),
  section: z.string().nullable(),
  is_registered: z.boolean(),
});
export type EventLearnerCandidate = z.infer<typeof CandidateSchema>;

const CandidatePageSchema = z.object({
  learners: z.array(CandidateSchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  page_size: z.number().int().positive(),
});
export type EventLearnerCandidatePage = z.infer<typeof CandidatePageSchema>;

const CandidateIdsSchema = z.object({ learner_ids: z.array(z.string()), total: z.number().int().nonnegative() });

const BulkResultSchema = z.object({
  added: z.number().int().nonnegative(),
  already_registered: z.number().int().nonnegative(),
  remaining_capacity: z.number().int().nullable(),
});
export type EventBulkRegisterResult = z.infer<typeof BulkResultSchema>;

/** Filters and search shared by the list and "Select all". */
export interface EventLearnerQuery extends EventLearnerFacetQuery {
  eventId: string;
  search?: string;
  specialization?: string | null;
  section?: string | null;
}

/** Unwrap the `{ success, data }` envelope and validate the payload shape. */
async function post<T>(schema: z.ZodType<T>, body: Record<string, unknown>): Promise<T> {
  const response = await apiPost<{ data?: unknown }>(ENDPOINT, body);
  const parsed = schema.safeParse(response?.data);
  if (!parsed.success) throw new Error('Unexpected response from the server. Please try again.');
  return parsed.data;
}

/** Request fields for the chosen filters; empty ones are left out. */
function facetBody(query: EventLearnerFacetQuery): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (query.departmentId) body.department_id = query.departmentId;
  if (query.programId) body.program_id = query.programId;
  if (query.semester) body.semester = query.semester;
  return body;
}

function filterBody(query: EventLearnerQuery): Record<string, unknown> {
  const body: Record<string, unknown> = { event_id: query.eventId, ...facetBody(query) };
  const search = query.search?.trim();
  if (search) body.search = search;
  if (query.specialization) body.specialization = query.specialization;
  if (query.section) body.section = query.section;
  return body;
}

export const eventLearnerPickerService = {
  /** Active departments and programs of the admin's college. */
  getFilters(): Promise<EventLearnerFilters> {
    return post(FiltersSchema, { action: 'get-event-learner-filters' });
  },

  /** Specialization / semester / section values that exist for the chosen department/program (sections narrowed by semester). */
  getFacets(query: EventLearnerFacetQuery): Promise<EventLearnerFacets> {
    return post(FacetsSchema, { action: 'get-event-learner-facets', ...facetBody(query) });
  },

  /** One page of approved learners matching the filters; already registered ones are flagged. */
  listCandidates(query: EventLearnerQuery, page: number, pageSize = EVENT_LEARNER_PAGE_SIZE): Promise<EventLearnerCandidatePage> {
    return post(CandidatePageSchema, { action: 'list-event-candidates', ...filterBody(query), page, page_size: pageSize });
  },

  /** Every not-yet-registered learner id matching the filters (for "Select all"). */
  async listCandidateIds(query: EventLearnerQuery): Promise<string[]> {
    const { learner_ids } = await post(CandidateIdsSchema, { action: 'list-event-candidate-ids', ...filterBody(query) });
    return learner_ids;
  },

  /** Registers all learners in one all-or-nothing request. */
  bulkRegister(eventId: string, learnerIds: string[]): Promise<EventBulkRegisterResult> {
    return post(BulkResultSchema, { action: 'bulk-register-for-event', event_id: eventId, learner_ids: learnerIds });
  },
};
