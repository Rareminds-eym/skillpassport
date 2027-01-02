/**
 * Attendance policy API (PRD v1.2 FR-01): save, send for review, approve, list.
 * Shared by /api/college-admin/attendance-policy and /api/school-admin/attendance-policy so the existing
 * feature-entitlement gate (admin-gate.ts) covers both. Identity and institution come from the verified
 * token, never from the request body.
 *
 * Interim rule until the PM answers what makes two rules "compatible" (open question Q5):
 * two approved policies of the same institution, same scope level and same target cannot overlap in dates.
 * The API checks first so the message can name the policy in the way. The database rule
 * attendance_policies_no_overlap refuses the second of two approvals made at the same moment.
 */
import type { AuthenticatedPagesContext as AuthenticatedContext } from './types';
import { getContextUser } from './auth';
import { apiDbError, apiError, apiSuccess } from './response';
import { getServiceClient } from './supabase';
import { AdminGateError, resolveAdminOrganizationId } from './admin-gate';

export type PolicyInstitution = 'college' | 'school';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UNITS = ['period', 'daily', 'am_pm'] as const;
// No marking screen exists for these yet (D-02 / Q18), and a published school policy with one of them stops period
// marking. A draft may keep the value; it cannot be approved or published. Remove a unit here once it can be marked.
const UNBUILT_UNITS: readonly string[] = ['daily', 'am_pm'];
const UNBUILT_UNIT_MESSAGE = 'Only per period attendance is available, so only a per period policy can be published.';
// PRD 7.1 precedence, most specific first: offering, cohort or program, institution default.
export const SCOPE_LEVELS = ['institution', 'cohort', 'offering'] as const;
const NIL_ORG = '00000000-0000-0000-0000-000000000001';

export interface PolicyInput {
  scope_level: string;
  scope_ref_id: string | null;
  scope_ref_text: string | null;
  effective_from: string;
  effective_to: string | null;
  timezone: string | null;
  attendance_unit: string | null;
  status_rules: Record<string, unknown> | null;
  lock_rules: Record<string, unknown> | null;
}

export interface PolicyScopeRow {
  scope_level: string;
  scope_ref_id: string | null;
  scope_ref_text: string | null;
  effective_from: string;
  effective_to: string | null;
}

export function isRealDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** A bad timezone would make the future-date check fail later, so it is rejected when the policy is saved. */
export function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Optional rule values an admin may set. Every one is optional and has no default: an empty value means "not decided".
// Nothing reads them yet to calculate attendance (the official rules wait for Product, D-03 / D-04 / D-05).
// Any other key already stored in status_rules / lock_rules is left alone.
const RULE_LIMITS = {
  status_rules: {
    minimum_attendance_percent: { min: 0, max: 100, whole: false, label: 'Minimum attendance' },
    late_after_minutes: { min: 0, max: 1440, whole: true, label: 'Late after' },
    auto_absent_after_minutes: { min: 1, max: 1440, whole: true, label: 'Mark absent after' },
  },
  lock_rules: {
    marking_window_days: { min: 0, max: 365, whole: true, label: 'Marking allowed for' },
  },
} as const;

// Other keys are kept as they are, so only the total size is limited.
const MAX_RULES_LENGTH = 5000;

function checkRuleValues(statusRules: Record<string, unknown> | null, lockRules: Record<string, unknown> | null): string | null {
  const groups = { status_rules: statusRules, lock_rules: lockRules } as const;
  for (const group of ['status_rules', 'lock_rules'] as const) {
    const rules = groups[group];
    if (!rules) continue;
    for (const [key, limit] of Object.entries(RULE_LIMITS[group])) {
      const value = rules[key];
      if (value === undefined || value === null) continue;
      if (typeof value !== 'number' || !Number.isFinite(value) || value < limit.min || value > limit.max || (limit.whole && !Number.isInteger(value))) {
        return `${limit.label} must be ${limit.whole ? 'a whole number' : 'a number'} from ${limit.min} to ${limit.max}`;
      }
    }
  }
  const late = statusRules?.late_after_minutes;
  const absent = statusRules?.auto_absent_after_minutes;
  if (typeof late === 'number' && typeof absent === 'number' && absent <= late) {
    return 'Mark absent after must be later than Late after';
  }
  return null;
}

export function validatePolicyInput(params: Record<string, any>): { ok: true; value: PolicyInput } | { ok: false; message: string } {
  const scopeLevel = typeof params.scopeLevel === 'string' ? params.scopeLevel.trim() : '';
  if (!(SCOPE_LEVELS as readonly string[]).includes(scopeLevel)) {
    return { ok: false, message: 'scopeLevel must be institution, cohort or offering' };
  }

  const scopeRefId = params.scopeRefId ?? null;
  if (scopeRefId !== null && (typeof scopeRefId !== 'string' || !UUID_RE.test(scopeRefId))) {
    return { ok: false, message: 'scopeRefId must be a valid id' };
  }
  let scopeRefText: string | null = null;
  if (params.scopeRefText !== undefined && params.scopeRefText !== null) {
    if (typeof params.scopeRefText !== 'string' || !params.scopeRefText.trim() || params.scopeRefText.trim().length > 50) {
      return { ok: false, message: 'scopeRefText must be 1 to 50 characters' };
    }
    scopeRefText = params.scopeRefText.trim();
  }
  if (scopeRefId !== null && scopeRefText !== null) {
    return { ok: false, message: 'Send scopeRefId or scopeRefText, not both' };
  }
  // The level and the target must agree: a whole-institution policy has no target, the other two need one.
  if (scopeLevel === 'institution' && (scopeRefId !== null || scopeRefText !== null)) {
    return { ok: false, message: 'An institution policy has no target' };
  }
  if (scopeLevel !== 'institution' && scopeRefId === null && scopeRefText === null) {
    return { ok: false, message: 'A cohort or offering policy needs a target (scopeRefId or scopeRefText)' };
  }

  if (!isRealDate(params.effectiveFrom)) return { ok: false, message: 'effectiveFrom must be a real date (YYYY-MM-DD)' };
  const effectiveTo = params.effectiveTo ?? null;
  if (effectiveTo !== null) {
    if (!isRealDate(effectiveTo)) return { ok: false, message: 'effectiveTo must be a real date (YYYY-MM-DD)' };
    if (effectiveTo < params.effectiveFrom) return { ok: false, message: 'effectiveTo cannot be before effectiveFrom' };
  }

  let timezone: string | null = null;
  if (params.timezone !== undefined && params.timezone !== null && params.timezone !== '') {
    if (typeof params.timezone !== 'string' || !isValidTimeZone(params.timezone)) {
      return { ok: false, message: 'timezone is not a valid time zone name' };
    }
    timezone = params.timezone;
  }

  const unit = params.attendanceUnit ?? null;
  if (unit !== null && !(UNITS as readonly string[]).includes(unit)) {
    return { ok: false, message: 'attendanceUnit must be period, daily or am_pm' };
  }

  const rules = params.rules ?? {};
  if (!isPlainObject(rules)) return { ok: false, message: 'rules must be an object' };
  const statusRules = rules.status_rules ?? null;
  const lockRules = rules.lock_rules ?? null;
  if ((statusRules !== null && !isPlainObject(statusRules)) || (lockRules !== null && !isPlainObject(lockRules))) {
    return { ok: false, message: 'status_rules and lock_rules must be objects' };
  }
  if (JSON.stringify([statusRules, lockRules]).length > MAX_RULES_LENGTH) {
    return { ok: false, message: 'status_rules and lock_rules are too large' };
  }
  const ruleProblem = checkRuleValues(statusRules, lockRules);
  if (ruleProblem) return { ok: false, message: ruleProblem };

  return {
    ok: true,
    value: {
      scope_level: scopeLevel,
      scope_ref_id: scopeRefId,
      scope_ref_text: scopeRefText,
      effective_from: params.effectiveFrom,
      effective_to: effectiveTo,
      timezone,
      attendance_unit: unit,
      status_rules: statusRules as Record<string, unknown> | null,
      lock_rules: lockRules as Record<string, unknown> | null,
    },
  };
}

/** True when two policies aim at the same thing at the same level. Text targets compare ignoring case. */
export function sameScope(a: PolicyScopeRow, b: PolicyScopeRow): boolean {
  return a.scope_level === b.scope_level
    && (a.scope_ref_id ?? null) === (b.scope_ref_id ?? null)
    && (a.scope_ref_text ?? '').toLowerCase() === (b.scope_ref_text ?? '').toLowerCase();
}

/** Dates are inclusive. An empty end date means "no end". */
export function datesOverlap(a: PolicyScopeRow, b: PolicyScopeRow): boolean {
  const aEnd = a.effective_to ?? '9999-12-31';
  const bEnd = b.effective_to ?? '9999-12-31';
  return a.effective_from <= bEnd && b.effective_from <= aEnd;
}

export function tokenOrgId(user: { org_id?: string }): string | undefined {
  const raw = user.org_id;
  return raw && raw !== NIL_ORG ? raw : undefined;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 2026-12-30 -> "30 Dec 2026" */
export function dayText(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** A policy cannot be published until it says how attendance is counted (period, daily or morning/afternoon). */
export const UNIT_REQUIRED_MESSAGE = 'Choose how attendance is counted (per period, per day or morning / afternoon) before publishing.';

/** Plain-English refusal that names the approved policy in the way, so the admin knows which dates to change. */
export function overlapMessage(clash: { effective_from: string; effective_to: string | null }): string {
  const day = dayText;
  const covers = clash.effective_to ? `${day(clash.effective_from)} to ${day(clash.effective_to)}` : `${day(clash.effective_from)} onwards`;
  return `These dates overlap a policy that is already published (${covers}). Change the start or end date so they do not overlap, then publish again.`;
}

/** The database refused to approve because another approval of the same dates was saved first. */
function lostOverlapRace(error: { code?: string; message?: string }): boolean {
  return error.code === '23P01' || /attendance_policies_no_overlap/.test(error.message ?? '');
}
const OVERLAP_RACE_MESSAGE = 'These dates overlap a policy that was just published. Refresh the list, change the start or end date, then publish again.';

/** An approved policy that covers the same scope and overlapping dates, if there is one. */
async function findOverlap(supabase: any, column: string, orgId: string, policy: Record<string, any>) {
  const { data, error } = await supabase.from('attendance_policies')
    .select('id, scope_level, scope_ref_id, scope_ref_text, effective_from, effective_to')
    .eq(column, orgId).eq('state', 'approved').eq('scope_level', policy.scope_level).neq('id', policy.id);
  if (error) return { error };
  const clash = (data ?? []).find((other: PolicyScopeRow) => sameScope(policy as PolicyScopeRow, other) && datesOverlap(policy as PolicyScopeRow, other));
  return { clash };
}

export async function handleAttendancePolicyRequest(context: AuthenticatedContext, type: PolicyInstitution): Promise<Response> {
  const startTime = Date.now();
  const request = context.request;
  const user = getContextUser(context as any);
  // The routes check this too. Repeated here so the handler is safe whoever calls it.
  if (!(user as { roles?: readonly string[] }).roles?.includes(`${type}_admin`)) {
    return apiError(403, 'FORBIDDEN', 'Institution admin access required', request, { startTime });
  }

  let body: Record<string, any>;
  try {
    body = await request.json() as Record<string, any>;
  } catch {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON body', request, { startTime });
  }
  if (!isPlainObject(body)) return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON body', request, { startTime });
  const { action, ...params } = body;
  if (!action || typeof action !== 'string') return apiError(400, 'VALIDATION_ERROR', 'Missing action parameter', request, { startTime });

  const supabase = getServiceClient(context.env as any);
  const column = type === 'college' ? 'college_id' : 'school_id';

  try {
    let orgId: string | null;
    try {
      orgId = await resolveAdminOrganizationId(supabase, user.id, type, tokenOrgId(user as { org_id?: string }));
    } catch (error) {
      if (error instanceof AdminGateError) return apiError(403, 'FORBIDDEN', 'Unable to verify your institution', request, { startTime });
      throw error;
    }
    if (!orgId) return apiError(403, 'FORBIDDEN', 'Unable to verify your institution', request, { startTime });

    const loadPolicy = async (policyId: unknown) => {
      if (typeof policyId !== 'string' || !UUID_RE.test(policyId)) return { error: apiError(400, 'VALIDATION_ERROR', 'policyId must be a valid id', request, { startTime }) };
      const { data, error } = await supabase.from('attendance_policies').select('*').eq('id', policyId).eq(column, orgId).maybeSingle();
      if (error) return { error: apiDbError(error, request, { startTime }) };
      if (!data) return { error: apiError(404, 'NOT_FOUND', 'Policy not found', request, { startTime }) };
      return { policy: data as Record<string, any> };
    };

    switch (action) {
      case 'list-attendance-policies': {
        let query = supabase.from('attendance_policies').select('*').eq(column, orgId);
        if (typeof params.state === 'string' && params.state) query = query.eq('state', params.state);
        if (typeof params.scopeLevel === 'string' && params.scopeLevel) query = query.eq('scope_level', params.scopeLevel);
        const { data, error } = await query.order('effective_from', { ascending: false });
        if (error) return apiDbError(error, request, { startTime });
        return apiSuccess({ policies: data ?? [] }, request, { startTime });
      }

      case 'save-attendance-policy': {
        const checked = validatePolicyInput(params);
        if (!checked.ok) return apiError(400, 'VALIDATION_ERROR', checked.message, request, { startTime });

        if (params.policyId === undefined || params.policyId === null) {
          const { data, error } = await supabase.from('attendance_policies')
            .insert({ ...checked.value, [column]: orgId, state: 'draft', created_by: user.id })
            .select().single();
          if (error) return apiDbError(error, request, { startTime });
          return apiSuccess({ policy: data }, request, { startTime });
        }

        const loaded = await loadPolicy(params.policyId);
        if (loaded.error) return loaded.error;
        if (loaded.policy!.state !== 'draft') {
          return apiError(409, 'INVALID_STATE', 'Only a draft policy can be edited', request, { startTime });
        }
        const { data, error } = await supabase.from('attendance_policies')
          .update(checked.value)
          .eq('id', params.policyId).eq(column, orgId).eq('state', 'draft')
          .select().maybeSingle();
        if (error) return apiDbError(error, request, { startTime });
        if (!data) return apiError(409, 'INVALID_STATE', 'Only a draft policy can be edited', request, { startTime });
        return apiSuccess({ policy: data }, request, { startTime });
      }

      case 'submit-attendance-policy-review': {
        const loaded = await loadPolicy(params.policyId);
        if (loaded.error) return loaded.error;
        const { data, error } = await supabase.from('attendance_policies')
          .update({ state: 'in_review' })
          .eq('id', params.policyId).eq(column, orgId).eq('state', 'draft')
          .select().maybeSingle();
        if (error) return apiDbError(error, request, { startTime });
        if (!data) return apiError(409, 'INVALID_STATE', 'Only a draft policy can be sent for review', request, { startTime });
        return apiSuccess({ policy: data }, request, { startTime });
      }

      case 'approve-attendance-policy': {
        const loaded = await loadPolicy(params.policyId);
        if (loaded.error) return loaded.error;
        const policy = loaded.policy!;
        if (policy.state !== 'in_review') {
          return apiError(409, 'INVALID_STATE', 'Only a policy in review can be approved', request, { startTime });
        }
        if (policy.created_by === user.id) {
          return apiError(403, 'SELF_APPROVAL', 'You cannot approve a policy you created', request, { startTime });
        }
        if (!policy.attendance_unit) return apiError(400, 'VALIDATION_ERROR', UNIT_REQUIRED_MESSAGE, request, { startTime });
        if (UNBUILT_UNITS.includes(policy.attendance_unit)) return apiError(400, 'VALIDATION_ERROR', UNBUILT_UNIT_MESSAGE, request, { startTime });

        const overlap = await findOverlap(supabase, column, orgId, policy);
        if (overlap.error) return apiDbError(overlap.error, request, { startTime });
        if (overlap.clash) {
          return apiError(409, 'POLICY_OVERLAP', overlapMessage(overlap.clash), request, { startTime });
        }

        const { data, error } = await supabase.from('attendance_policies')
          .update({ state: 'approved', approved_by: user.id, approved_at: new Date().toISOString(), approval_path: 'reviewed' })
          .eq('id', policy.id).eq(column, orgId).eq('state', 'in_review')
          .select().maybeSingle();
        if (error && lostOverlapRace(error)) return apiError(409, 'POLICY_OVERLAP', OVERLAP_RACE_MESSAGE, request, { startTime });
        if (error) return apiDbError(error, request, { startTime });
        if (!data) return apiError(409, 'INVALID_STATE', 'Only a policy in review can be approved', request, { startTime });
        return apiSuccess({ policy: data }, request, { startTime });
      }

      case 'publish-attendance-policy': {
        // The admin publishes their own policy directly. The route already limits this to the institution's admin.
        const loaded = await loadPolicy(params.policyId);
        if (loaded.error) return loaded.error;
        const policy = loaded.policy!;
        if (policy.state !== 'draft' && policy.state !== 'in_review') {
          return apiError(409, 'INVALID_STATE', 'Only a draft policy can be published', request, { startTime });
        }
        if (!policy.attendance_unit) return apiError(400, 'VALIDATION_ERROR', UNIT_REQUIRED_MESSAGE, request, { startTime });
        if (UNBUILT_UNITS.includes(policy.attendance_unit)) return apiError(400, 'VALIDATION_ERROR', UNBUILT_UNIT_MESSAGE, request, { startTime });
        const overlap = await findOverlap(supabase, column, orgId, policy);
        if (overlap.error) return apiDbError(overlap.error, request, { startTime });
        if (overlap.clash) {
          return apiError(409, 'POLICY_OVERLAP', overlapMessage(overlap.clash), request, { startTime });
        }
        // Only someone else's policy that was sent for review counts as reviewed; anything else is a direct publish.
        const approvalPath = policy.state === 'in_review' && policy.created_by !== user.id ? 'reviewed' : 'admin_direct';
        const { data, error } = await supabase.from('attendance_policies')
          .update({ state: 'approved', approved_by: user.id, approved_at: new Date().toISOString(), approval_path: approvalPath })
          .eq('id', policy.id).eq(column, orgId).in('state', ['draft', 'in_review'])
          .select().maybeSingle();
        if (error && lostOverlapRace(error)) return apiError(409, 'POLICY_OVERLAP', OVERLAP_RACE_MESSAGE, request, { startTime });
        if (error) return apiDbError(error, request, { startTime });
        if (!data) return apiError(409, 'INVALID_STATE', 'Only a draft policy can be published', request, { startTime });
        return apiSuccess({ policy: data }, request, { startTime });
      }

      case 'delete-attendance-policy': {
        // Only a draft can be deleted. A draft was never published, so no register or report has used it.
        // Published policies are history (PRD 13) and are never deleted; they can only be ended.
        const loaded = await loadPolicy(params.policyId);
        if (loaded.error) return loaded.error;
        if (loaded.policy!.state !== 'draft') {
          return apiError(409, 'INVALID_STATE', 'Only a draft policy can be deleted. A published policy can be ended instead.', request, { startTime });
        }
        const { data, error } = await supabase.from('attendance_policies')
          .delete()
          .eq('id', loaded.policy!.id).eq(column, orgId).eq('state', 'draft')
          .select('id').maybeSingle();
        if (error) return apiDbError(error, request, { startTime });
        if (!data) return apiError(409, 'INVALID_STATE', 'Only a draft policy can be deleted. A published policy can be ended instead.', request, { startTime });
        return apiSuccess({ deleted: true, id: data.id }, request, { startTime });
      }

      case 'end-attendance-policy': {
        // The only change allowed on a published policy: bring its end date forward. Every other field stays as it was.
        const loaded = await loadPolicy(params.policyId);
        if (loaded.error) return loaded.error;
        const policy = loaded.policy!;
        if (policy.state !== 'approved') {
          return apiError(409, 'INVALID_STATE', 'Only a published policy can be ended', request, { startTime });
        }
        const endDate = params.endDate;
        if (!isRealDate(endDate)) return apiError(400, 'VALIDATION_ERROR', 'endDate must be a real date (YYYY-MM-DD)', request, { startTime });
        if (endDate < policy.effective_from) {
          return apiError(400, 'VALIDATION_ERROR', `The end date cannot be before the policy starts (${dayText(policy.effective_from)})`, request, { startTime });
        }
        if (policy.effective_to && endDate >= policy.effective_to) {
          return apiError(400, 'VALIDATION_ERROR',
            `A published policy can only be shortened. It already ends on ${dayText(policy.effective_to)}; choose an earlier date.`, request, { startTime });
        }

        // The last day this policy was actually used: the latest register or session stamped with it.
        const [registers, sessions] = await Promise.all([
          supabase.from('attendance_registers').select('register_date').eq('policy_id', policy.id).order('register_date', { ascending: false }).limit(1),
          supabase.from('college_attendance_sessions').select('date').eq('policy_id', policy.id).order('date', { ascending: false }).limit(1),
        ]);
        if (registers.error) return apiDbError(registers.error, request, { startTime });
        if (sessions.error) return apiDbError(sessions.error, request, { startTime });
        const used = [registers.data?.[0]?.register_date, sessions.data?.[0]?.date].filter(Boolean).sort().pop() as string | undefined;
        if (used && endDate < String(used).slice(0, 10)) {
          return apiError(409, 'POLICY_IN_USE',
            `This policy has already been used for attendance up to ${dayText(String(used))}. Choose that date or a later one.`, request, { startTime });
        }

        const { data, error } = await supabase.from('attendance_policies')
          .update({ effective_to: endDate, ended_by: user.id, ended_at: new Date().toISOString() })
          .eq('id', policy.id).eq(column, orgId).eq('state', 'approved')
          .select().maybeSingle();
        if (error) return apiDbError(error, request, { startTime });
        if (!data) return apiError(409, 'INVALID_STATE', 'Only a published policy can be ended', request, { startTime });
        return apiSuccess({ policy: data }, request, { startTime });
      }

      default:
        return apiError(400, 'VALIDATION_ERROR', `Unknown action: ${action}`, request, { startTime });
    }
  } catch (error: any) {
    console.error(`[attendance-policy] action=${action}:`, error?.message || error);
    return apiDbError(error, request, { startTime });
  }
}
