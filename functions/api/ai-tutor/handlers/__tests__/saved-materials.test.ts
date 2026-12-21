// @vitest-environment node
import {it,expect,vi} from 'vitest';
const mocks=vi.hoisted(()=>({from:vi.fn(),rpc:vi.fn(),roles:[] as string[]}));
vi.mock('../../../../lib/auth',()=>({getContextUser:()=>({id:'user',roles:mocks.roles}),getServiceClient:()=>mocks}));
vi.mock('../../utils/course-index',()=>({requireCourseAccess:async()=>true}));
vi.mock('../../utils/assignment-notifications',()=>({broadcastAssignmentNotifications:vi.fn()}));
import {handleSavedMaterials} from '../saved-materials';
it.each(['2099-01-01T12:00:00Z','2099-01-01T12:00:00+00:00','2099-01-01T17:30:00+05:30','2099-01-01T12:00:00.123456+00:00'])(
 'accepts an existing allocation deadline %s without changing its precision',async dueAt=>{
 mocks.roles=['college_educator'];
 mocks.rpc.mockReset().mockResolvedValue({data:2,error:null});
 mocks.from.mockImplementation(()=>{const q:any={select:()=>q,eq:()=>q,in:()=>q,single:async()=>({data:{id:'assignment'},error:null}),limit:async()=>({data:[],error:null})};return q;});
 const response=await handleSavedMaterials({env:{},request:new Request('https://test',{method:'POST',body:JSON.stringify({action:'allocate',courseId:'00000000-0000-4000-8000-000000000001',assignmentId:'00000000-0000-4000-8000-000000000002',learnerIds:['00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000004'],dueAt,reviewed:true})})} as never);
 expect(response.status).toBe(200);
 expect(mocks.rpc).toHaveBeenCalledWith('allocate_saved_ai_assignment',expect.objectContaining({p_due:dueAt,p_learners:['00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000004']}));
 expect((await response.json() as any).data.learnerCount).toBe(2);
});
it.each(['not-a-date','2099-01-01T12:00:00','2099-01-01T12:00:00+25:00'])(
 'rejects an invalid or timezone-free deadline %s before allocation',async dueAt=>{
 mocks.roles=['college_educator'];mocks.rpc.mockReset();
 const response=await handleSavedMaterials({env:{},request:new Request('https://test',{method:'POST',body:JSON.stringify({action:'allocate',courseId:'00000000-0000-4000-8000-000000000001',assignmentId:'00000000-0000-4000-8000-000000000002',learnerIds:['00000000-0000-4000-8000-000000000003'],dueAt,reviewed:true})})} as never);
 expect(response.status).toBe(400);expect(mocks.rpc).not.toHaveBeenCalled();
});
it.each(['learner','college_educator'].flatMap(role=>['object','array','null'].flatMap(submissionShape=>['object','array','null'].map(resultShape=>({role,submissionShape,resultShape})))))(
 'returns stable lists for $role with $submissionShape submissions and $resultShape results',async({role,submissionShape,resultShape})=>{
 const evaluation={id:'result',status:'review_required',total_marks:99,feedback:'private'};
 const submission={id:'submission',results:resultShape==='null'?null:resultShape==='array'?[evaluation]:evaluation};
 const row={id:'recipient',submissions:submissionShape==='null'?null:submissionShape==='array'?[submission]:submission};
 mocks.from.mockImplementation(()=>{const q:any={select:()=>q,eq:()=>q,order:()=>q,limit:()=>q,single:async()=>({data:{role}}),then:(resolve:(v:unknown)=>void)=>resolve({data:[row],error:null})};return q;});
 mocks.roles=[role];
 const response=await handleSavedMaterials({env:{},request:new Request('https://test',{method:'POST',body:JSON.stringify({action:'deliveries',courseId:'00000000-0000-4000-8000-000000000001'})})} as never);
 expect(response.status).toBe(200);
 const body=await response.json() as any;
 const submissions=body.data[0].submissions;
 expect(Array.isArray(submissions)).toBe(true);
 expect(submissions).toHaveLength(submissionShape==='null'?0:1);
 if(submissions.length){expect(submissions[0].results).toEqual(resultShape==='null'?[]:[role==='learner'?{id:'result',status:'review_required'}:evaluation]);}
});
it('rejects an already allocated learner before calling the allocation RPC',async()=>{
 mocks.from.mockImplementation((table:string)=>{const q:any={select:()=>q,eq:()=>q,in:()=>q,limit:async()=>({data:[{learner_id:'00000000-0000-4000-8000-000000000003'}]}),single:async()=>({data:table==='users'?{role:'college_educator'}:{id:'assignment'}})};return q;});
 mocks.roles=['college_educator'];
 const response=await handleSavedMaterials({env:{},request:new Request('https://test',{method:'POST',body:JSON.stringify({action:'allocate',courseId:'00000000-0000-4000-8000-000000000001',assignmentId:'00000000-0000-4000-8000-000000000002',learnerIds:['00000000-0000-4000-8000-000000000003'],dueAt:'2099-01-01T12:00:00Z',reviewed:true})})} as never);
 expect(response.status).toBe(409);
 expect(await response.text()).toContain('already assigned');
});
it('advertises assignment capability without an environment flag',async()=>{
 const response=await handleSavedMaterials({env:{},request:new Request('https://test',{method:'POST',body:JSON.stringify({action:'capabilities'})})} as never);
 expect(response.status).toBe(200);
 expect((await response.json() as any).data.enabled).toBe(true);
});

it.each(['object','array','null'])('normalizes %s results and hides unreleased marks from the learner',async(shape)=>{
 const eq=vi.fn();const result={id:'result',status:'review_required',total_marks:99,feedback:'Private provisional feedback',question_results:['private']};const row={submissions:[{results:shape==='object'?result:shape==='array'?[result]:null}]};
 mocks.from.mockImplementation((table:string)=>{const q:any={select:()=>q,eq:eq.mockImplementation(()=>q),order:()=>q,limit:()=>q,single:async()=>({data:{role:'learner'}}),then:(resolve:(v:unknown)=>void)=>resolve({data:[row],error:null})};return q;});
 mocks.roles=['learner'];
 const response=await handleSavedMaterials({env:{},request:new Request('https://test',{method:'POST',body:JSON.stringify({action:'deliveries',courseId:'00000000-0000-4000-8000-000000000001'})})} as never);
 const body=await response.text();expect(response.status).toBe(200);expect(body).not.toContain('Private provisional');expect(body).not.toContain('total_marks');expect(eq).toHaveBeenCalledWith('learner.user_id','user');
 expect(JSON.parse(body).data[0].submissions[0].results).toEqual(shape==='null'?[]:[{id:'result',status:'review_required'}]);
});
