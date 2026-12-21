import { promoPaymentRequired } from './promo-access';
import { SKILLPASSPORT_PRODUCT_ID } from '../../lib/subscription-config';
import { z } from 'zod';
import { apiError } from '../../lib/response';
import { createLogger } from '../../lib/logger';
import type { CreditConsumptionCommand } from '../../lib/subscriptions/credits';
import { refreshSubscriptionCredits } from '../../lib/subscriptions/credit-refresh';
import { subscriptionCreditOccurrenceSchema } from '../../lib/subscriptions/credits';
import boostPolicy from './job-boost-policy.json';
import type { PagesEnv } from '../../lib/types';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getAuthToken } from '../../lib/supabase';
import { applicationFeatureDefinition, catalogInventoryDatabase, readApplicationFeatureInventory } from '../../lib/subscriptions/catalog-inventory';
import { currentSubscriptionSchema, OWNER_PAGE_SIZE, subscriptionFailure } from '../../lib/subscriptions/current-subscription';
import { readApplicationPlanProjection } from '../../lib/subscriptions/publication';
import { authorizeSubscriptionAction, SubscriptionActionDenied, type ActionScope } from '../../lib/subscriptions/action';
import { hasActiveAddonEntitlement } from '../../lib/entitlements';

const uuid = z.string().uuid().transform(value => value.toLowerCase());
/** Published opportunity tiers that include personalized matching. */
export const MATCHED_OPPORTUNITY_ACCESS = {
  key: 'opportunity_access',
  acceptedValues: ['matched_opportunities', 'priority_matching_and_advanced_alerts'],
  addonFeatureKey: 'ai_job_matching',
} as const;
const forbidden = z.object({ kind: z.literal('forbidden') }).strict();
const subject = z.object({ kind: z.enum(['user', 'organization']), id: uuid }).strict();
const pageSchema = z.object({ schemaVersion: z.literal(1), actorId: uuid, productId: uuid,
  items: z.array(z.object({ id: uuid, subject, productId: uuid, kind: z.enum(['initialized', 'uninitialized']) }).passthrough()).max(OWNER_PAGE_SIZE),
  nextCursor: uuid.nullable(),
}).strict();
interface AccessRequest {
  env: PagesEnv; request: Request; actorId: string; subject: ActionScope['subject']; mode: 'read' | 'write';
  actionKey?: string; assessmentCategory?: string;
  feature?: { key: string; acceptedValues?: readonly string[]; addonFeatureKey?: string };
}
function accessFailure(input: AccessRequest, status: number, code: string, message: string) {
  const response = apiError(status, code, message, input.request);
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}
/** Existing authentication/role and resource ownership checks remain the caller's responsibility. */
export async function requireSubscriptionAccess(input: AccessRequest) {
  try {
    const actorId = uuid.parse(input.actorId), productId = uuid.parse(SKILLPASSPORT_PRODUCT_ID);
    const scopedSubject = subject.parse(input.subject), token = getAuthToken(input.request), owner = input.env.SSO_SERVICE;
    if (!token || !owner) return subscriptionFailure(503);
    const ids: string[] = [];
    let uninitialized = 0;
    let cursor: string | null = null;
    for (let page = 0; ; page++) {
      if (page >= 100) throw new Error('Subscription discovery exceeded budget');
      const raw = await owner.listSubscriptionExecutions(token, productId, cursor);
      if (forbidden.safeParse(raw).success) return subscriptionFailure(403);
      const current = pageSchema.parse(raw);
      if (current.actorId !== actorId || current.productId !== productId
        || (current.nextCursor !== null && cursor !== null && current.nextCursor <= cursor)) throw new Error('Subscription discovery scope differs');
      let last = cursor;
      for (const item of current.items) {
        if (item.productId !== productId || (last !== null && item.id <= last)
          || (current.nextCursor !== null && item.id > current.nextCursor)) throw new Error('Subscription discovery sequence differs');
        last = item.id;
        if (item.subject.kind === scopedSubject.kind && item.subject.id === scopedSubject.id) {
          if (item.kind === 'initialized') ids.push(item.id);
          else uninitialized++;
        }
      }
      // A null cursor ends the list only on a short page; the owner always sends a
      // cursor after a full one. Fail closed: a missed subscription could grant access.
      if (current.nextCursor === null) {
        if (current.items.length >= OWNER_PAGE_SIZE) throw new Error('Subscription discovery cursor missing');
        break;
      }
      cursor = current.nextCursor;
    }
    // Multiple executions require explicit owner resolution; array order is not commercial authority.
    if (ids.length === 0 && uninitialized > 0) return accessFailure(input, 409, 'SUBSCRIPTION_SETUP_REQUIRED',
      'Your existing subscription needs setup. Contact support to complete it.');
    if (ids.length === 0) return accessFailure(input, 403, 'SUBSCRIPTION_REQUIRED', 'Choose an available subscription to access this service.');
    if (ids.length !== 1) return accessFailure(input, 409, 'SUBSCRIPTION_REVIEW_REQUIRED', 'Your subscriptions need review. Contact support before continuing.');
    if (input.feature && input.actionKey) throw new Error('Choose an action or a feature requirement');
    if (input.actionKey !== undefined) {
      const raw = await owner.getSubscriptionActionContext(token, ids[0], productId);
      if (forbidden.safeParse(raw).success) return subscriptionFailure(403);
      const binding = z.object({ state: z.object({ planId: uuid, revisionId: uuid }) }).passthrough().parse(raw);
      const stored = await readApplicationPlanProjection(catalogInventoryDatabase(input.env), binding.state.planId, binding.state.revisionId, productId);
      if (stored.projection.bundle.draft.purchaseMode === 'free'
        && await promoPaymentRequired(catalogInventoryDatabase(input.env), actorId)) {
        return accessFailure(input, 402, 'PROMO_PAYMENT_REQUIRED', 'Complete your promotional plan payment to continue.');
      }
      const authorized = authorizeSubscriptionAction(raw, stored.projection, {
        actorId, productId, subject: scopedSubject, mode: input.mode, actionKey: input.actionKey,
        ...(input.assessmentCategory === undefined ? {} : { assessmentCategory: input.assessmentCategory }),
      });
      if (authorized.context.state.id !== ids[0]) throw new Error('Subscription action identity differs');
      return authorized;
    }
    const raw = await owner.getCurrentSubscriptionExecution(token, ids[0], productId);
    if (forbidden.safeParse(raw).success) return subscriptionFailure(403);
    const current = currentSubscriptionSchema.parse(raw);
    if (current.actorId !== actorId || current.state.id !== ids[0] || current.state.productId !== productId
      || current.state.subject.kind !== scopedSubject.kind || current.state.subject.id !== scopedSubject.id) throw new Error('Subscription current scope differs');
    if (current.access === 'suspended' || (input.mode === 'write' && current.access !== 'full')) return subscriptionFailure(403);
    const stored = await readApplicationPlanProjection(catalogInventoryDatabase(input.env), current.state.planId, current.state.revisionId, productId);
    if (stored.projection.bundle.draft.purchaseMode === 'free'
      && await promoPaymentRequired(catalogInventoryDatabase(input.env), actorId)) {
      return accessFailure(input, 402, 'PROMO_PAYMENT_REQUIRED', 'Complete your promotional plan payment to continue.');
    }
    if (input.feature) {
      const { key, acceptedValues } = input.feature;
      if (!key) throw new Error('Invalid feature requirement');
      const draft = stored.projection.bundle.draft;
      if (!draft.audiences.includes(current.audience)) throw new Error('Opportunity audience differs');
      const grants = draft.features.filter(grant => grant.key === key);
      if (acceptedValues !== undefined) {
        if (!acceptedValues.length || new Set(acceptedValues).size !== acceptedValues.length) throw new Error('Invalid feature requirement');
        if (grants.length !== 1 || grants[0].type !== 'enum') throw new Error('Typed opportunity terms unavailable');
        const grant = grants[0];
        if (!grant.enabled || grant.value === null || !acceptedValues.includes(grant.value)) {
          const hasAddon = input.feature.addonFeatureKey
            && await hasActiveAddonEntitlement(catalogInventoryDatabase(input.env), actorId, input.feature.addonFeatureKey,
              scopedSubject.kind === 'organization' ? scopedSubject.id : undefined);
          if (!hasAddon) return accessFailure(input, 403, 'FEATURE_ACCESS_DENIED',
            'Your current plan does not include matched opportunities. You can still browse all job openings below.');
        }
      } else {
        // Boolean feature: an enabled plan grant, or a purchased add-on for
        // the authenticated buyer, scoped to the checkout organization when applicable.
        if (grants.length > 1) throw new Error('Ambiguous feature grant');
        const grant = grants[0];
        if (grant && grant.type !== 'boolean') throw new Error('Boolean feature terms unavailable');
        if (!grant?.enabled) {
          const hasAddon = await hasActiveAddonEntitlement(catalogInventoryDatabase(input.env), actorId, key,
            scopedSubject.kind === 'organization' ? scopedSubject.id : undefined);
          if (!hasAddon) return accessFailure(input, 403, 'FEATURE_ACCESS_DENIED',
            'Your current plan does not include this feature.');
        }
      }
    }
    return { current, bundle: stored.projection.bundle };
  } catch (error) {
    return subscriptionFailure(error instanceof SubscriptionActionDenied ? 403 : 503);
  }
}

const candidateReference = z.object({ id: uuid, user_id: uuid }).passthrough();

const serviceEntitlementSchema = z.object({ allowed: z.boolean() }).strict();
const serviceNumericSchema = z.object({ limit: z.number().int().nullable(), enabled: z.boolean() }).strict();
const serviceOrgSchema = z.object({ organizationId: uuid, seatCount: z.number().int().nullable() }).strict();
const serviceCapacitySchema = z.object({
  subscriptionId: uuid, organizationId: uuid, userId: uuid.nullable(),
  status: z.string(), isOrganizationSubscription: z.boolean(),
  seatCount: z.number().int().nullable(), assignedSeats: z.number().int().nullable(),
  planId: uuid.nullable(), planRevisionId: uuid.nullable(), productId: uuid.nullable(),
  subscriptionStartDate: z.string().nullable(), subscriptionEndDate: z.string().nullable(),
  billingCycle: z.string().nullable(), lifecycleVersion: z.number().int().nullable(),
}).strict();
export type ServiceSubscriptionCapacity = z.infer<typeof serviceCapacitySchema>;
const serviceSubSchema = z.object({
  id: uuid, user_id: uuid.nullable().optional(), organization_id: uuid.nullable().optional(),
  is_organization_subscription: z.boolean().nullable().optional(), product_id: uuid.nullable().optional(),
  plan_id: uuid.nullable().optional(), plan_revision_id: uuid.nullable().optional(),
  status: z.string().nullable().optional(), auto_renew: z.boolean().nullable().optional(),
  subscription_start_date: z.string().nullable().optional(), subscription_end_date: z.string().nullable().optional(),
  cancelled_at: z.string().nullable().optional(), plan_amount: z.coerce.number().nullable().optional(),
  billing_cycle: z.string().nullable().optional(), seat_count: z.number().int().nullable().optional(),
  plan_code: z.string().nullable().optional(), plan_type: z.string().nullable().optional(),
  email: z.string().nullable().optional(), plan_name: z.string().nullable().optional(),
}).passthrough();

export type ServiceSubscriptionRow = z.infer<typeof serviceSubSchema>;

/** Resolve subscription → organization + seat capacity from SSO (service-binding only). */
export async function getServiceSubscriptionOrg(
  env: PagesEnv,
  subscriptionId: string,
): Promise<{ organizationId: string; seatCount: number | null } | null> {
  try {
    const owner = env.SSO_SERVICE;
    if (!owner || typeof owner.getServiceSubscriptionOrg !== 'function') return null;
    const raw = await owner.getServiceSubscriptionOrg(uuid.parse(subscriptionId));
    if (raw === null) return null;
    return serviceOrgSchema.parse(raw);
  } catch {
    return null;
  }
}

/** Full contracted-capacity snapshot for one subscription from SSO (service-binding only). */
export async function getServiceSubscriptionCapacity(
  env: PagesEnv,
  subscriptionId: string,
): Promise<ServiceSubscriptionCapacity | null> {
  try {
    const owner = env.SSO_SERVICE;
    if (!owner || typeof owner.getServiceSubscriptionCapacity !== 'function') return null;
    const raw = await owner.getServiceSubscriptionCapacity(uuid.parse(subscriptionId));
    if (raw === null) return null;
    return serviceCapacitySchema.parse(raw);
  } catch {
    return null;
  }
}

/** Refresh the local capacity snapshot row from SSO for one subscription. */
export async function refreshSubscriptionCapacitySnapshot(
  env: PagesEnv,
  subscriptionId: string,
): Promise<boolean> {
  const capacity = await getServiceSubscriptionCapacity(env, subscriptionId);
  if (!capacity) return false;
  const database = (await import('../../lib/supabase')).getServiceClient(env);
  const { error } = await database.from('subscription_capacity_snapshots').upsert({
    subscription_id: capacity.subscriptionId,
    organization_id: capacity.organizationId,
    user_id: capacity.userId,
    status: capacity.status,
    is_organization_subscription: capacity.isOrganizationSubscription,
    seat_count: capacity.seatCount,
    assigned_seats: capacity.assignedSeats ?? 0,
    plan_id: capacity.planId,
    plan_revision_id: capacity.planRevisionId,
    product_id: capacity.productId,
    subscription_start_date: capacity.subscriptionStartDate,
    subscription_end_date: capacity.subscriptionEndDate,
    billing_cycle: capacity.billingCycle,
    lifecycle_version: capacity.lifecycleVersion,
    synced_at: new Date().toISOString(),
  }, { onConflict: 'subscription_id' });
  return !error;
}

/** Newest active/pending subscription display row for a user, from SSO. */
export async function getServiceUserSubscription(
  env: PagesEnv,
  userId: string,
): Promise<ServiceSubscriptionRow | null> {
  try {
    const owner = env.SSO_SERVICE;
    if (!owner || typeof owner.getServiceUserSubscription !== 'function') return null;
    const raw = await owner.getServiceUserSubscription(uuid.parse(userId), uuid.parse(SKILLPASSPORT_PRODUCT_ID));
    if (raw === null) return null;
    return serviceSubSchema.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Backend-only numeric-limit resolution for quota gates. Delegates to the SSO
 * service-binding RPC (binding-only); resolves the acting USER's own
 * subscriptions, so organization quota checks must pass a user who owns the
 * organization subscription (the SSO side resolves their memberships).
 * Fail-closed: null when no subscription grants the feature or on any failure.
 */
export async function getServiceNumericLimit(
  env: PagesEnv,
  userId: string,
  featureKey: string,
): Promise<{ limit: number | null; enabled: boolean } | null> {
  try {
    const owner = env.SSO_SERVICE;
    if (!owner || typeof owner.getServiceNumericLimit !== 'function') return null;
    const raw = await owner.getServiceNumericLimit(uuid.parse(userId), uuid.parse(SKILLPASSPORT_PRODUCT_ID), featureKey);
    if (raw === null) return null;
    return serviceNumericSchema.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Backend-only entitlement check for cron/batch dispatchers with no user token.
 * Delegates to the SSO service-binding RPC (binding-only, fail-closed):
 * any missing binding, malformed response, or owner failure denies.
 */
export async function hasServiceFeatureEntitlement(
  env: PagesEnv,
  userId: string,
  featureKey: string,
  acceptedValues?: readonly string[],
): Promise<boolean> {
  try {
    const owner = env.SSO_SERVICE;
    if (!owner || typeof owner.getServiceFeatureEntitlement !== 'function') return false;
    const raw = await owner.getServiceFeatureEntitlement(uuid.parse(userId), uuid.parse(SKILLPASSPORT_PRODUCT_ID),
      featureKey, acceptedValues ?? null);
    return serviceEntitlementSchema.parse(raw).allowed;
  } catch {
    return false;
  }
}
const privacy = z.object({ profileVisibility: z.enum(['public', 'recruiters', 'private']), allowRecruiterContact: z.boolean(),
  showEmail: z.boolean(), showPhone: z.boolean() }).passthrough();
export interface CandidateContactPermission { visible: boolean; unlocked: boolean; email: boolean; phone: boolean; location: boolean }
interface RecruiterRequest { env: PagesEnv; request: Request; actorId: string; organizationId: string; database: SupabaseClient }
/** PostgREST sends `.in()` filters in the GET URL; batches keep it under the gateway's URL limit (HTTP 414). */
const IN_FILTER_BATCH = 100;
async function selectInBatches(ids: readonly string[], select: (batch: string[]) => PromiseLike<{ data: unknown[] | null; error: unknown }>) {
  const batches: string[][] = [];
  for (let start = 0; start < ids.length; start += IN_FILTER_BATCH) batches.push(ids.slice(start, start + IN_FILTER_BATCH));
  const results = await Promise.all(batches.map(select));
  if (results.some(result => result.error)) return { data: null, error: true };
  return { data: results.flatMap(result => result.data ?? []), error: null };
}

/** Consent is the learner's existing settings record; absent settings never imply consent. */
export async function readRecruiterContactPermissions(input: RecruiterRequest, candidateValues: readonly unknown[], purpose: 'discovery' | 'profile') {
  let organizationId: string;
  try {
    organizationId = uuid.parse(input.organizationId);
    const decision = await requireSubscriptionAccess({ ...input, subject: { kind: 'organization', id: organizationId },
      mode: 'read', actionKey: 'recruiter.contact.read' });
    if (decision instanceof Response) return decision;
  } catch { return subscriptionFailure(503); }
  // Candidate consent and unlock evidence is application data, not subscription state;
  // report its failures as such so they are not mistaken for a subscription outage.
  try {
    const candidates = z.array(candidateReference).parse(candidateValues);
    // Company verification approval is not required for recruiter access (product decision).
    // Contact details stay protected by learner consent and paid unlocks below.
    const result = new Map<string, CandidateContactPermission>();
    if (!candidates.length) return result;
    const [settings, unlocks] = await Promise.all([
      selectInBatches([...new Set(candidates.map(row => row.user_id))], batch => input.database.from('user_settings').select('user_id,privacy_settings').in('user_id', batch)),
      selectInBatches(candidates.map(row => row.id), batch => input.database.from('candidate_contact_unlocks').select('candidate_id').eq('organization_id', organizationId).in('candidate_id', batch)),
    ]);
    if (settings.error || unlocks.error) throw new Error('Recruiter consent or unlock evidence unavailable');
    const rows = z.array(z.object({ user_id: uuid, privacy_settings: z.unknown() }).strict()).parse(settings.data);
    if (new Set(rows.map(row => row.user_id)).size !== rows.length || rows.some(row => !candidates.some(candidate => candidate.user_id === row.user_id))) throw new Error('Recruiter consent scope differs');
    const unlocked = new Set(z.array(z.object({ candidate_id: uuid }).strict()).parse(unlocks.data).map(row => row.candidate_id));
    if ([...unlocked].some(id => !candidates.some(candidate => candidate.id === id))) throw new Error('Recruiter unlock scope differs');
    for (const candidate of candidates) {
      const consent = privacy.safeParse(rows.find(row => row.user_id === candidate.user_id)?.privacy_settings);
      const visible = consent.success && consent.data.profileVisibility !== 'private'
        && (purpose === 'profile' || consent.data.showInTalentPool === true);
      const permitted = consent.success && visible && consent.data.allowRecruiterContact && unlocked.has(candidate.id);
      result.set(candidate.id, { visible, unlocked: permitted,
        email: permitted && consent.success && consent.data.showEmail,
        phone: permitted && consent.success && consent.data.showPhone,
        location: visible && consent.success && consent.data.showLocation === true });
    }
    return result;
  } catch (error) {
    createLogger('recruiter-contact-permissions', input.env.ENVIRONMENT).error('candidate_privacy_unavailable', undefined,
      { reason: error instanceof z.ZodError ? 'invalid candidate reference' : error instanceof Error ? error.message : 'unknown' });
    return apiError(503, 'CANDIDATE_PRIVACY_UNAVAILABLE', 'Candidate privacy settings could not be verified. Please retry.', input.request);
  }
}

/** Only declared profile fields travel to recruiter clients; raw nested profile/contact data never does. */
const optionalText = z.string().nullable().optional();
const publicCandidateSchema = z.object({ id: uuid, user_id: uuid, name: optionalText, email: z.string().nullable(),
  contact_number: z.union([z.string(), z.number()]).nullable(), university: optionalText, universityId: optionalText,
  branch_field: optionalText, college_school_name: optionalText, course_name: optionalText,
  city: optionalText, state: optionalText, country: optionalText, district_name: optionalText,
  currentCgpa: z.union([z.string(), z.number()]).nullable().optional(), expectedGraduationDate: optionalText,
  created_at: optionalText, updated_at: optionalText, approval_status: optionalText, college_id: optionalText,
  skills: z.array(z.record(z.unknown())).optional(), projects: z.array(z.record(z.unknown())).optional(),
  certificates: z.array(z.record(z.unknown())).optional(), experience: z.array(z.record(z.unknown())).optional(), trainings: z.array(z.record(z.unknown())).optional(),
}).strict();
export function recruiterCandidateView(row: Record<string, unknown>, permission: CandidateContactPermission) {
  const fields = ['id', 'user_id', 'name', 'university', 'universityId', 'branch_field', 'college_school_name', 'course_name',
    'currentCgpa', 'expectedGraduationDate', 'created_at', 'updated_at', 'approval_status', 'college_id'];
  const value: Record<string, unknown> = {};
  for (const field of fields) if (Object.hasOwn(row, field)) value[field] = row[field];
  if (permission.location) for (const field of ['city', 'state', 'country', 'district_name']) if (Object.hasOwn(row, field)) value[field] = row[field];
  const sections: Record<string, readonly string[]> = {
    skills: ['id', 'learner_id', 'name', 'type', 'level', 'enabled', 'verified'],
    projects: ['id', 'learner_id', 'title', 'description', 'status', 'tech_stack', 'enabled'],
    certificates: ['id', 'learner_id', 'title', 'issuer', 'issued_on', 'enabled'],
    experience: ['id', 'learner_id', 'organization', 'role', 'start_date', 'end_date'],
    trainings: ['id', 'learner_id', 'title', 'organization', 'start_date', 'end_date'],
  };
  for (const [section, allowed] of Object.entries(sections)) if (Array.isArray(row[section])) {
    value[section] = row[section].map(item => {
      const record = z.record(z.unknown()).parse(item);
      return Object.fromEntries(allowed.filter(key => Object.hasOwn(record, key)).map(key => [key, record[key]]));
    });
  }
  value.email = permission.email ? row.email : null;
  value.contact_number = permission.phone ? row.contact_number : null;
  return publicCandidateSchema.parse(value);
}

/** Interviews refer to users.id. Cached contact copies never override current consent. */
export async function readRecruiterInterviewViews(input: RecruiterRequest, values: readonly Record<string, unknown>[]) {
  try {
    const rows = z.array(z.object({ learner_id: uuid.nullable() }).passthrough()).parse(values);
    const references = [...new Set(rows.flatMap(row => row.learner_id ? [row.learner_id] : []))];
    let candidates: z.infer<typeof candidateReference>[] = [];
    if (references.length) {
      const result = await input.database.from('zoho_recruiter_learners').select('id,user_id,email,contact_number').in('user_id', references);
      if (result.error) throw new Error('Interview candidate identity unavailable');
      candidates = z.array(candidateReference).parse(result.data);
      if (new Set(candidates.map(row => row.user_id)).size !== candidates.length
        || candidates.some(row => !references.includes(row.user_id))) throw new Error('Interview candidate scope differs');
    }
    const permissions = await readRecruiterContactPermissions(input, candidates, 'profile');
    if (permissions instanceof Response) return permissions;
    const fields = ['id','learner_id','organization_id','candidate_name','job_title','interviewer','interviewer_email','date','duration',
      'status','type','meeting_type','meeting_link','meeting_notes','reminders_sent','completed_date','scorecard','created_by','created_at','updated_at'];
    return rows.flatMap(row => {
      const candidate = candidates.find(item => item.user_id === row.learner_id);
      const permission = candidate && permissions.get(candidate.id);
      if (!candidate || !permission?.visible) return [];
      return [{ ...Object.fromEntries(fields.filter(field => Object.hasOwn(row, field)).map(field => [field, row[field]])),
        candidate_email: permission.email ? z.string().nullable().parse(candidate.email) : null,
        candidate_phone: permission.phone ? z.union([z.string(),z.number()]).nullable().parse(candidate.contact_number) : null }];
    });
  } catch { return subscriptionFailure(503); }
}

/** The signed owner derives the tariff; debit, unlock claim and consent recheck commit together in SQL. */
const contactUnlockAction = 'recruiter.contact.unlock';
const jobBoostAction = 'recruiter.job.boost';
export async function prepareRecruiterSubscriptionCredit(input: RecruiterRequest, actionKey: string, operationId: string) {
  try {
    operationId = uuid.parse(operationId);
    const organizationId = uuid.parse(input.organizationId);
    const decision = await requireSubscriptionAccess({ ...input, subject: { kind: 'organization', id: organizationId },
      mode: 'write', actionKey });
    if (decision instanceof Response) return decision;
    if (!('binding' in decision) || decision.grant.type !== 'metered') return subscriptionFailure(503);
    const { periodEndsAt } = decision.context.state;
    const { subscriptionEndsAt } = decision.context;
    if (periodEndsAt === null || subscriptionEndsAt === null) return subscriptionFailure(403);
    const rules = decision.projection.bundle.includedCredits.rules.filter(rule => rule.featureKey === decision.binding.featureKey
      && rule.recipient === 'organization' && rule.audiences.includes(decision.context.audience));
    const pools = [...new Set(rules.map(rule => rule.poolKey))];
    if (pools.length !== 1) return subscriptionFailure(503);
    const features = (await readApplicationFeatureInventory(input.database)).map(item => {
      const { key, type, ...rest } = applicationFeatureDefinition(item);
      return { key, type, ...('options' in rest ? { options: rest.options } : {}) };
    });
    const token = getAuthToken(input.request);
    if (!token || !input.env.SSO_SERVICE) return subscriptionFailure(503);
    const isResourceAction = actionKey === contactUnlockAction || actionKey === jobBoostAction;
    const raw = await input.env.SSO_SERVICE.prepareSubscriptionCreditExecution(token, decision.context.state.productId,
      { kind: isResourceAction ? 'resource_consume' : 'consume', subscriptionId: decision.context.state.id, recipientId: organizationId,
        poolKey: pools[0], actionKey: decision.binding.actionKey, operationId }, features);
    if (forbidden.safeParse(raw).success) return subscriptionFailure(403);
    const prepared = z.object({ kind: z.literal('consume'), actorId: uuid, command: z.object({ productId: uuid, subscriptionId: uuid,
      recipient: z.object({ kind: z.literal('organization'), id: uuid }).strict(), featureKey: z.string().min(1), poolKey: z.string().min(1),
      operationId: uuid, actionKey: z.string().min(1), amount: z.number().int().min(1).max(2147483647),
      spendingOrder: z.enum(['expires_first', 'oldest_first']) }).strict() }).strict().parse(raw);
    if (prepared.actorId !== input.actorId || prepared.command.productId !== decision.context.state.productId
      || prepared.command.subscriptionId !== decision.context.state.id || prepared.command.recipient.id !== organizationId
      || prepared.command.poolKey !== pools[0] || prepared.command.featureKey !== decision.binding.featureKey
      || prepared.command.operationId !== operationId || prepared.command.actionKey !== decision.binding.actionKey) throw new Error('Recruiter credit preparation scope differs');
    const command: CreditConsumptionCommand = prepared.command;
    if (isResourceAction) {
      const [rule] = rules;
      if (rules.length !== 1 || rule.quantity.kind !== 'finite' || rule.quantity.value === 0
        || rule.cadence.kind !== 'subscription_period' || rule.expiry.kind !== 'allocation_period_end') return subscriptionFailure(403);
      const includedQuantity = rule.quantity.value;
      const refresh = await input.env.SSO_SERVICE.prepareSubscriptionCreditExecution(token, command.productId, {
        kind: 'resource_refresh', actionKey, subscriptionId: command.subscriptionId, recipientId: organizationId,
        ruleId: rule.id, cursor: null,
      }, features);
      if (forbidden.safeParse(refresh).success) return subscriptionFailure(403);
      const scopedPage = z.object({ revisionId: uuid, planId: uuid, nextCursor: z.null(),
        occurrences: z.array(subscriptionCreditOccurrenceSchema).max(1) }).passthrough().parse(refresh);
      if (scopedPage.revisionId !== decision.context.state.revisionId || scopedPage.planId !== decision.context.state.planId
        || scopedPage.occurrences.some(occurrence => occurrence.poolKey !== command.poolKey
          || occurrence.featureKey !== command.featureKey || occurrence.quantity !== includedQuantity
          || occurrence.startsAt !== decision.context.state.periodStartsAt || occurrence.endsAt !== decision.context.state.periodEndsAt
          || occurrence.expiresAt !== occurrence.endsAt)) {
        throw new Error('Recruiter credit refresh scope differs');
      }
      await refreshSubscriptionCredits(input.database, refresh, {
        actorId: input.actorId, productId: command.productId, subscriptionId: command.subscriptionId,
        recipientId: organizationId, ruleId: rule.id, cursor: null,
      });
    }
    return { command, authorization: { actorId: input.actorId, subject: decision.context.state.subject,
      subscriptionId: decision.context.state.id, productId: decision.context.state.productId,
      revisionId: decision.context.state.revisionId, version: decision.context.state.version,
      actionKey, validUntil: Math.min(periodEndsAt, subscriptionEndsAt) } };
  } catch { return subscriptionFailure(503); }
}

export async function boostRecruiterOpportunity(input: RecruiterRequest, opportunityId: string, operationId: string) {
  try {
    const target = uuid.parse(opportunityId);
    const prepared = await prepareRecruiterSubscriptionCredit(input, jobBoostAction, operationId);
    if (prepared instanceof Response) return prepared;
    const durationDays = z.number().int().positive().parse(boostPolicy.durationDays);
    const result = await input.database.rpc('boost_subscription_opportunity', {
      p_actor_id: input.actorId, p_organization_id: input.organizationId, p_opportunity_id: target,
      p_credit_command: prepared.command, p_authorization: prepared.authorization, p_duration_days: durationDays,
    });
    if (result.error) {
      if (String(result.error.message).includes('INSUFFICIENT_SUBSCRIPTION_CREDITS')) return subscriptionFailure(402);
      if (result.error.code === '42501') return subscriptionFailure(403);
      if (result.error.code === '22023') return subscriptionFailure(409);
      if (result.error.code === 'P0002') return new Response(null, { status: 404 });
      throw new Error('Job boost persistence unavailable');
    }
    const receipt = z.object({ opportunity: z.object({
      id: uuid, boosted_until: z.string().datetime({ offset: true }), featured_until: z.string().datetime({ offset: true }).nullable(),
    }).strict(), credits_remaining: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) }).strict().parse(result.data);
    if (receipt.opportunity.id !== target) throw new Error('Job boost acknowledgement differs');
    return receipt;
  } catch { return subscriptionFailure(503); }
}

/** The debit and contact claim commit together in the owning database transaction. */
export async function unlockRecruiterCandidateContact(input: RecruiterRequest, candidateId: string, operationId: string) {
  try {
    candidateId = uuid.parse(candidateId);
    const organizationId = uuid.parse(input.organizationId);
    const prepared = await prepareRecruiterSubscriptionCredit(input, contactUnlockAction, operationId);
    if (prepared instanceof Response) return prepared;
    const result = await input.database.rpc('unlock_subscription_candidate_contact', { p_actor_id: input.actorId,
      p_organization_id: organizationId, p_candidate_id: candidateId, p_credit_command: prepared.command,
      p_authorization: prepared.authorization });
    if (result.error) {
      if (String(result.error.message).includes('INSUFFICIENT_SUBSCRIPTION_CREDITS')) return subscriptionFailure(402);
      if (result.error.code === '42501') return subscriptionFailure(403);
      throw new Error('Recruiter unlock persistence unavailable');
    }
    const receipt = z.object({ candidate: z.object({ id: uuid, name: z.string().nullable(), email: z.string().nullable(), phone: z.union([z.string(), z.number()]).nullable() }).strict(),
      alreadyUnlocked: z.boolean() }).strict().parse(result.data);
    if (receipt.candidate.id !== candidateId) throw new Error('Recruiter candidate acknowledgement differs');
    return receipt;
  } catch { return subscriptionFailure(503); }
}
