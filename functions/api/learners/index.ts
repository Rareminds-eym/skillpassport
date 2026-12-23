/**
 * Learners API
 *
 * CRUD operations for learner records.
 * GET /api/learners?id=X — authenticated; full row for the owner, identifiers only for others
 * GET /api/learners — authenticated only, list/filter within org
 * POST /api/learners — authenticated only, create/update learner
 */
import { withAuth, getContextUser } from '../../lib/auth';
import { ROLE_CATEGORIES } from '../../lib/roleCategories';
import { getServiceClient } from '../../lib/supabase';
import type { AuthenticatedPagesContext } from '../../lib/types';
import { apiSuccess, apiError, apiDbError, apiMethodNotAllowed } from '../../lib/response';

export const onRequest = async (context: any) => {
  if (context.request.method === 'GET') return onRequestGet(context);
  if (context.request.method === 'POST') return onRequestPost(context);
  return apiMethodNotAllowed();
};

const onRequestGet = async (context: any) => {
  const env = context.env as Record<string, string>;
  const supabase = getServiceClient(env as any);
  const url = new URL(context.request.url);
  const learnerId = url.searchParams.get('id');

  return withAuth(async (context: AuthenticatedPagesContext) => {
    const user = getContextUser(context);

    // Private imports are excluded by a server-owned predicate, without RLS.
    if (learnerId) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(learnerId)) {
        return apiError(400, 'VALIDATION_ERROR', 'Invalid learner ID', context.request);
      }
      const { data, error } = await supabase
        .from('zoho_recruiter_learners')
        .select('*')
        .or(`id.eq.${learnerId},user_id.eq.${learnerId}`)
        .maybeSingle();

      if (error) return apiDbError(error, context.request);
      if (!data) return apiError(404, 'NOT_FOUND', 'Learner not found', context.request);
      // Non-owners get only the identifiers the public-profile flow pairs with /learners/by-email.
      const learner = data.user_id === user.id ? data : { id: data.id, user_id: data.user_id, email: data.email };
      return apiSuccess({ learner }, context.request);
    }

    const orgFilter = `college_id.eq.${user.org_id},school_id.eq.${user.org_id},universityId.eq.${user.org_id}`;

    // If user is a learner, return their own profile
    const isLearner = user.roles.some((r: string) =>
      ['learner'].includes(r)
    );

    if (isLearner) {
      const { data, error } = await supabase
        .from('learners')
        .select('*')
        .eq('user_id', user.id)
        .maybeSingle();

      if (error && error.code !== 'PGRST116') return apiDbError(error, context.request);
      return apiSuccess({ learner: data || null }, context.request);
    }

    // Admin: list learners in their org
    const limit = parseInt(url.searchParams.get('limit') || '50', 10);
    const offset = parseInt(url.searchParams.get('offset') || '0', 10);
    if (isNaN(limit) || limit < 1) return apiError(400, 'VALIDATION_ERROR', 'limit must be a positive integer', context.request);
    if (isNaN(offset) || offset < 0) return apiError(400, 'VALIDATION_ERROR', 'offset must be a non-negative integer', context.request);

    const { data, error, count } = await supabase
      .from('learners')
      .select('*', { count: 'exact' })
      .or(orgFilter)
      .range(offset, offset + limit - 1)
      .order('created_at', { ascending: false });

    if (error) return apiDbError(error, context.request);
    return apiSuccess({ learners: data, total: count }, context.request);
  })(context);
};

/**
 * POST /api/learners — Create or update learner record
 */
export const onRequestPost = withAuth(async (context: AuthenticatedPagesContext) => {
  const user = getContextUser(context);
  const env = context.env as Record<string, string>;
  const supabase = getServiceClient(env as any);

  const orgFilter = `college_id.eq.${user.org_id},school_id.eq.${user.org_id},universityId.eq.${user.org_id}`;

  let body: Record<string, any>;
  try {
    body = await context.request.json() as any;
  } catch {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON body', context.request);
  }

  // Institution staff may write learners of their own institution; learners only their own row.
  // Nobody can move a learner to another institution or change approval without being staff there.
  const staffRoles: readonly string[] = [...ROLE_CATEGORIES.admin, ...ROLE_CATEGORIES.educator];
  const isStaff = user.roles?.some((r: string) => staffRoles.includes(r));
  const { id, user_id: requestedUserId, ...fields } = body;
  const tenantKeys = ['college_id', 'school_id', 'universityId', 'university_college_id', 'approval_status'];
  const changedTenantKeys = (current: Record<string, unknown>) => tenantKeys.filter(key => key in fields
    && fields[key] !== current[key] && !(isStaff && key !== 'approval_status' && fields[key] === user.org_id)
    && !(isStaff && key === 'approval_status'));

  if (id) {
    const scope = isStaff ? `user_id.eq.${user.id},${orgFilter}` : `user_id.eq.${user.id}`;
    const { data: current, error: readError } = await supabase
      .from('learners').select(tenantKeys.join(',')).eq('id', id).or(scope).maybeSingle();
    if (readError) return apiDbError(readError, context.request);
    if (!current) return apiError(404, 'NOT_FOUND', 'Learner not found', context.request);
    if (changedTenantKeys(current as Record<string, unknown>).length) {
      return apiError(403, 'FORBIDDEN', 'Institution fields can only be changed by staff of that institution', context.request);
    }
    const { data, error } = await supabase
      .from('learners')
      .update(fields)
      .eq('id', id)
      .or(scope)
      .select()
      .single();

    if (error) return apiDbError(error, context.request);
    return apiSuccess({ learner: data }, context.request);
  }

  // Create new: only staff create records for others, and only in their own institution.
  if ((!isStaff && requestedUserId && requestedUserId !== user.id) || changedTenantKeys({}).some(key => fields[key] != null)) {
    return apiError(403, 'FORBIDDEN', 'You can only create your own learner record', context.request);
  }
  const { data, error } = await supabase
    .from('learners')
    .insert({ ...fields, user_id: requestedUserId || user.id })
    .select()
    .single();

  if (error) return apiDbError(error, context.request);
  return apiSuccess({ learner: data }, context.request, 201);
});
