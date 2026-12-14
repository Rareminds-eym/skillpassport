/**
 * ZOHO-WEBHOOK-01: Zoho Recruit -> SkillPassport candidate-application webhook
 *
 * POST /api/integrations/zoho-recruit/webhook
 *
 * Receives a candidate create/edit event from a Zoho Recruit Workflow Rule
 * and either links/creates a SkillPassport account and inserts a new
 * applied_jobs row, or updates the application_status of an existing one.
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
  return STATUS_MAP[raw.trim().toLowerCase()];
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
    // TEMP DIAGNOSTIC (ZOHO-WEBHOOK-01 local testing)
    console.warn('[zoho-webhook] parseBody threw. content-type:', request.headers.get('content-type'));
    return apiError(400, 'VALIDATION_ERROR', 'Invalid request body', request);
  }
  if (!payload) {
    // TEMP DIAGNOSTIC (ZOHO-WEBHOOK-01 local testing)
    console.warn('[zoho-webhook] parseBody returned null. content-type:', request.headers.get('content-type'));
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

  const candidateId = payload.candidate_id?.trim();
  const email = payload.email?.trim().toLowerCase();
  const name = payload.name?.trim();
  const jobId = payload.job_id?.trim();

  // Candidate-profile fields are optional and purely additive - Zoho may
  // omit any of them (e.g. for a bare status-change event), so each is only
  // included in the stored snapshot when present.
  const candidateProfile: Record<string, string> = {};
  if (payload.expected_salary?.trim()) candidateProfile.expected_salary = payload.expected_salary.trim();
  if (payload.experience_years?.trim()) candidateProfile.experience_years = payload.experience_years.trim();
  if (payload.current_job_title?.trim()) candidateProfile.current_job_title = payload.current_job_title.trim();
  const hasCandidateProfile = Object.keys(candidateProfile).length > 0;

  if (!candidateId || !email || !jobId) {
    // TEMP DIAGNOSTIC (ZOHO-WEBHOOK-01 local testing) - logs which keys Zoho
    // actually sent, and their names only, never the secret or values. Remove
    // once a real Zoho payload has been confirmed to pass this check.
    console.warn(
      '[zoho-webhook] Missing required field(s). Keys received:',
      Object.keys(payload),
      '| candidate_id present:', !!candidateId,
      '| email present:', !!email,
      '| job_id present:', !!jobId,
    );
    return apiError(400, 'VALIDATION_ERROR', 'Missing candidate_id, email, or job_id', request);
  }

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
    return apiError(500, 'INTERNAL_ERROR', 'Failed to resolve job_id', request);
  }
  if (!stagedJob) {
    console.warn(`[zoho-webhook] job_id ${jobId} has no matching zoho_staged_records row`);
    return apiError(422, 'JOB_NOT_FOUND', 'job_id does not resolve to a known opportunity', request);
  }

  const { data: jobLink, error: jobLinkError } = await supabase
    .from('zoho_job_links')
    .select('target_id')
    .eq('record_id', stagedJob.id)
    .maybeSingle();
  if (jobLinkError) {
    console.error('[zoho-webhook] Failed to look up zoho_job_links', jobLinkError);
    return apiError(500, 'INTERNAL_ERROR', 'Failed to resolve job_id', request);
  }
  if (!jobLink) {
    console.warn(`[zoho-webhook] job_id ${jobId} not yet approved/published into opportunities`);
    return apiError(422, 'JOB_NOT_FOUND', 'job_id does not resolve to a known opportunity', request);
  }
  const opportunityId = jobLink.target_id as string;

  const incomingStatus = mapZohoStatus(payload.status);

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
    return apiError(500, 'INTERNAL_ERROR', 'Failed to check existing application', request);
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
        return apiError(500, 'INTERNAL_ERROR', 'Failed to update application status', request);
      }
    }
    return apiSuccess({ status: 'status_updated', applied_job_id: existingZohoRow.id }, request);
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
    return apiError(500, 'INTERNAL_ERROR', 'Failed to look up account', request);
  }

  let tempPasswordIssued = false;
  if (!ssoUser) {
    const created = await ssoCreateCandidateUser(env as any, { email, name: name || email });
    if (!created.success || !created.user_id) {
      console.error('[zoho-webhook] ssoCreateCandidateUser failed', created.error);
      return apiError(500, 'INTERNAL_ERROR', created.error || 'Failed to create candidate account', request);
    }
    ssoUser = { id: created.user_id, email, is_email_verified: true };
    tempPasswordIssued = true;
  }

  const { first, last } = splitNameForSignup(name || email);
  // handleUnifiedSignup() derives the login link in its own welcome email
  // from this request's origin (new URL(request.url).origin) - so this must
  // be the real public app URL, not a placeholder, or that email's login
  // link breaks (e.g. "https://internal/login").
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
  const signupResponse = await handleUnifiedSignup(unifiedSignupRequest, env, ssoUser.id);
  if (!signupResponse.ok) {
    const signupBody = await signupResponse.json().catch(() => null);
    console.error('[zoho-webhook] handleUnifiedSignup failed', signupBody);
    return apiError(500, 'INTERNAL_ERROR', 'Failed to create application profile', request);
  }

  const { data: learnerRow, error: learnerError } = await supabase
    .from('learners')
    .select('id')
    .eq('user_id', ssoUser.id)
    .maybeSingle();
  if (learnerError || !learnerRow) {
    console.error('[zoho-webhook] Failed to resolve learners row after signup', learnerError);
    return apiError(500, 'INTERNAL_ERROR', 'Failed to resolve learner profile', request);
  }
  const learnerId = learnerRow.id as string;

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
    return apiError(500, 'INTERNAL_ERROR', 'Failed to check existing application', request);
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
      console.error('[zoho-webhook] Failed to reconcile native applied_jobs row', reconcileError);
      return apiError(500, 'INTERNAL_ERROR', 'Failed to reconcile existing application', request);
    }
    return apiSuccess({ status: 'reconciled', applied_job_id: nativeRow.id }, request);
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
      return apiSuccess({ status: 'already_recorded' }, request);
    }
    console.error('[zoho-webhook] Failed to insert applied_jobs row', insertError);
    return apiError(500, 'INTERNAL_ERROR', 'Failed to record application', request);
  }

  return apiSuccess(
    {
      status: 'created',
      applied_job_id: insertedRow?.id,
      account_created: tempPasswordIssued,
    },
    request,
  );
};

function splitNameForSignup(fullName: string): { first: string; last: string } {
  const parts = fullName.trim().split(/\s+/);
  return {
    first: parts[0] || 'Candidate',
    last: parts.slice(1).join(' ') || '-',
  };
}
