// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks=vi.hoisted(()=>({from:vi.fn(),rpc:vi.fn(),insert:vi.fn(),warn:vi.fn()}));
vi.mock('../../../../lib/logger',()=>({createLogger:()=>({warn:mocks.warn})}));
vi.mock('../../../../lib/auth',()=>({getContextUser:()=>({id:'teacher',roles:['college_educator']}),getServiceClient:()=>mocks}));
vi.mock('../../utils/course-index',()=>({requireCourseAccess:async()=>true}));
import { handleSavedMaterials } from '../saved-materials';
const id='00000000-0000-4000-8000-000000000001';
let worksheetContent: string;
let insertedData: Record<string, unknown> | null = null;
beforeEach(()=>{
 vi.clearAllMocks();
 worksheetContent='<!-- STUDENT_WORKSHEET -->\n1. Q\n<!-- PRIVATE_SOLUTIONS -->\n1. (1 mark) | Answer: A | Explanation: because\n<!-- END_WORKSHEET -->';
 mocks.rpc.mockResolvedValue({data:true,error:null});
 mocks.from.mockImplementation((table:string)=>{
  const row=table==='users'?{role:'college_educator'}:table==='tutor_conversations'?{messages:[{id,role:'assistant',content:'Worksheet',worksheetConfig:{questionCount:1},materialRequestFingerprint:'request',materialContextFingerprint:'context',worksheetVariants:[{difficulty:'intermediate',content:worksheetContent}]}]}:null;
  const query={select:()=>query,eq:()=>query,single:async()=>({data:row,error:null}),maybeSingle:async()=>({data:null,error:null}),insert:mocks.insert.mockImplementation((value:Record<string,unknown>)=>{insertedData=value;return {select:()=>({single:async()=>({data:{id:'saved'},error:null})})};})};
  return query;
 });
});
afterEach(()=>vi.restoreAllMocks());
const save=()=>handleSavedMaterials({env:{},request:new Request('https://test/api/ai-tutor/materials',{method:'POST',body:JSON.stringify({action:'save',courseId:id,conversationId:id,messageId:id})})} as never);
it('saves a completed worksheet deterministically with an adjacent redundant section end, without any AI conversion call',async()=>{
 worksheetContent='<!-- STUDENT_WORKSHEET -->\n1. Q\n<!-- END_WORKSHEET -->\n<!-- PRIVATE_SOLUTIONS -->\n1. (2 marks) | Answer: Private answer | Explanation: because it is correct\n<!-- END_WORKSHEET -->';
 const response=await save();
 expect(response.status).toBe(200);
 expect(mocks.insert).toHaveBeenCalledTimes(1);
 expect(insertedData?.content).toMatchObject({questions:[expect.objectContaining({prompt:'Q',kind:'short_answer',maxMarks:2,difficulty:'intermediate'})]});
 expect(insertedData?.grading_rules).toEqual([expect.objectContaining({acceptedAnswers:['Private answer'],rubric:'because it is correct',explanation:'because it is correct'})]);
 expect(mocks.rpc).toHaveBeenCalledWith('set_ai_material_choice',expect.anything());
});
it('refuses ambiguous worksheet boundaries before persistence',async()=>{
 worksheetContent='<!-- STUDENT_WORKSHEET -->1. Q<!-- END_WORKSHEET -->Unknown section<!-- PRIVATE_SOLUTIONS -->Private<!-- END_WORKSHEET -->';
 expect((await save()).status).toBe(422);
 expect(mocks.insert).not.toHaveBeenCalled();expect(mocks.rpc).not.toHaveBeenCalled();
});
it('fails closed with 422 and no partial assignment when the saved text cannot be parsed strictly',async()=>{
 worksheetContent='<!-- STUDENT_WORKSHEET -->\n1. Q\n<!-- PRIVATE_SOLUTIONS -->\n1. (1 mark) | Answer: A | Explanation: why\n2. (1 mark) | Answer: B | Explanation: extra\n<!-- END_WORKSHEET -->';
 const response=await save();const body=await response.text();
 expect(response.status).toBe(422);expect(body).toContain('could not be prepared as a graded assignment');expect(body).toContain('no assignment was created');expect(mocks.insert).not.toHaveBeenCalled();
});
it('distinguishes an already saved material from a failed conversation link',async()=>{
 mocks.rpc.mockResolvedValue({error:{code:'DB_FAILURE'},data:null});
 const response=await save();expect(response.status).toBe(503);expect(await response.text()).toContain('material was saved');expect(mocks.insert).toHaveBeenCalledTimes(1);
});
