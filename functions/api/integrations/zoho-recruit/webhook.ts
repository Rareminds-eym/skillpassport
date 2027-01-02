/**
 * ZOHO-WEBHOOK-01: Zoho Recruit -> SkillPassport candidate-application webhook
 *
 * POST /api/integrations/zoho-recruit/webhook
 *
 * Receives a candidate create/edit event from a Zoho Recruit Workflow Rule
 * and either links/creates a SkillPassport account and inserts a new
 * applied_jobs row, or updates the application_status of an existing one.
 *
 * A payload with only `secret` and `candidate_id` makes SkillPassport read the
 * candidate and their job openings through sp-dashboard's private binding.
 *
 * See docs/zoho-recruit-webhook-tsd.yml for the full design, including the
 * (zoho_candidate_id, opportunity_id) and (learner_id, opportunity_id) dedup
 * checks and the edge cases they cover.
 */

import { apiError, apiSuccess } from '../../../lib/response';
import { createSupabaseAdminClient } from '../../../lib/supabase';
import { safeEqual } from '../../../lib/sync-auth';
import { ssoCreateCandidateUser, ssoGetUserByEmail } from '../../../lib/sso-client';
import { handleUnifiedSignup } from '../../user/handlers/unified';
import type { PagesEnv } from '../../../lib/types';

const MAX_BODY_BYTES = 8192;

interface ZohoWebhookPayload {
  secret?: string;
  event_type?: string;
  candidate_id?: string;
  name?: string;
  email?: string;
  status?: string;
  job_id?: string;
  expected_salary?: string;
  experience_years?: string;
  current_job_title?: string;
}

interface ApplicationEvent {
  candidateId: string;
  email: string;
  name?: string;
  jobId: string;
  status?: string;
  profile: Record<string, string>;
}

type RecordResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; status: number; code: string; message: string };

const done = (data: Record<string, unknown>): RecordResult => ({ ok: true, data });
// Zoho sends text, but the body may be JSON, so never assume a value is a string.
const text = (value: unknown): string | undefined => (typeof value === 'string' ? value.trim() : undefined);
const fail = (status: number, code: string, message: string): RecordResult => ({ ok: false, status, code, message });

/**
 * Zoho's raw Candidate Status values vary by account configuration. Map the
 * ones we know to our check_application_status enum; anything unrecognized
 * is left alone (update) or defaulted to 'applied' (insert) rather than
 * risking a constraint violation on a guessed value.
 */
const STATUS_MAP: Record<string, string> = {
  'new': 'applied',
  'applied': 'applied',
  'in review': 'under_review',
  'under review': 'under_review',
  'screening': 'under_review',
  'interview scheduled': 'interview_scheduled',
  'interview': 'interviewed',
  'interviewed': 'interviewed',
  'offer': 'offer_received',
  'offer made': 'offer_received',
  'offer received': 'offer_received',
  'hired': 'accepted',
  'accepted': 'accepted',
  'rejected': 'rejected',
  'not selected': 'rejected',
  'withdrawn': 'withdrawn',
};

function mapZohoStatus(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const key = raw.trim().toLowerCase();
  return Object.hasOwn(STATUS_MAP, key) ? STATUS_MAP[key] : undefined;
}

async function parseBody(request: Request): Promise<ZohoWebhookPayload | null> {
  const contentLength = request.headers.get('content-length');
  if (contentLength && Number(contentLength) > MAX_BODY_BYTES) return null;

  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return null;

  const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  try {
    if (contentType === 'application/json') {
      return JSON.parse(text);
    }
    if (contentType === 'application/x-www-form-urlencoded') {
      const params = new URLSearchParams(text);
      return Object.fromEntries(params.entries());
    }
    // Zoho's webhook action does not let us pick the exact content-type it
    // sends; try JSON first, then form-encoding, rather than rejecting.
    try {
      return JSON.parse(text);
    } catch {
      const params = new URLSearchParams(text);
      return Object.fromEntries(params.entries());
    }
  } catch {
    return null;
  }
}

export const onRequestPost: PagesFunction<PagesEnv> = async (context) => {
  const { request, env } = context;

  let payload: ZohoWebhookPayload | null;
  try {
    payload = await parseBody(request);
  } catch {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid request body', request);
  }
  if (!payload) {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid or oversized request body', request);
  }

  // 1. Verify shared secret (body parameter, not a header - Zoho's webhook
  // action UI has no custom-header option).
  if (!env.ZOHO_WEBHOOK_SECRET) {
    console.error('[zoho-webhook] ZOHO_WEBHOOK_SECRET is not configured - rejecting all requests');
    return apiError(500, 'INTERNAL_ERROR', 'Webhook secret not configured', request);
  }
  const providedSecret = typeof payload.secret === 'string' ? payload.secret : '';
  if (providedSecret.length === 0 || !(await safeEqual(providedSecret, env.ZOHO_WEBHOOK_SECRET))) {
    return apiError(401, 'UNAUTHORIZED', 'Invalid or missing webhook secret', request);
  }

  const candidateId = text(payload.candidate_id);
  const email = text(payload.email)?.toLowerCase();
  const name = text(payload.name);
  const jobId = text(payload.job_id);

  // ID-only event: Zoho sends no candidate details, so read them ourselves.
  if (candidateId && !email && !jobId) {
    return recordFromCandidateId(env, request, candidateId);
  }

  // Candidate-profile fields are optional and purely additive - Zoho may
  // omit any of them (e.g. for a bare status-change event), so each is only
  // included in the stored snapshot when present.
  const candidateProfile = profileFrom(
    payload.expected_salary,
    payload.experience_years,
    payload.current_job_title,
  );

  if (!candidateId || !email || !jobId) {
    // Key names only, never the secret or the values.
    console.warn(
      '[zoho-webhook] Missing required field(s). Keys received:',
      Object.keys(payload),
      '| candidate_id present:', !!candidateId,
      '| email present:', !!email,
      '| job_id present:', !!jobId,
    );
    return apiError(400, 'VALIDATION_ERROR', 'Missing candidate_id, email, or job_id', request);
  }

  const result = await recordApplication(env, {
    candidateId,
    email,
    name,
    jobId,
    status: text(payload.status),
    profile: candidateProfile,
  });
  return result.ok
    ? apiSuccess(result.data, request)
    : apiError(result.status, result.code, result.message, request);
};

async function recordFromCandidateId(env: PagesEnv, request: Request, candidateId: string): Promise<Response> {
  const unavailable = () =>
    apiError(503, 'CANDIDATE_LOOKUP_UNAVAILABLE', 'Could not read the candidate from Zoho', request);
  if (!env.ZOHO_CANDIDATE_LOOKUP) {
    console.error('[zoho-webhook] ZOHO_CANDIDATE_LOOKUP binding is not configured');
    return unavailable();
  }

  let found;
  try {
    found = await env.ZOHO_CANDIDATE_LOOKUP.lookupCandidate(candidateId);
  } catch (err) {
    console.error('[zoho-webhook] lookupCandidate failed', err);
    return unavailable();
  }
  if (!found.ok) {
    console.error('[zoho-webhook] lookupCandidate was refused', found.reason);
    if (found.reason === 'INVALID_CANDIDATE_ID') {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid candidate_id', request);
    }
    if (found.reason === 'NOT_FOUND') {
      return apiError(404, 'CANDIDATE_NOT_FOUND', 'Candidate not found in Zoho', request);
    }
    return unavailable();
  }

  const { candidate, jobs } = found;
  const email = candidate.email.trim().toLowerCase();
  if (!email) return apiError(422, 'VALIDATION_ERROR', 'Candidate has no email in Zoho', request);

  // One at a time: the first job may create the account the next one reuses.
  const applications: Record<string, unknown>[] = [];
  const failures: { status: number; code: string; message: string }[] = [];
  for (const { id: jobId, status } of jobs) {
    const result = await recordApplication(env, {
      candidateId,
      email,
      name: candidate.name,
      jobId,
      status: status || candidate.status,
      profile: profileFrom(candidate.expectedSalary, candidate.experienceYears, candidate.currentJobTitle),
    });
    if (result.ok) {
      applications.push({ job_id: jobId, ...result.data });
    } else {
      failures.push(result);
      applications.push({ job_id: jobId, status: 'failed', code: result.code });
    }
  }

  // An unknown job must not hide the others, but a server error must be visible to Zoho.
  const serverFailure = failures.find((failure) => failure.status >= 500);
  const failure = serverFailure ?? (failures.length === jobs.length ? failures[0] : undefined);
  if (failure) return apiError(failure.status, failure.code, failure.message, request);
  const status = failures.length ? 'partial' : jobs.length ? 'processed' : 'no_jobs';
  return apiSuccess({ status, applications }, request);
}

function profileFrom(expectedSalary?: unknown, experienceYears?: unknown, currentJobTitle?: unknown) {
  const profile: Record<string, string> = {};
  if (text(expectedSalary)) profile.expected_salary = text(expectedSalary)!;
  if (text(experienceYears)) profile.experience_years = text(experienceYears)!;
  if (text(currentJobTitle)) profile.current_job_title = text(currentJobTitle)!;
  return profile;
}

async function recordApplication(
  env: PagesEnv,
  event: ApplicationEvent,
): Promise<RecordResult> {
  const { candidateId, email, name, jobId, profile: candidateProfile } = event;
  const hasCandidateProfile = Object.keys(candidateProfile).length > 0;

  const supabase = createSupabaseAdminClient(env);

  // 2. Resolve job_id -> opportunity_id via the existing Zoho job-sync
  // tables (read-only - this integration does not write to them).
  const { data: stagedJob, error: stagedJobError } = await supabase
    .from('zoho_staged_records')
    .select('id')
    .eq('module', 'Job_Openings')
    .eq('external_id', jobId)
    .maybeSingle();
  if (stagedJobError) {
    console.error('[zoho-webhook] Failed to look up zoho_staged_records', stagedJobError);
    return fail(500, 'INTERNAL_ERROR', 'Failed to resolve job_id');
  }
  if (!stagedJob) {
    console.warn(`[zoho-webhook] job_id ${jobId} has no matching zoho_staged_records row`);
    return fail(422, 'JOB_NOT_FOUND', 'job_id does not resolve to a known opportunity');
  }

  const { data: jobLink, error: jobLinkError } = await supabase
    .from('zoho_job_links')
    .select('target_id')
    .eq('record_id', stagedJob.id)
    .maybeSingle();
  if (jobLinkError) {
    console.error('[zoho-webhook] Failed to look up zoho_job_links', jobLinkError);
    return fail(500, 'INTERNAL_ERROR', 'Failed to resolve job_id');
  }
  if (!jobLink) {
    console.warn(`[zoho-webhook] job_id ${jobId} not yet approved/published into opportunities`);
    return fail(422, 'JOB_NOT_FOUND', 'job_id does not resolve to a known opportunity');
  }
  const opportunityId = jobLink.target_id as string;

  const incomingStatus = mapZohoStatus(event.status);

  // 3. Primary dedup: has this exact (candidate, job) pair been recorded
  // from Zoho before, regardless of event_type?
  const { data: existingZohoRow, error: existingZohoError } = await supabase
    .from('applied_jobs')
    .select('id')
    .eq('zoho_candidate_id', candidateId)
    .eq('opportunity_id', opportunityId)
    .maybeSingle();
  if (existingZohoError) {
    console.error('[zoho-webhook] Failed to look up applied_jobs by zoho_candidate_id', existingZohoError);
    return fail(500, 'INTERNAL_ERROR', 'Failed to check existing application');
  }

  if (existingZohoRow) {
    if (incomingStatus || hasCandidateProfile) {
      const { error: updateError } = await supabase
        .from('applied_jobs')
        .update({
          ...(incomingStatus ? { application_status: incomingStatus } : {}),
          ...(hasCandidateProfile ? { zoho_candidate_profile: candidateProfile } : {}),
          updated_at: new Date().toISOString(),
        })
        .eq('id', existingZohoRow.id);
      if (updateError) {
        console.error('[zoho-webhook] Failed to update application_status', updateError);
        return fail(500, 'INTERNAL_ERROR', 'Failed to update application status');
      }
    }
    return done({ status: 'status_updated', applied_job_id: existingZohoRow.id });
  }

  // 4. Not a known Zoho-sourced application - resolve or create the
  // SkillPassport account, then repair/create the application profile
  // synchronously (handleUnifiedSignup is idempotent, so calling it even
  // for a pre-existing account is safe and closes the race window where
  // the learners row hasn't been created yet).
  let ssoUser: { id: string; email: string; is_email_verified: boolean } | null;
  try {
    ssoUser = await ssoGetUserByEmail(env as any, email);
  } catch (err) {
    console.error('[zoho-webhook] ssoGetUserByEmail failed', err);
    return fail(500, 'INTERNAL_ERROR', 'Failed to look up account');
  }

  let tempPasswordIssued = false;
  if (!ssoUser) {
    let created: Awaited<ReturnType<typeof ssoCreateCandidateUser>> | undefined;
    try {
      created = await ssoCreateCandidateUser(env as any, { email, name: name || email });
    } catch (err) {
      console.error('[zoho-webhook] ssoCreateCandidateUser threw', err);
    }
    if (created?.success && created.user_id) {
      ssoUser = { id: created.user_id, email, is_email_verified: true };
      tempPasswordIssued = true;
    } else {
      // Zoho's Create, Edit and Status Change rules can fire together, so a
      // parallel request may have created this account first.
      try {
        ssoUser = await ssoGetUserByEmail(env as any, email);
      } catch (err) {
        console.error('[zoho-webhook] ssoGetUserByEmail retry failed', err);
      }
      if (!ssoUser) {
        console.error('[zoho-webhook] ssoCreateCandidateUser failed', created?.error);
        return fail(500, 'INTERNAL_ERROR', 'Failed to create candidate account');
      }
    }
  }

  const userId = ssoUser.id;
  const findLearner = () =>
    supabase.from('learners').select('id').eq('user_id', userId).maybeSingle();

  // An account that already has a learner profile needs no signup call, which
  // would also rewrite its metadata. A brand-new account always goes through
  // signup, exactly as before.
  let learnerRow: { id: string } | null = null;
  if (!tempPasswordIssued) {
    const existing = await findLearner();
    if (existing.error) {
      console.error('[zoho-webhook] Failed to look up learners row', existing.error);
      return fail(500, 'INTERNAL_ERROR', 'Failed to resolve learner profile');
    }
    learnerRow = existing.data;
  }

  if (!learnerRow) {
    const { first, last } = splitNameForSignup(name || email);
    // handleUnifiedSignup() derives its base URL from this request's origin
    // (new URL(request.url).origin), so this must be the real public app URL,
    // not a placeholder (e.g. "https://internal").
    const unifiedSignupRequest = new Request(`${env.APP_URL}/api/user/signup/unified`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: ssoUser.id,
        email,
        firstName: first,
        lastName: last,
        role: 'learner',
      }),
    });
    const signupResponse = await handleUnifiedSignup(unifiedSignupRequest, env, ssoUser.id, {
      // The invitation email from the SSO worker already holds the password and a login button.
      sendWelcomeEmail: false,
    });
    if (!signupResponse.ok) {
      const signupBody = (await signupResponse.json().catch(() => null)) as { error?: { code?: string } } | null;
      console.error('[zoho-webhook] handleUnifiedSignup failed', signupBody);
      const rejected = signupResponse.status >= 400 && signupResponse.status < 500;
      return fail(
        rejected ? signupResponse.status : 500,
        rejected ? (signupBody?.error?.code ?? 'SIGNUP_REJECTED') : 'INTERNAL_ERROR',
        'Failed to create application profile',
      );
    }

    const created = await findLearner();
    if (created.error) {
      console.error('[zoho-webhook] Failed to resolve learners row after signup', created.error);
      return fail(500, 'INTERNAL_ERROR', 'Failed to resolve learner profile');
    }
    if (!created.data) {
      if (tempPasswordIssued) {
        console.error('[zoho-webhook] Learner profile missing after signup for a new account');
        return fail(500, 'INTERNAL_ERROR', 'Failed to resolve learner profile');
      }
      // The email belongs to an existing account that is not a learner (staff, educator).
      console.warn('[zoho-webhook] Existing account is not a learner; application not recorded');
      return fail(422, 'ACCOUNT_NOT_LEARNER', 'The account for this email is not a learner account');
    }
    learnerRow = created.data;
  }
  const learnerId = learnerRow.id;

  // 5. Secondary dedup: a native SkillPassport application (applied
  // directly, not via Zoho) for the same person + job already exists.
  // Reconcile into it instead of inserting a duplicate row.
  const { data: nativeRow, error: nativeRowError } = await supabase
    .from('applied_jobs')
    .select('id')
    .eq('learner_id', learnerId)
    .eq('opportunity_id', opportunityId)
    .maybeSingle();
  if (nativeRowError) {
    console.error('[zoho-webhook] Failed to look up native applied_jobs row', nativeRowError);
    return fail(500, 'INTERNAL_ERROR', 'Failed to check existing application');
  }

  if (nativeRow) {
    const { error: reconcileError } = await supabase
      .from('applied_jobs')
      .update({
        zoho_candidate_id: candidateId,
        ...(incomingStatus ? { application_status: incomingStatus } : {}),
        ...(hasCandidateProfile ? { zoho_candidate_profile: candidateProfile } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq('id', nativeRow.id);
    if (reconcileError) {
      if (reconcileError.code === '23505') {
        return refreshRecordedApplication(supabase, candidateId, opportunityId, incomingStatus, candidateProfile);
      }
      console.error('[zoho-webhook] Failed to reconcile native applied_jobs row', reconcileError);
      return fail(500, 'INTERNAL_ERROR', 'Failed to reconcile existing application');
    }
    return done({ status: 'reconciled', applied_job_id: nativeRow.id });
  }

  // 6. New application.
  const { data: insertedRow, error: insertError } = await supabase
    .from('applied_jobs')
    .insert({
      learner_id: learnerId,
      opportunity_id: opportunityId,
      zoho_candidate_id: candidateId,
      application_status: incomingStatus || 'applied',
      ...(hasCandidateProfile ? { zoho_candidate_profile: candidateProfile } : {}),
    })
    .select('id')
    .maybeSingle();

  if (insertError) {
    // Unique index on (zoho_candidate_id, opportunity_id) - a retried
    // webhook delivery for a pair we raced on fails harmlessly here.
    if (insertError.code === '23505') {
      return refreshRecordedApplication(supabase, candidateId, opportunityId, incomingStatus, candidateProfile);
    }
    console.error('[zoho-webhook] Failed to insert applied_jobs row', insertError);
    return fail(500, 'INTERNAL_ERROR', 'Failed to record application');
  }

  return done({
    status: 'created',
    applied_job_id: insertedRow?.id,
    account_created: tempPasswordIssued,
  });
}

/** A parallel request saved this (candidate, job) pair first: bring that row up to date. */
async function refreshRecordedApplication(
  supabase: ReturnType<typeof createSupabaseAdminClient>,
  candidateId: string,
  opportunityId: string,
  incomingStatus: string | undefined,
  profile: Record<string, string>,
): Promise<RecordResult> {
  const { data: row, error } = await supabase
    .from('applied_jobs')
    .select('id')
    .eq('zoho_candidate_id', candidateId)
    .eq('opportunity_id', opportunityId)
    .maybeSingle();
  if (error) {
    console.error('[zoho-webhook] Failed to look up the already recorded application', error);
    return fail(500, 'INTERNAL_ERROR', 'Failed to check existing application');
  }
  if (!row) return done({ status: 'already_recorded' });
  if (incomingStatus || Object.keys(profile).length > 0) {
    const { error: updateError } = await supabase
      .from('applied_jobs')
      .update({
        ...(incomingStatus ? { application_status: incomingStatus } : {}),
        ...(Object.keys(profile).length > 0 ? { zoho_candidate_profile: profile } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq('id', row.id);
    if (updateError) {
      console.error('[zoho-webhook] Failed to refresh the already recorded application', updateError);
      return fail(500, 'INTERNAL_ERROR', 'Failed to update application status');
    }
  }
  return done({ status: 'already_recorded', applied_job_id: row.id });
}

function splitNameForSignup(fullName: string): { first: string; last: string } {
  const parts = fullName.trim().split(/\s+/);
  return {
    first: parts[0] || 'Candidate',
    last: parts.slice(1).join(' ') || '-',
  };
}
