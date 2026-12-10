import {webcrypto} from 'node:crypto';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
vi.mock('../../lib/entitlements',()=>({hasFeatureEntitlement:vi.fn()}));
import {hasFeatureEntitlement} from '../../lib/entitlements';
import {evaluateLearning,learningDecisions,readLearningSnapshot,validateLearningRequirements,verifyLearningApplication,type LearningRequirement,type LearningSnapshot} from '../../lib/learning-eligibility';
const levelId='10000000-0000-4000-8000-000000000001';
const req:LearningRequirement={levelId,fingerprint:'a'.repeat(32),capabilityName:'Frontend',title:'React fundamentals',levelNumber:2,version:1,mandatory:true};
const level={...req,capabilityId:'10000000-0000-4000-8000-000000000002',code:'FE-L2',approved:false,evidence:[]};
const snapshot:LearningSnapshot={schemaVersion:1,revision:'current',levels:[level]};
const env={LTE_APP_URL:'http://127.0.0.1:8789',LTE_INTERNAL_SECRET:'x'.repeat(32)};
function db(){const insert=vi.fn();const q:any={select:()=>q,eq:()=>q,in:()=>q,order:()=>q,range:()=>q,upsert:()=>Promise.resolve({error:null}),insert:(data:any)=>{insert(data);return q;},single:async()=>({data:{id:'private-proof'},error:null}),then:(r:any)=>Promise.resolve({data:[],error:null}).then(r)};return{from:()=>q,insert,rpc:async(name:string)=>({data:name==='job_learning_evaluation_policy'?'human':[],error:null})};}
beforeEach(()=>{vi.stubGlobal('crypto',webcrypto);vi.mocked(hasFeatureEntitlement).mockResolvedValue(true);vi.stubGlobal('fetch',vi.fn().mockImplementation(async()=>Response.json(snapshot)));});
afterEach(()=>{vi.unstubAllGlobals();vi.clearAllMocks();});
describe('deterministic reviewer-approved learning',()=>{
 it('does not count content progress as reviewer approval',()=>{expect(evaluateLearning([req],snapshot)).toMatchObject({state:'not_yet_eligible',canApply:false});});
 it('accepts authoritative human-approved exact levels',()=>{expect(evaluateLearning([req],{...snapshot,levels:[{...level,approved:true}]})).toMatchObject({state:'eligible',canApply:true});});
 it('does not conflate current level, seniority, or another capability with earned evidence',()=>{expect(evaluateLearning([req],{...snapshot,levels:[{...level,levelId:'10000000-0000-4000-8000-000000000003',approved:true}]})).toMatchObject({state:'unknown',canApply:false});});
 it('accepts reviewed equivalent work/certification/course evidence only for the pinned level',()=>{expect(evaluateLearning([req],snapshot,[{id:'eq',level_id:levelId,fingerprint:req.fingerprint,status:'approved',version:2}])).toMatchObject({state:'eligible',criteria:[{reason:'APPROVED_EQUIVALENT'}]});});
 it.each(['pending','rejected','revoked'])('does not accept %s equivalencies',status=>{expect(evaluateLearning([req],snapshot,[{level_id:levelId,fingerprint:req.fingerprint,status}]).canApply).toBe(false);});
 it('does not use an old approval after catalog content changes',()=>{expect(evaluateLearning([req],{...snapshot,levels:[{...level,fingerprint:'b'.repeat(32),approved:true}]})).toMatchObject({state:'unknown',canApply:false});});
 it('preferred gaps do not block applications',()=>{expect(evaluateLearning([{...req,mandatory:false}],snapshot)).toMatchObject({state:'eligible',canApply:true});});
 it('legacy jobs remain explicitly unspecified',()=>{expect(evaluateLearning([],snapshot).state).toBe('requirements_unspecified');});
 it('accepts AI-approved equivalent evidence only for independently resolved AI policy',()=>{const evidence=[{id:'ai',level_id:levelId,fingerprint:req.fingerprint,status:'approved',evaluation_type:'ai',version:2}];expect(evaluateLearning([req],snapshot,evidence).canApply).toBe(false);expect(evaluateLearning([req],{...snapshot,evaluationPolicy:'ai'},evidence)).toMatchObject({state:'eligible',criteria:[{reason:'AI_EVALUATED_EQUIVALENT'}]});});
});
describe('service boundary and application proof',()=>{
 it('authenticates learning requests with the shared internal gateway key',async()=>{
  await readLearningSnapshot(env,'verified-user',[levelId]);
  const [url,init]=vi.mocked(fetch).mock.calls[0];
  const headers=new Headers(init?.headers);
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(env.LTE_INTERNAL_SECRET),{name:'HMAC',hash:'SHA-256'},false,['verify']);
  const signature=Uint8Array.from(headers.get('x-lte-signature')!.match(/../g)!,value=>parseInt(value,16));
  expect(await crypto.subtle.verify('HMAC',key,signature,new TextEncoder().encode(`POST\n${new URL(String(url)).pathname}\n${headers.get('x-lte-timestamp')}\n${init?.body}`))).toBe(true);
 });
 it('fails closed before calling LTE when the shared internal secret is missing',async()=>{
  await expect(readLearningSnapshot({LTE_APP_URL:env.LTE_APP_URL},null,null)).rejects.toMatchObject({code:'LEARNING_UNAVAILABLE'});
  expect(fetch).not.toHaveBeenCalled();
 });
 it('signs the exact server-generated path, actor and evaluation policy',async()=>{await readLearningSnapshot(env,'verified-user',[levelId]);const [url,init]=vi.mocked(fetch).mock.calls[0];expect(String(url)).toContain('/api/v1/internal/learning/qualifications');expect(JSON.parse(String(init?.body))).toEqual({userId:'verified-user',levelIds:[levelId],evaluationPolicy:'human'});expect((init?.headers as any)['x-lte-signature']).toMatch(/^[a-f0-9]{64}$/);});
 it('rejects upstream evidence evaluated under a different policy',async()=>{vi.mocked(fetch).mockResolvedValue(Response.json({...snapshot,evaluationPolicy:'ai'}));await expect(readLearningSnapshot(env,'verified-user',[levelId],'human')).rejects.toMatchObject({code:'LEARNING_UNAVAILABLE'});});
 it('rejects redirects without forwarding the signed request',async()=>{vi.mocked(fetch).mockResolvedValue(new Response(null,{status:302,headers:{Location:'https://other.invalid'}}));await expect(readLearningSnapshot(env,null,null)).rejects.toMatchObject({code:'LEARNING_UNAVAILABLE'});expect(vi.mocked(fetch).mock.calls[0][1]?.redirect).toBe('manual');});
 it('fails closed on malformed or unavailable authoritative evidence',async()=>{vi.mocked(fetch).mockResolvedValue(Response.json({levels:[]}));await expect(readLearningSnapshot(env,null,[levelId])).rejects.toMatchObject({code:'LEARNING_UNAVAILABLE'});});
 it('does not contact an insecure remote endpoint',async()=>{await expect(readLearningSnapshot({...env,LTE_APP_URL:'http://remote.invalid'},null,null)).rejects.toMatchObject({code:'LEARNING_UNAVAILABLE'});expect(fetch).not.toHaveBeenCalled();});
 it('canonicalizes recruiter labels from the signed catalog',async()=>{const database=db();const result=await validateLearningRequirements(database as any,env,[{...req,title:'Forged label'}]);expect(result[0].title).toBe(level.title);});
 it('rejects stale catalog selections before any job write',async()=>{await expect(validateLearningRequirements(db() as any,env,[{...req,fingerprint:'b'.repeat(32)}])).rejects.toMatchObject({status:409});});
 it('lets an approved learner apply without the AI Job Matching add-on (RQD-259)',async()=>{vi.mocked(hasFeatureEntitlement).mockResolvedValue(false);vi.mocked(fetch).mockResolvedValue(Response.json({...snapshot,levels:[{...level,approved:true}]}));const database=db();expect(await verifyLearningApplication(database as any,env,'user','learner',{id:'job',learning_requirements:[req],learning_requirements_version:1})).toMatchObject({learningVerificationId:'private-proof'});expect(fetch).toHaveBeenCalled();});
 it('evaluates job eligibility without the AI Job Matching add-on (RQD-259)',async()=>{vi.mocked(hasFeatureEntitlement).mockResolvedValue(false);const job={id:'job',learning_requirements:[req]};
  expect((await learningDecisions(db() as any,env,'user','learner',[job]))[0].learning_eligibility).toMatchObject({state:'not_yet_eligible',canApply:false});
  vi.mocked(fetch).mockResolvedValue(Response.json({...snapshot,levels:[{...level,approved:true}]}));
  expect((await learningDecisions(db() as any,env,'user','learner',[job]))[0].learning_eligibility).toMatchObject({state:'eligible',canApply:true});});
 it('does not issue application proof for an unapproved level',async()=>{const database=db();await expect(verifyLearningApplication(database as any,env,'user','learner',{id:'job',learning_requirements:[req]})).rejects.toMatchObject({code:'REQUIRED_LEVEL_NOT_APPROVED'});expect(database.insert).toHaveBeenCalledTimes(1);expect(database.insert).toHaveBeenCalledWith(expect.objectContaining({outcome:'blocked'}));});
 it('issues private version-bound proof only after authoritative approval',async()=>{vi.mocked(fetch).mockResolvedValue(Response.json({...snapshot,levels:[{...level,approved:true}]}));const database=db();expect(await verifyLearningApplication(database as any,env,'user','learner',{id:'job',learning_requirements:[req],learning_requirements_version:3})).toMatchObject({learningVerificationId:'private-proof'});expect(database.insert).toHaveBeenCalledWith(expect.objectContaining({user_id:'user',learner_id:'learner',requirements_version:3,evidence:expect.objectContaining({state:'eligible'})}));});
});
describe('full outcome matrix — readiness + qualifications + policy (TSD business_logic.execution_flow)',()=>{
 const preferredLevelId='10000000-0000-4000-8000-000000000004';
 const preferredReq:LearningRequirement={...req,levelId:preferredLevelId,mandatory:false};
 const pendingEvidence=[{submissionId:'20000000-0000-4000-8000-000000000001',reviewId:null,reviewVersion:null,reviewedAt:'2024-01-01T00:00:00.000Z'}];
 function routedFetch(responses:{qualifications?:unknown;readiness?:unknown;['gap-path']?:unknown;qualificationsError?:boolean;readinessError?:boolean}){
  return vi.fn(async(url:any)=>{
   const pathname=new URL(String(url)).pathname;
   if(pathname.endsWith('/qualifications')){if(responses.qualificationsError)throw new Error('upstream down');return Response.json(responses.qualifications);}
   if(pathname.endsWith('/readiness')){if(responses.readinessError)throw new Error('upstream down');return Response.json(responses.readiness);}
   if(pathname.endsWith('/gap-path'))return Response.json(responses['gap-path']??{hasPath:false,reason:'NO_APPROVED_PATH'});
   throw new Error('unmocked path: '+pathname);
  });
 }
 function decisionOutcome(database:ReturnType<typeof db>){return database.insert.mock.calls[0][0].outcome;}
 it('eligible — mandatory level approved, no readiness/qualification gate configured',async()=>{
  vi.stubGlobal('fetch',routedFetch({qualifications:{...snapshot,levels:[{...level,approved:true}]}}));
  const database=db();
  await expect(verifyLearningApplication(database as any,env,'user','learner',{id:'job',learning_requirements:[req],learning_requirements_version:1,application_policy:'strict'})).resolves.toMatchObject({learningVerificationId:'private-proof'});
  expect(decisionOutcome(database)).toBe('eligible');
 });
 it('partially_eligible — mandatory level approved, a preferred (non-mandatory) level unmet',async()=>{
  vi.stubGlobal('fetch',routedFetch({qualifications:{...snapshot,levels:[{...level,approved:true},{...level,levelId:preferredLevelId,approved:false,evidence:[]}]}}));
  const database=db();
  await expect(verifyLearningApplication(database as any,env,'user','learner',{id:'job',learning_requirements:[req,preferredReq],learning_requirements_version:1,application_policy:'strict'})).resolves.toMatchObject({learningVerificationId:'private-proof'});
  expect(decisionOutcome(database)).toBe('partially_eligible');
 });
 it('not_eligible — open policy, mandatory gap with zero evidence lets the learner through without a proof slip',async()=>{
  vi.stubGlobal('fetch',routedFetch({qualifications:{...snapshot,levels:[{...level,approved:false,evidence:[]}]}}));
  const database=db();
  await expect(verifyLearningApplication(database as any,env,'user','learner',{id:'job',learning_requirements:[req],learning_requirements_version:1,application_policy:'open'})).resolves.toMatchObject({learningVerificationId:null});
  expect(decisionOutcome(database)).toBe('not_eligible');
 });
 it('pending_evaluation — advisory policy, mandatory gap with reviewer evidence already submitted',async()=>{
  vi.stubGlobal('fetch',routedFetch({qualifications:{...snapshot,levels:[{...level,approved:false,evidence:pendingEvidence}]}}));
  const database=db();
  await expect(verifyLearningApplication(database as any,env,'user','learner',{id:'job',learning_requirements:[req],learning_requirements_version:1,application_policy:'advisory'})).resolves.toMatchObject({learningVerificationId:null});
  expect(decisionOutcome(database)).toBe('pending_evaluation');
 });
 it('blocked — strict policy, the same pending-evidence mandatory gap now blocks instead of passing through',async()=>{
  vi.stubGlobal('fetch',routedFetch({qualifications:{...snapshot,levels:[{...level,approved:false,evidence:pendingEvidence}]}}));
  const database=db();
  await expect(verifyLearningApplication(database as any,env,'user','learner',{id:'job',learning_requirements:[req],learning_requirements_version:1,application_policy:'strict'})).rejects.toMatchObject({code:'NOT_ELIGIBLE_BLOCKED',status:403});
  expect(decisionOutcome(database)).toBe('blocked');
 });
 it('blocked — strict policy, mandatory level approved but a configured qualification is unmet (fail-closed stub, Q1)',async()=>{
  vi.stubGlobal('fetch',routedFetch({qualifications:{...snapshot,levels:[{...level,approved:true}]}}));
  const database=db();
  const job={id:'job',learning_requirements:[req],learning_requirements_version:1,application_policy:'strict',qualification_requirements:[{type:'work_authorization',required:'authorized_to_work_in_india'}]};
  await expect(verifyLearningApplication(database as any,env,'user','learner',job)).rejects.toMatchObject({code:'QUALIFICATION_NOT_MET',status:403});
  expect(decisionOutcome(database)).toBe('blocked');
 });
 it('blocked — strict policy, mandatory level approved but Role Readiness is below the configured threshold',async()=>{
  vi.stubGlobal('fetch',routedFetch({qualifications:{...snapshot,levels:[{...level,approved:true}]},readiness:{schemaVersion:1,score:50,computedAt:'2024-01-01T00:00:00.000Z'}}));
  const database=db();
  const job={id:'job',learning_requirements:[req],learning_requirements_version:1,application_policy:'strict',min_readiness_score:70};
  await expect(verifyLearningApplication(database as any,env,'user','learner',job)).rejects.toMatchObject({code:'READINESS_BELOW_THRESHOLD',status:409});
  expect(decisionOutcome(database)).toBe('blocked');
 });
 it.each(['strict','open','advisory'] as const)('temporarily_unavailable overrides policy (%s) — an upstream capability-snapshot failure always fails closed, never policy-bypassed',async policy=>{
  vi.stubGlobal('fetch',routedFetch({qualificationsError:true}));
  const database=db();
  const job={id:'job',learning_requirements:[req],learning_requirements_version:1,application_policy:policy};
  await expect(verifyLearningApplication(database as any,env,'user','learner',job)).rejects.toMatchObject({code:'LEARNING_UNAVAILABLE',status:503});
  expect(decisionOutcome(database)).toBe('temporarily_unavailable');
 });
 it('blocked, not temporarily_unavailable — strict policy, mandatory level approved, only the Role Readiness check is unavailable (e.g. no active LTE learning path yet): an honest, actionable message instead of a dead-end "retry"',async()=>{
  vi.stubGlobal('fetch',routedFetch({qualifications:{...snapshot,levels:[{...level,approved:true}]},readinessError:true}));
  const database=db();
  const job={id:'job',learning_requirements:[req],learning_requirements_version:1,application_policy:'strict',min_readiness_score:70};
  await expect(verifyLearningApplication(database as any,env,'user','learner',job)).rejects.toMatchObject({code:'READINESS_NOT_ESTABLISHED',status:409});
  expect(decisionOutcome(database)).toBe('blocked');
 });
 it('blocked, not temporarily_unavailable — strict policy, a readiness-only job (no capability requirements at all) with Role Readiness unavailable: bug fix, this previously dead-ended as "Learning evaluation is temporarily unavailable"',async()=>{
  vi.stubGlobal('fetch',routedFetch({readinessError:true}));
  const database=db();
  const job={id:'job',learning_requirements:[],learning_requirements_version:1,application_policy:'strict',min_readiness_score:70};
  await expect(verifyLearningApplication(database as any,env,'user','learner',job)).rejects.toMatchObject({code:'READINESS_NOT_ESTABLISHED',status:409});
  expect(decisionOutcome(database)).toBe('blocked');
 });
 it.each(['open','advisory'] as const)('not blocked — %s policy lets the learner continue applying when only Role Readiness is unavailable, instead of a hard fail-closed block',async policy=>{
  vi.stubGlobal('fetch',routedFetch({qualifications:{...snapshot,levels:[{...level,approved:true}]},readinessError:true}));
  const database=db();
  const job={id:'job',learning_requirements:[req],learning_requirements_version:1,application_policy:policy,min_readiness_score:70};
  await verifyLearningApplication(database as any,env,'user','learner',job);
  expect(decisionOutcome(database)).toBe('not_eligible');
 });
});
describe('display-time outcome decoration (learningDecisions -> deriveDisplayOutcome/decorateOutcome)',()=>{
 it('eligible mandatory level decorates as outcome "eligible" with no gap requirement',async()=>{
  vi.mocked(fetch).mockResolvedValue(Response.json({...snapshot,levels:[{...level,approved:true}]}));
  const job={id:'job',learning_requirements:[req],application_policy:'strict'};
  const [decorated]=await learningDecisions(db() as any,env,'user','learner',[job]);
  expect(decorated.learning_eligibility).toMatchObject({outcome:'eligible',applicationPolicy:'strict',firstGapRequirement:null});
 });
 it('a mandatory gap under a strict job decorates as outcome "blocked" and names the gap',async()=>{
  const job={id:'job',learning_requirements:[req],application_policy:'strict'};
  const [decorated]=await learningDecisions(db() as any,env,'user','learner',[job]);
  expect(decorated.learning_eligibility).toMatchObject({outcome:'blocked',applicationPolicy:'strict',firstGapRequirement:{levelId,levelNumber:req.levelNumber,capabilityName:req.capabilityName,title:req.title}});
 });
 it('the exact same mandatory gap under an open/advisory job decorates as outcome "not_eligible" instead of "blocked"',async()=>{
  const openJob={id:'job',learning_requirements:[req],application_policy:'open'};
  const [decorated]=await learningDecisions(db() as any,env,'user','learner',[openJob]);
  expect(decorated.learning_eligibility.outcome).toBe('not_eligible');
 });
 it('missing application_policy on the job row defaults the display decoration to strict',async()=>{
  const job={id:'job',learning_requirements:[req]};
  const [decorated]=await learningDecisions(db() as any,env,'user','learner',[job]);
  expect(decorated.learning_eligibility).toMatchObject({outcome:'blocked',applicationPolicy:'strict'});
 });
 it('an upstream failure decorates as outcome "temporarily_unavailable" regardless of policy',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockRejectedValue(new Error('upstream down')));
  const job={id:'job',learning_requirements:[req],application_policy:'open'};
  const [decorated]=await learningDecisions(db() as any,env,'user','learner',[job]);
  expect(decorated.learning_eligibility).toMatchObject({state:'unknown',canApply:false,outcome:'temporarily_unavailable'});
 });
 it('bug fix: a readiness-only job (no capability requirements) with Role Readiness unavailable decorates as outcome "blocked" with a readiness gap and hasActiveTrack:false, not a dead-end "temporarily_unavailable"',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockRejectedValue(new Error('upstream down')));
  const job={id:'job',learning_requirements:[],min_readiness_score:70,application_policy:'strict'};
  const [decorated]=await learningDecisions(db() as any,env,'user','learner',[job]);
  expect(decorated.learning_eligibility).toMatchObject({outcome:'blocked',canApply:false,hasActiveTrack:false,readinessGap:{current:null,required:70}});
 });
 it('the same readiness-unavailable case under open/advisory decorates as "not_eligible" (still applyable), matching the capability-gap case',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockRejectedValue(new Error('upstream down')));
  const job={id:'job',learning_requirements:[],min_readiness_score:70,application_policy:'advisory'};
  const [decorated]=await learningDecisions(db() as any,env,'user','learner',[job]);
  expect(decorated.learning_eligibility).toMatchObject({outcome:'not_eligible',canApply:true,hasActiveTrack:false});
 });
});
