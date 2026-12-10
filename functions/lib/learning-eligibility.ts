import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';

export const requirementSchema = z.object({
  levelId: z.string().uuid(), fingerprint: z.string().regex(/^[a-f0-9]{32}$/),
  capabilityName: z.string().max(300), title: z.string().max(500),
  levelNumber: z.number().int().positive(), version: z.number().int().positive(), mandatory: z.boolean(),
}).strict();
export const requirementsSchema = z.array(requirementSchema).max(20).refine(rows => new Set(rows.map(r => r.levelId)).size === rows.length, 'Duplicate learning level');
export type LearningRequirement = z.infer<typeof requirementSchema>;
const levelSchema = z.object({
  levelId: z.string().uuid(), capabilityId: z.string().uuid(), capabilityName: z.string(),
  title: z.string(), code: z.string(), levelNumber: z.number().int().positive(), version: z.number().int().positive(),
  fingerprint: z.string().regex(/^[a-f0-9]{32}$/), approved: z.boolean(),
  evidence: z.array(z.object({ submissionId: z.string().uuid(), reviewId: z.string().uuid().nullable(), reviewVersion: z.number().int().positive().nullable(), reviewedAt: z.string(),evaluationId:z.string().uuid().optional(),evaluationType:z.string().optional() })).max(500),
});
const snapshotSchema = z.object({ schemaVersion: z.literal(1), revision: z.string(),evaluationPolicy:z.enum(['human','ai']).optional(), levels: z.array(levelSchema).max(500) });
export type LearningSnapshot = z.infer<typeof snapshotSchema>;
export class LearningError extends Error {
  constructor(public code: string, message: string, public status = 503) { super(message); }
}

/** Uses the existing path-bound catalogue HMAC; never forwards a browser token. */
export async function learningServiceRequest(env:Record<string,any>,path:string,payload:unknown,timeout=15000):Promise<unknown>{
  const secret = env.LTE_INTERNAL_SECRET;
  if (typeof secret !== 'string' || secret.length < 32 || !env.LTE_APP_URL)
    throw new LearningError('LEARNING_UNAVAILABLE', 'Learning verification is not configured. Please try again later.');
  const url = new URL(path, env.LTE_APP_URL);
  if (url.protocol !== 'https:' && !['localhost','127.0.0.1','[::1]'].includes(url.hostname)) throw new LearningError('LEARNING_UNAVAILABLE', 'Learning verification is unavailable.');
  const body = JSON.stringify(payload);
  const timestamp = String(Date.now());
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`POST\n${path}\n${timestamp}\n${body}`));
  let response: Response | undefined;
  try {
    response = await fetch(url, { method: 'POST', redirect: 'manual', body, signal: AbortSignal.timeout(timeout), headers: {
      'Content-Type': 'application/json', 'x-lte-timestamp': timestamp,
      'x-lte-signature': [...new Uint8Array(signature)].map(b => b.toString(16).padStart(2,'0')).join(''),
    }});
    if (!response.ok) throw new Error('upstream');
    const raw = await response.text();
    if (raw.length > 2_000_000) throw new Error('size');
    return JSON.parse(raw);
  } catch(error) {
    console.warn('[learning] Authoritative service unavailable', {operation:path,status:response?.status,error:error instanceof Error?error.name:'UnknownError',detail:error instanceof Error?error.message.replace(/https?:\/\/\S+/g,'[service]').slice(0,180):'unavailable'});
    throw new LearningError('LEARNING_UNAVAILABLE', 'Learning evaluation is temporarily unavailable. Please retry.');
  }
}
export async function readLearningSnapshot(env: Record<string, any>, userId: string | null, levelIds: string[] | null,evaluationPolicy:'human'|'ai'='human'): Promise<LearningSnapshot> {
 try{
  const snapshot=snapshotSchema.parse(await learningServiceRequest(env,'/api/v1/internal/learning/qualifications',{userId,levelIds,evaluationPolicy}));
  if((snapshot.evaluationPolicy||'human')!==evaluationPolicy)throw new LearningError('LEARNING_UNAVAILABLE','Evaluation policy changed. Please retry.');
  return snapshot;
 }
 catch(e){if(e instanceof LearningError)throw e;throw new LearningError('LEARNING_UNAVAILABLE','Learning evidence could not be verified.');}
}

export async function refreshLearningCatalog(db: SupabaseClient, snapshot: LearningSnapshot) {
  if (!snapshot.levels.length) return;
  const { error } = await db.from('job_learning_catalog').upsert(snapshot.levels.map(l => ({
    level_id: l.levelId, capability_id: l.capabilityId, capability_name: l.capabilityName,
    title: l.title, level_number: l.levelNumber, version: l.version, fingerprint: l.fingerprint, synced_at: new Date().toISOString(),
  })), { onConflict: 'level_id' });
  if (error) throw new LearningError('LEARNING_UNAVAILABLE', 'Learning catalog could not be verified.');
}

export async function validateLearningRequirements(db: SupabaseClient, env: Record<string, any>, value: unknown): Promise<LearningRequirement[]> {
  const parsed = requirementsSchema.safeParse(value);
  if (!parsed.success) throw new LearningError('INVALID_LEARNING_REQUIREMENTS', 'Select up to 20 distinct published learning levels.', 400);
  if (!parsed.data.length) return [];
  const snapshot = await readLearningSnapshot(env, null, parsed.data.map(r => r.levelId));
  const levels = new Map(snapshot.levels.map(l => [l.levelId,l]));
  for (const requirement of parsed.data) {
    const level = levels.get(requirement.levelId);
    if (!level || level.fingerprint !== requirement.fingerprint)
      throw new LearningError('CATALOG_CHANGED', 'A selected learning level changed. Reload the learning catalog before saving.', 409);
  }
  await refreshLearningCatalog(db,snapshot);
  return parsed.data.map(r => { const l=levels.get(r.levelId)!; return { levelId:l.levelId, fingerprint:l.fingerprint,
    capabilityName:l.capabilityName, title:l.title, levelNumber:l.levelNumber, version:l.version, mandatory:r.mandatory }; });
}

export function evaluateLearning(requirements: LearningRequirement[], snapshot: LearningSnapshot, equivalents: any[] = []) {
  const levels = new Map(snapshot.levels.map(l => [l.levelId,l]));
  const criteria = requirements.map(r => {
    const l = levels.get(r.levelId);
    const equivalent = equivalents.find(e => e.level_id===r.levelId && e.fingerprint===r.fingerprint && e.status==='approved' && (e.evaluation_type!=='ai'||snapshot.evaluationPolicy==='ai'));
    const status = !l || l.fingerprint!==r.fingerprint ? 'unknown' : l.approved || equivalent ? 'eligible' : 'not_yet_eligible';
    return { ...r, status, reason: status==='unknown' ? 'CATALOG_CHANGED' : status==='eligible' ? equivalent ? equivalent.evaluation_type==='ai'?'AI_EVALUATED_EQUIVALENT':'APPROVED_EQUIVALENT' : l?.evidence.some(e=>e.evaluationType==='ai')?'AI_EVALUATED':'REVIEWER_APPROVED' : snapshot.evaluationPolicy==='ai'?'AI_EVALUATION_REQUIRED':'REVIEWER_APPROVAL_REQUIRED',
      evidence: status==='eligible' ? equivalent ? [{ equivalencyId:equivalent.id, version:equivalent.version, reviewedAt:equivalent.reviewed_at }] : l!.evidence : [],
    };
  });
  const mandatory = criteria.filter(c=>c.mandatory);
  const state = !requirements.length ? 'requirements_unspecified' : mandatory.some(c=>c.status==='not_yet_eligible') ? 'not_yet_eligible' : mandatory.some(c=>c.status==='unknown') ? 'unknown' : 'eligible';
  return { state, canApply:state==='eligible'||state==='requirements_unspecified', criteria,evaluationPolicy:snapshot.evaluationPolicy||'human', evidenceRevision:snapshot.revision, evaluatorVersion:'evaluated-learning-v2' };
}

export async function learningEvaluationPolicy(db:SupabaseClient,userId:string,learnerId:string):Promise<'human'|'ai'>{
 const {data,error}=await db.rpc('job_learning_evaluation_policy',{p_learner:learnerId,p_user:userId});
 if(error||!['human','ai'].includes(data))throw new LearningError('LEARNING_UNAVAILABLE','Your evaluation policy could not be verified.');
 return data;
}

export async function readLearningEquivalents(db:SupabaseClient,learnerId:string,policy:'human'|'ai'){
 const items:any[]=[];
 for(let offset=0;;offset+=200){
  if(offset>100000)throw new LearningError('LEARNING_UNAVAILABLE','Equivalent evidence exceeds the verification page budget.');
  const {data,error}=await db.rpc('approved_learning_equivalencies',{p_learner:learnerId,p_policy:policy,p_offset:offset});
  if(error)throw new LearningError('LEARNING_UNAVAILABLE','Equivalent evidence could not be verified.');
  items.push(...(data||[]));if((data||[]).length<200)return items;
 }
}

// TSD-learner-opportunities-lte-eligibility.yml impact_analysis (Opportunities.jsx):
// the card's primary CTA needs to know, at list/display time, whether a mandatory gap
// is actually policy-blocked — without re-running the full readiness+qualification
// evaluateEligibility() per job on every list render (that would add an LTE round trip
// per opportunity; the authoritative, correctness-critical evaluation still only ever
// runs once, at actual apply time, inside verifyLearningApplication). This cheaply
// reclassifies the existing 4-state evaluateLearning() result into the TSD's 6-state
// display vocabulary using only data already on the job row (application_policy).
// Readiness/qualification gates are intentionally not reflected here — a job
// configured with those can still show `blocked` only once the learner actually
// applies; the display-time outcome below only ever narrows an already-not_yet_eligible
// mandatory capability gap.
function deriveDisplayOutcome(state: string, policy: 'open'|'advisory'|'strict'): EligibilityOutcome {
  if (state === 'unknown') return 'temporarily_unavailable';
  if (state === 'eligible' || state === 'requirements_unspecified') return 'eligible';
  return policy === 'strict' ? 'blocked' : 'not_eligible';
}
function decorateOutcome(job: any, result: ReturnType<typeof evaluateLearning>, extras: { readiness?: { score: number | null; failed: boolean } | null } = {}) {
  const policy: 'open'|'advisory'|'strict' = job.application_policy ?? 'strict';
  let outcome = deriveDisplayOutcome(result.state, policy);
  const firstGap = result.criteria.find((c: any) => c.mandatory && c.status !== 'eligible') ?? null;

  // Readiness-only display decoration (job.min_readiness_score configured — independent of
  // any capability requirement). Readiness is one number per learner, fetched once per list
  // in learningDecisions below (never per job), so reclassifying here adds no extra LTE
  // round trips.
  let readinessGap: { current: number | null; required: number } | null = null;
  if (extras.readiness && outcome !== 'temporarily_unavailable') {
    const required = job.min_readiness_score as number;
    if (extras.readiness.failed) {
      // A failed readiness check is, per hasActiveTrack's own same-call precedent (both come
      // from the same readReadiness() exception below), overwhelmingly "no active LTE track
      // yet" - an actionable, resolvable state, not a genuine outage. Reclassify it exactly
      // like a known below-threshold score instead of hard-failing Strict into a dead-end
      // temporarily_unavailable, so the card can offer Take Assessment to Start instead of a
      // disabled button (bug: this case was previously missed when the below-threshold case
      // was fixed).
      if (outcome === 'eligible') { readinessGap = { current: null, required }; outcome = policy === 'strict' ? 'blocked' : 'not_eligible'; }
    } else if (extras.readiness.score != null && extras.readiness.score < required) {
      readinessGap = { current: extras.readiness.score, required };
      if (outcome === 'eligible') outcome = policy === 'strict' ? 'blocked' : 'not_eligible';
    }
  }

  // result.canApply comes from the old, policy-unaware evaluateLearning() (true only when
  // state==='eligible'), so under advisory/open it stayed false for any mandatory gap even
  // though those policies are meant to let the learner apply anyway (matches
  // verifyLearningApplication's own canApply for 'not_eligible'/'partially_eligible'/
  // 'pending_evaluation', TSD technical_design business_logic policy decision matrix).
  const canApply = outcome !== 'blocked' && outcome !== 'temporarily_unavailable';
  return { ...result, outcome, canApply, applicationPolicy: policy,
    firstGapRequirement: firstGap ? { levelId: firstGap.levelId, levelNumber: firstGap.levelNumber, capabilityName: firstGap.capabilityName, title: firstGap.title } : null,
    readinessGap };
}
export async function learningDecisions(db: SupabaseClient, env: Record<string, any>, userId: string, learnerId: string, jobs: any[], options: { includeGapPath?: boolean } = {}) {
  const structured = jobs.filter(j=>Array.isArray(j.learning_requirements)&&j.learning_requirements.length);
  const readinessGated = jobs.filter(j=>j.min_readiness_score != null);
  if (!structured.length && !readinessGated.length) return jobs;

  let snapshot: LearningSnapshot | null = null, equivalents: any[] = [], evalPolicy: 'human'|'ai' = 'human', capabilityFailed = false;
  // Job eligibility depends only on the learning requirements, not on the AI Job Matching add-on (RQD-259).
  // AI features keep their own add-on checks at their entry points.
  if (structured.length) {
    try {
      const ids = [...new Set<string>(structured.flatMap(j=>j.learning_requirements.map((r:LearningRequirement)=>r.levelId)))];
      if (ids.length>100) throw new LearningError('LEARNING_UNAVAILABLE','Too many levels in this request.');
      evalPolicy=await learningEvaluationPolicy(db,userId,learnerId);
      snapshot=await readLearningSnapshot(env,userId,ids,evalPolicy);
      equivalents=(await readLearningEquivalents(db,learnerId,evalPolicy))||[];
    } catch { capabilityFailed = true; }
  }

  // Role Readiness is one number per learner, not per job — fetched at most once for the
  // whole list (never per job), so adding it to display decoration does not reintroduce the
  // N-extra-LTE-calls-per-list-render cost readGapPath's own doc comment deliberately avoids.
  // Also reused, for free, to learn whether the learner has any active LTE track at all:
  // readReadiness throws precisely when there is no active learning_paths row (the
  // overwhelmingly common cause, per evaluateEligibility's own readinessUnavailable comment),
  // so a capability-gated list (structured.length, no readiness requirement at all) now also
  // triggers this same single call, to drive an honest Start-Course-vs-Take-Assessment CTA
  // without a second LTE round trip.
  let readinessScore: number | null = null, readinessFailed = false, hasActiveTrack = true;
  if (readinessGated.length || structured.length) {
    try { readinessScore = await readReadiness(env, userId, learnerId); }
    catch { readinessFailed = true; hasActiveTrack = false; }
  }

  return Promise.all(jobs.map(async j => {
    const hasCapabilityReq = Array.isArray(j.learning_requirements) && j.learning_requirements.length > 0;
    const hasReadinessReq = j.min_readiness_score != null;
    if (!hasCapabilityReq && !hasReadinessReq) return j;
    if (capabilityFailed && hasCapabilityReq)
      return { ...j, learning_eligibility: { state: 'unknown', canApply: false, criteria: [], outcome: 'temporarily_unavailable' as const } };
    const base = hasCapabilityReq && snapshot
      ? evaluateLearning(requirementsSchema.parse(j.learning_requirements), snapshot, equivalents)
      : { state: 'requirements_unspecified' as const, canApply: true, criteria: [] as any[], evaluationPolicy: evalPolicy, evidenceRevision: '', evaluatorVersion: '' };
    const decorated = { ...decorateOutcome(j, base, { readiness: hasReadinessReq ? { score: readinessScore, failed: readinessFailed } : null }), hasActiveTrack };
    // Gap-to-course path is per-job and genuinely expensive (an LTE round trip) — only ever
    // fetched for a single-opportunity detail view (options.includeGapPath), never a list
    // render, per the approved list-vs-detail split.
    if (options.includeGapPath && decorated.outcome === 'blocked' && decorated.firstGapRequirement && snapshot) {
      const level = snapshot.levels.find(l => l.levelId === decorated.firstGapRequirement!.levelId);
      const gapPath = level ? await readGapPath(env, userId, learnerId, level.capabilityId, decorated.firstGapRequirement!.levelNumber) : { hasPath: false as const, reason: 'NO_APPROVED_PATH' };
      return { ...j, learning_eligibility: { ...decorated, gapPath } };
    }
    return { ...j, learning_eligibility: decorated };
  }));
}

// TSD-learner-opportunities-lte-eligibility.yml, technical_design.api_contract — the two
// new lte internal endpoints. Both take userId as the real lookup key (lte's tables are
// keyed by user_id, not skillpassport's learner_id); learnerId travels along only for the
// caller's own correlation/logging, matching how readLearningSnapshot already calls
// /api/v1/internal/learning/qualifications today.
const readinessResponseSchema = z.object({ schemaVersion: z.literal(1), score: z.number().min(0).max(100), computedAt: z.string() }).passthrough();
const gapPathStepSchema = z.object({ levelId: z.string().uuid(), levelNumber: z.number().int().positive(), courseTitle: z.string() });
const gapPathResponseSchema = z.union([
  z.object({ hasPath: z.literal(true), path: z.array(gapPathStepSchema) }),
  z.object({ hasPath: z.literal(false), reason: z.string(), crossIndustrySuggestion: z.unknown().optional() }),
]);
export type GapPathResult = z.infer<typeof gapPathResponseSchema>;
export type EligibilityOutcome = 'eligible' | 'partially_eligible' | 'not_eligible' | 'blocked' | 'pending_evaluation' | 'temporarily_unavailable';

/** Role Readiness score (0-100). Throws LEARNING_UNAVAILABLE on any upstream failure — never a partial/warning result, per the TSD's temporarily_unavailable design. */
export async function readReadiness(env: Record<string, any>, userId: string, learnerId: string): Promise<number> {
  const parsed = readinessResponseSchema.safeParse(await learningServiceRequest(env,'/api/v1/internal/learning/readiness',{userId,learnerId}));
  if (!parsed.success) throw new LearningError('LEARNING_UNAVAILABLE','Learning evaluation is temporarily unavailable. Please retry.');
  return parsed.data.score;
}

/** Gap-to-course lookup. Purely informational display content: an upstream failure here never blocks an apply decision, it just omits the course link. */
export async function readGapPath(env: Record<string, any>, userId: string, learnerId: string, capabilityId: string, requiredLevel: number): Promise<GapPathResult> {
  try {
    const parsed = gapPathResponseSchema.safeParse(await learningServiceRequest(env,'/api/v1/internal/learning/gap-path',{userId,learnerId,capabilityId,requiredLevel}));
    if (!parsed.success) return { hasPath:false, reason:'GAP_PATH_UNAVAILABLE' };
    return parsed.data;
  } catch { return { hasPath:false, reason:'GAP_PATH_UNAVAILABLE' }; }
}

/** Fail-closed per TSD open question Q1: no data owner yet for non-learning qualifications, so every configured requirement evaluates as "missing", never silently satisfied. */
function evaluateQualifications(requirements: any[]) {
  return requirements.map(r => ({ type: r?.type ?? 'unknown', required: r?.required ?? null, learnerValue: null, status: 'missing' as const }));
}

interface EligibilityDecision {
  outcome: EligibilityOutcome; canApply: boolean; legacyMode: boolean;
  errorCode?: string; errorStatus?: number; errorMessage?: string;
  decisionInputs: Record<string, unknown>; rawDecision: ReturnType<typeof evaluateLearning> | null;
}

/**
 * TSD-learner-opportunities-lte-eligibility.yml, business_logic.execution_flow +
 * state_transitions (the outcome/policy decision matrix). Evaluates, in order: mandatory
 * capability levels (existing) -> Role Readiness threshold (new) -> qualifications (new,
 * fail-closed stub) -> one of the 6 outcomes. temporarily_unavailable is policy-independent
 * by design (mirrors the pre-existing state==='unknown' fail-closed throw).
 */
async function evaluateEligibility(db: SupabaseClient, env: Record<string, any>, userId: string, learnerId: string, job: any): Promise<EligibilityDecision> {
  const policy: 'open'|'advisory'|'strict' = job.application_policy ?? 'strict';
  const requirements = requirementsSchema.parse(job.learning_requirements ?? []);
  const qualificationRequirements: any[] = Array.isArray(job.qualification_requirements) ? job.qualification_requirements : [];
  const needsReadiness = job.min_readiness_score != null;
  const legacyMode = !needsReadiness && qualificationRequirements.length === 0;

  let readinessScore: number | null = null, readinessUnavailable = false, capabilityUnavailable = false;
  let evalPolicy: 'human'|'ai' = 'human', snapshot: LearningSnapshot | null = null, equivalents: any[] = [];
  const levelIds = requirements.map(r => r.levelId);
  try {
    evalPolicy = await learningEvaluationPolicy(db, userId, learnerId);
    const [snapshotResult, equivalentsResult, readinessResult] = await Promise.allSettled([
      levelIds.length ? readLearningSnapshot(env, userId, levelIds, evalPolicy) : Promise.resolve(null),
      readLearningEquivalents(db, learnerId, evalPolicy),
      needsReadiness ? readReadiness(env, userId, learnerId) : Promise.resolve(null),
    ]);
    snapshot = snapshotResult.status === 'fulfilled' ? snapshotResult.value : null;
    if (snapshotResult.status === 'rejected' && levelIds.length) capabilityUnavailable = true;
    equivalents = equivalentsResult.status === 'fulfilled' ? (equivalentsResult.value || []) : [];
    if (needsReadiness) {
      if (readinessResult.status === 'fulfilled') readinessScore = readinessResult.value as number;
      else readinessUnavailable = true;
    }
  } catch { capabilityUnavailable = levelIds.length > 0; }

  const decision = snapshot ? evaluateLearning(requirements, snapshot, equivalents) : { state: requirements.length ? 'unknown' : 'requirements_unspecified', canApply: true, criteria: [] as any[], evaluationPolicy: evalPolicy, evidenceRevision: '', evaluatorVersion: '' };
  const readinessRequired = job.min_readiness_score ?? null;

  // readinessUnavailable alone (capability snapshot succeeded; only the role-readiness
  // check failed, overwhelmingly because the learner has no active LTE learning path yet)
  // is never forced fail-closed, for any policy: readinessPass below already evaluates to
  // false whether the score is unavailable or just below threshold, so this falls through
  // to the normal blocked/not_eligible flow instead of a dead-end temporarily_unavailable -
  // same fix already applied to the capability-gap "Start Course" case, now extended to a
  // job with a readiness requirement and no capability requirement at all (bug: this case
  // was previously missed).
  if (capabilityUnavailable || decision.state === 'unknown') {
    return {
      outcome: 'temporarily_unavailable', canApply: false, legacyMode, rawDecision: null,
      errorCode: 'LEARNING_UNAVAILABLE', errorStatus: 503, errorMessage: 'Learning evaluation is temporarily unavailable. Please retry.',
      decisionInputs: { policy, readinessScoreAtDecision: readinessScore, readinessRequired, capabilityUnavailable, readinessUnavailable },
    };
  }

  const snapshotLevels = snapshot ? new Map(snapshot.levels.map(l => [l.levelId, l])) : new Map();
  const mandatoryCriteria = decision.criteria.filter((c: any) => c.mandatory);
  const preferredUnmet = decision.criteria.some((c: any) => !c.mandatory && c.status !== 'eligible');
  const mandatoryGaps = mandatoryCriteria.filter((c: any) => c.status !== 'eligible');
  const mandatoryPendingOnly = mandatoryGaps.length > 0 && mandatoryGaps.every((c: any) => (snapshotLevels.get(c.levelId)?.evidence.length ?? 0) > 0);

  const readinessPass = !needsReadiness || (readinessScore != null && readinessScore >= job.min_readiness_score);
  const qualifications = evaluateQualifications(qualificationRequirements);
  const qualificationsFailing = qualifications.length > 0;

  const decisionInputsBase = {
    policy, readinessScoreAtDecision: readinessScore, readinessRequired, readinessUnavailable,
    capabilities: mandatoryCriteria.map((c: any) => ({ capabilityName: c.capabilityName, requiredLevel: c.levelNumber, status: c.status })),
    qualifications,
  };

  if (mandatoryGaps.length === 0 && readinessPass && !qualificationsFailing)
    return { outcome: preferredUnmet ? 'partially_eligible' : 'eligible', canApply: true, legacyMode, rawDecision: decision, decisionInputs: decisionInputsBase };

  // Gap-to-course links for each remediable mandatory gap (PRD "gap-to-course"); best-effort, never blocks the decision itself.
  const gapPaths = await Promise.all(mandatoryGaps.map(async (c: any) => {
    const level = snapshotLevels.get(c.levelId);
    const gapPath = level ? await readGapPath(env, userId, learnerId, level.capabilityId, c.levelNumber) : { hasPath: false as const, reason: 'NO_APPROVED_PATH' };
    return { capabilityName: c.capabilityName, title: c.title, requiredLevel: c.levelNumber, ...gapPath };
  }));
  const decisionInputs = { ...decisionInputsBase, gapPaths };

  if (mandatoryPendingOnly && readinessPass && !qualificationsFailing) {
    if (policy === 'strict') return { outcome: 'blocked', canApply: false, legacyMode, rawDecision: decision, decisionInputs, errorCode: 'NOT_ELIGIBLE_BLOCKED', errorStatus: 403, errorMessage: "This role requires a readiness/capability level you haven't reached yet." };
    return { outcome: 'pending_evaluation', canApply: true, legacyMode, rawDecision: decision, decisionInputs };
  }

  if (policy !== 'strict') return { outcome: 'not_eligible', canApply: true, legacyMode, rawDecision: decision, decisionInputs };

  if (legacyMode) return { outcome: 'blocked', canApply: false, legacyMode, rawDecision: decision, decisionInputs, errorCode: 'REQUIRED_LEVEL_NOT_APPROVED', errorStatus: 403, errorMessage: evalPolicy === 'ai' ? 'Complete the required learning and pass AI evaluation, or submit equivalent evidence for AI evaluation.' : 'Complete the required levels and obtain reviewer approval, or submit equivalent evidence for review.' };
  if (qualificationsFailing) return { outcome: 'blocked', canApply: false, legacyMode, rawDecision: decision, decisionInputs, errorCode: 'QUALIFICATION_NOT_MET', errorStatus: 403, errorMessage: "This role requires a qualification you haven't confirmed yet." };
  // readinessUnavailable (no active LTE track, so there is no score to compare yet) gets its
  // own honest message instead of reusing "below threshold" - the real reason is "not yet
  // measured," not "too low".
  if (!readinessPass && readinessUnavailable) return { outcome: 'blocked', canApply: false, legacyMode, rawDecision: decision, decisionInputs, errorCode: 'READINESS_NOT_ESTABLISHED', errorStatus: 409, errorMessage: 'Complete your LTE readiness assessment before applying to this role.' };
  if (!readinessPass) return { outcome: 'blocked', canApply: false, legacyMode, rawDecision: decision, decisionInputs, errorCode: 'READINESS_BELOW_THRESHOLD', errorStatus: 409, errorMessage: "Your Role Readiness score is below this role's minimum." };
  return { outcome: 'blocked', canApply: false, legacyMode, rawDecision: decision, decisionInputs, errorCode: 'NOT_ELIGIBLE_BLOCKED', errorStatus: 403, errorMessage: "This role requires a readiness/capability level you haven't reached yet." };
}

export interface LearningApplicationVerification { learningVerificationId: string | null; eligibilityDecisionId: string | null }

export async function verifyLearningApplication(db: SupabaseClient, env: Record<string, any>, userId: string, learnerId: string, job: any): Promise<LearningApplicationVerification> {
  const hasAnyRequirement = (job.learning_requirements?.length ?? 0) > 0 || job.min_readiness_score != null || (Array.isArray(job.qualification_requirements) && job.qualification_requirements.length > 0);
  if (!hasAnyRequirement) return { learningVerificationId: null, eligibilityDecisionId: null };
  // Applying is decided by the learning requirements (+readiness+qualifications) only, not by the AI Job Matching add-on (RQD-259).
  const result = await evaluateEligibility(db, env, userId, learnerId, job);

  // Decision history is append-only and correctness-critical (FR-014/020/025): an insert
  // failure here fails the whole attempt rather than silently proceeding without a record (risk R4).
  const { data: decisionRow, error: decisionError } = await db.from('application_eligibility_decisions').insert({
    opportunity_id: job.id, learner_id: learnerId, requirements_version: job.learning_requirements_version ?? 0,
    outcome: result.outcome, decision_inputs: result.decisionInputs,
  }).select('id').single();
  if (decisionError || !decisionRow) throw new LearningError('LEARNING_UNAVAILABLE','Your eligibility decision could not be recorded. Please retry.',503);

  if (!result.canApply) throw new LearningError(result.errorCode!, result.errorMessage!, result.errorStatus!);

  // A proof-slip is only ever written when the mandatory capability levels themselves
  // actually passed — matches guard_learning_application's strict-policy branch and
  // preserves today's exact behaviour for legacy jobs with no readiness/qualification
  // configured. Under open/advisory, an unmet mandatory gap can still let the apply
  // through, but it does so via the trigger's policy-bypass branch, not a proof row.
  if ((result.outcome !== 'eligible' && result.outcome !== 'partially_eligible') || !job.learning_requirements?.length)
    return { learningVerificationId: null, eligibilityDecisionId: decisionRow.id };
  const {data,error:proofError}=await db.from('job_application_verifications').insert({learner_id:learnerId,user_id:userId,opportunity_id:job.id,requirements_version:job.learning_requirements_version,evidence:result.rawDecision}).select('id').single();
  if(proofError||!data) throw new LearningError('LEARNING_UNAVAILABLE','Application evidence could not be recorded.');
  return { learningVerificationId: data.id, eligibilityDecisionId: decisionRow.id };
}

export async function decorateLearningForActor(db: SupabaseClient, env: Record<string, any>, user: any, jobs: any[], options: { includeGapPath?: boolean } = {}) {
  const needsDecoration = (j: any) => j.learning_requirements?.length || j.min_readiness_score != null;
  if (!user.roles?.includes('learner') || !jobs.some(needsDecoration)) return jobs;
  const {data,error}=await db.from('learners').select('id').eq('user_id',user.id).maybeSingle();
  if(error||!data) return jobs.map(j=>needsDecoration(j) ? {...j,learning_eligibility:{state:'unknown',canApply:false,criteria:[],outcome:'temporarily_unavailable' as const}} : j);
  return learningDecisions(db,env,user.id,data.id,jobs,options);
}
