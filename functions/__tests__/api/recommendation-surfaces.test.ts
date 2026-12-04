import { beforeEach, expect, it, vi } from 'vitest';
import { SKILLPASSPORT_PRODUCT_ID } from '../../lib/subscription-config';
const f=vi.hoisted(()=>({user:{id:'11111111-1111-4111-8111-111111111111',roles:['learner']},tables:{} as Record<string,any[]>,writes:[] as any[],skillError:false,entitled:true}));
vi.mock('../../lib/entitlements',()=>({hasFeatureEntitlement:async()=>f.entitled}));
vi.mock('../../lib/subscriptions/publication',()=>({readApplicationPlanProjection:async()=>({projection:{bundle:{draft:{purchaseMode:'paid',audiences:['learner','recruiter'],features:[{key:'opportunity_access',type:'enum',enabled:f.entitled,value:'matched_opportunities'}]}}}})}));
vi.mock('../../lib/subscriptions/catalog-inventory',()=>({catalogInventoryDatabase:()=>({})}));
vi.mock('../../lib/auth',()=>({withAuth:(handler:any)=>handler,getContextUser:()=>f.user}));
vi.mock('../../lib/supabase',()=>({getAuthToken:(request:Request)=>request.headers.get('Authorization')?.replace('Bearer ', '') ?? null,getServiceClient:()=>({from:query,rpc:async(name:string)=>{if(name==='get_recommendation_freshness_v1')return {data:{inputRevision:'1',catalogRevision:'1'},error:null};if(name==='get_recommendation_candidates_v1')return {data:(f.tables.opportunities||[]).filter(r=>r.status==='open'&&r.is_active&&r.employment_type!=='factory_visit'&&(!r.deadline||Date.parse(r.deadline)>Date.now())),error:null};if(name!=='get_recommendation_context_revision_v1')throw new Error(name);return {data:'1',error:null};}})}));
vi.mock('../../lib/logger',()=>({createLogger:()=>({info:vi.fn(),warn:vi.fn(),error:vi.fn()})}));
vi.mock('../../shared/lib/entitlement-service',()=>({getNumericLimit:async()=>({enabled:true,limit:null})}));
vi.mock('../../lib/heal-user',()=>({}));
vi.mock('../../lib/newOpportunityNotifications',()=>({notifyLearnersOfNewOpportunity:vi.fn()}));
vi.mock('../../lib/permissions',()=>({verifyOrgAccess:async()=>({allowed:true})}));
import { onRequestGet as dashboard } from '../../api/learners/ai-recommendations';
import { onRequest as opportunities } from '../../api/opportunities/index';
import { onRequestPost as legacy } from '../../api/ai-tutor/handlers/actions';
const learner='33333333-3333-4333-8333-333333333333';
const job='99999999-9999-4999-8999-999999999999';
function query(table:string){
  let rows=f.tables[table]||[];let write:any;
  const result=()=>{
    if(write){f.writes.push({table,value:write});return {data:[{id:'fixture',...write}],error:null};}
    if(table==='skills'&&f.skillError)return {data:null,error:{code:'outage'}};
    return {data:rows,error:null,count:rows.length};
  };
  const q:any={select:()=>q,eq:(k:string,v:any)=>{rows=rows.filter(r=>r[k]===v);return q;},is:(k:string,v:any)=>{rows=rows.filter(r=>r[k]===v);return q;},
    neq:(k:string,v:any)=>{rows=rows.filter(r=>r[k]!==v);return q;},
    or:(filter:string)=>{if(filter.startsWith('deadline.'))rows=rows.filter(r=>r.deadline==null||Date.parse(r.deadline)>Date.now());else if(filter==='enabled.is.null,enabled.eq.true')rows=rows.filter(r=>r.enabled==null||r.enabled===true);return q;},
    order:()=>q,limit:(n:number)=>{rows=rows.slice(0,n);return q;},range:(a:number,b:number)=>{rows=rows.slice(a,b+1);return q;},
    upsert:(v:any)=>{write=v;return q;},insert:(v:any)=>{write=Array.isArray(v)?v[0]:v;return q;},
    maybeSingle:async()=>{const r=result();return {...r,data:r.data?.[0]||null};},single:async()=>{const r=result();return {...r,data:r.data?.[0]||null};},
    then:(resolve:any,reject:any)=>Promise.resolve(result()).then(resolve,reject)};return q;
}
function context(path:string,body?:any){
  const subscription='44444444-4444-4444-8444-444444444444';
  const subject=f.user.roles.includes('learner')?{kind:'user',id:f.user.id}:{kind:'organization',id:'88888888-8888-4888-8888-888888888888'};
  const productId=SKILLPASSPORT_PRODUCT_ID;
  return {request:new Request('https://fixture.invalid'+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer synthetic-token'},...(body?{body:JSON.stringify(body)}:{})}),env:{R2_BUCKET:{head:async(key:string)=>key===`uploads/${f.user.id}/resume.pdf`?{size:1024,httpMetadata:{contentType:'application/pdf'}}:null},SSO_SERVICE:{
    listSubscriptionExecutions:async(_token:string,_product:string,cursor:string|null)=>({schemaVersion:1,actorId:f.user.id,productId,items:cursor===null?[{id:subscription,subject,productId,kind:'initialized'}]:[],nextCursor:cursor===null?subscription:null}),
    getCurrentSubscriptionExecution:async()=>({schemaVersion:1,actorId:f.user.id,state:{id:subscription,planId:'55555555-5555-4555-8555-555555555555',revisionId:'66666666-6666-4666-8666-666666666666',productId,subject,version:1,status:'active',periodStartsAt:1,periodEndsAt:1000,trialEndsAt:null,renewalEnabled:true,cancelledAt:null,paymentFailedAt:null,scheduledChange:null},access:'full',audience:f.user.roles.includes('learner')?'learner':'recruiter',activatedAt:1,subscriptionEndsAt:1000,pools:[]}),
  }},data:{},waitUntil:vi.fn()} as any;
}
beforeEach(()=>{f.entitled=true;f.user.roles=['learner'];f.writes=[];f.skillError=false;f.tables={learners:[{id:learner,user_id:f.user.id,name:'Own fixture'}],skills:[{learner_id:learner,name:'Python',type:'technical',training_id:null,enabled:true,approval_status:'approved'}],opportunities:[{id:job,title:'Open job',company_name:'Fixture',status:'open',is_active:true,deadline:null,skills_required:['Python']}],applied_jobs:[],pipeline_candidates:[],learner_career_preferences:[{learner_id:learner,preferences:{useAssessmentRecommendations:false,useVerifiedLearning:false}}]};});
beforeEach(()=>{
  f.tables.organization_members=[{user_id:f.user.id,organization_id:'88888888-8888-4888-8888-888888888888',status:'active'}];
  f.tables.learners[0].resumeUrl=`uploads/${f.user.id}/resume.pdf`;
});
it('requires an owned resume before submitting an application',async()=>{
  delete f.tables.learners[0].resumeUrl;
  const response=await opportunities(context('/api/opportunities',{action:'apply-to-job',learner_id:learner,opportunity_id:job}));
  expect(response.status).toBe(400);expect((await response.json()).error.code).toBe('RESUME_REQUIRED');expect(f.writes).toEqual([]);
});
it('retains subscription failure when the request has no authentication token',async()=>{
  const ctx=context('/api/opportunities?id='+job);ctx.request.headers.delete('Authorization');
  expect((await opportunities(ctx)).status).toBe(503);expect(f.writes).toEqual([]);
});
it('retains subscription failure when the SSO binding is unavailable',async()=>{
  const ctx=context('/api/opportunities?id='+job);ctx.env={};
  expect((await opportunities(ctx)).status).toBe(503);expect(f.writes).toEqual([]);
});
it('dashboard includes open jobs and excludes expired/inactive jobs',async()=>{
  f.tables.opportunities.push({...f.tables.opportunities[0],id:'closed',status:'closed'},{...f.tables.opportunities[0],id:'expired',deadline:'2000-01-01'},{...f.tables.opportunities[0],id:'inactive',is_active:false});
  const response=await dashboard(context('/api/learners/ai-recommendations'));
  expect(response.status).toBe(200);expect((await response.json() as any).data.recommendations.map((r:any)=>r.id)).toEqual([job]);expect(response.headers.get('Cache-Control')).toContain('no-store');
});
it('dashboard excludes industrial visits even when their skills match',async()=>{
  f.tables.opportunities.push({...f.tables.opportunities[0],id:'visit',employment_type:'factory_visit'});
  const response=await dashboard(context('/api/learners/ai-recommendations'));
  expect(response.status).toBe(200);
  expect((await response.json() as any).data.recommendations.map((r:any)=>r.id)).toEqual([job]);
});
it('dashboard survives null/non-string required-skill entries',async()=>{
  f.tables.opportunities[0].skills_required=[null,{},'Python'];expect((await dashboard(context('/api/learners/ai-recommendations'))).status).toBe(200);
});
it('G09: JavaScript does not support a Java skill-match explanation', async () => {
  f.tables.skills[0].name = 'JavaScript';
  f.tables.opportunities[0].skills_required = ['Java'];
  const response = await dashboard(context('/api/learners/ai-recommendations'));
  expect(response.status).toBe(200);
  const body = await response.json() as any;
  const matchedSkills = body.data.recommendations.flatMap((row: any) => row.match_reasons?.matched_skills ?? []);
  expect(matchedSkills).not.toContain('Java');
});
it.each(['python', '  PYTHON  ', 'Ｐｙｔｈｏｎ'])('G09: keeps an exact normalized skill match for %s', async name => {
  f.tables.skills[0].name = name;
  const response = await dashboard(context('/api/learners/ai-recommendations'));
  expect(response.status).toBe(200);
  const body = await response.json() as any;
  expect(body.data.recommendations[0].match_reasons.matched_skills).toEqual(['Python']);
});
it('dashboard distinguishes unavailable skills from an empty profile',async()=>{
  f.skillError=true;expect((await dashboard(context('/api/learners/ai-recommendations'))).status).toBe(503);
});
it('dashboard returns needs_profile for a name-only owner without ranking jobs', async () => {
  f.tables.skills = [];
  const response = await dashboard(context('/api/learners/ai-recommendations'));
  expect(response.status).toBe(200);
  expect((await response.json() as any).data).toMatchObject({ state: 'needs_profile', recommendations: [], provenance: 'none', cached: false });
});
it('dashboard preserves normalized-only fresher education', async () => {
  f.tables.skills = [];
  f.tables.education = [{ id: 'edu', learner_id: learner, degree: 'BSc', department: 'Marine Biology', enabled: true, approval_status: 'approved' }];
  const response = await dashboard(context('/api/learners/ai-recommendations'));
  expect(response.status).toBe(200);
  expect((await response.json() as any).data.readiness).toMatchObject({ state: 'ready', coverage: ['education'] });
});
it('dashboard enforces matching entitlement before exposing career context', async () => {
  f.entitled = false;
  const response = await dashboard(context('/api/learners/ai-recommendations'));
  expect(response.status).toBe(403);
  expect((await response.json() as any).error.code).toBe('FEATURE_ACCESS_DENIED');
});
it('learner details exclude closed jobs but recruiter details retain them',async()=>{
  f.tables.opportunities[0].status='closed';expect((await opportunities(context('/api/opportunities?id='+job))).status).toBe(404);
  f.user.roles=['recruiter'];expect((await opportunities(context('/api/opportunities?id='+job))).status).toBe(200);
});
it('does not create an application for another learner',async()=>{
  const response=await opportunities(context('/api/opportunities',{action:'apply-to-job',learner_id:'22222222-2222-4222-8222-222222222222',opportunity_id:job}));expect(response.status).toBe(403);expect(f.writes).toEqual([]);
});
it('revalidates job eligibility before application creation',async()=>{
  f.tables.opportunities[0].status='closed';expect((await opportunities(context('/api/opportunities',{action:'apply-to-job',learner_id:learner,opportunity_id:job}))).status).toBe(409);expect(f.writes).toEqual([]);
});
it('preserves a legitimate own application',async()=>{
  expect((await opportunities(context('/api/opportunities',{action:'apply-to-job',learner_id:learner,opportunity_id:job}))).status).toBe(200);expect(f.writes.some(w=>w.table==='applied_jobs')).toBe(true);
});
it.each([learner,'11111111-1111-4111-8111-111111111111'])('records own legacy feedback under the user foreign key for %s',async id=>{
  const r=await legacy(context('/api/ai-tutor/actions',{action:'track-interaction',learner_id:id,opportunity_id:job,interaction_type:'dismiss'}));expect(r.status).toBe(200);expect(f.writes[0]).toMatchObject({table:'opportunity_interactions',value:{learner_id:f.user.id,action:'dismiss'}});
});
it('rejects foreign legacy feedback before persistence',async()=>{
  const r=await legacy(context('/api/ai-tutor/actions',{action:'track-interaction',learner_id:'22222222-2222-4222-8222-222222222222',opportunity_id:job,interaction_type:'dismiss'}));expect(r.status).toBe(403);expect(f.writes).toEqual([]);
});
it('validates required-skill arrays on writes',async()=>{
  expect((await opportunities(context('/api/opportunities',{action:'create-opportunity',opportunity:{skills_required:[null]}}))).status).toBe(400);expect(f.writes).toEqual([]);
});
it('normalizes the existing comma-separated skill write contract',async()=>{
  f.user.roles=['recruiter'];
  f.tables.organization_members=[{user_id:f.user.id,organization_id:'88888888-8888-4888-8888-888888888888',status:'active'}];
  const ctx=context('/api/opportunities',{action:'create-opportunity',opportunity:{skills_required:'Python, SQL'}});
  expect((await opportunities(ctx)).status).toBe(200);
  expect(ctx.waitUntil).toHaveBeenCalledOnce();
  await ctx.waitUntil.mock.calls[0][0];
  expect(f.writes[0].value.skills_required).toEqual(['Python','SQL']);
});
