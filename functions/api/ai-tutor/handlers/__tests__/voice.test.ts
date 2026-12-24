// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks=vi.hoisted(()=>({from:vi.fn(),access:vi.fn(),media:vi.fn()}));
vi.mock('../../../../lib/auth',()=>({getContextUser:()=>({id:'owner'}),getServiceClient:()=>({from:mocks.from})}));
vi.mock('../../utils/course-index',()=>({requireCourseAccess:mocks.access}));
vi.mock('../../../ai/platform/media',()=>({callCoreMedia:mocks.media,audioBase64:(bytes:Uint8Array)=>btoa(String.fromCharCode(...bytes))}));
import { handleVoice } from '../voice';
let saved:any;let eq:ReturnType<typeof vi.fn>;
const env={AI_SERVICE_SECRET:'test-server-signing-secret',AI_SERVICE:{} as never};
beforeEach(()=>{
  vi.clearAllMocks();saved={data:{course_id:'course',messages:[{id:'reply',role:'assistant',content:'The grounded answer.'}]},error:null};
  const query:any={select:vi.fn(()=>query),eq:vi.fn(()=>query),maybeSingle:vi.fn(async()=>saved)};eq=query.eq;mocks.from.mockReturnValue(query);mocks.access.mockResolvedValue(true);
  mocks.media.mockResolvedValue(new Response(new Uint8Array([1,2,3,4]),{headers:{'Content-Type':'audio/mpeg'}}));
});
afterEach(()=>vi.unstubAllGlobals());
const speak=(body:unknown={conversationId:'chat',messageId:'reply'})=>handleVoice({request:new Request('https://example.test/api/ai-tutor/voice/speak',{method:'POST',body:JSON.stringify(body)}),env});
const transcribe=()=>{const form=new FormData();form.set('courseId','course');form.set('audio',new File(['recorded audio'],'question.webm',{type:'audio/webm'}));return handleVoice({request:new Request('https://example.test/api/ai-tutor/voice/transcribe',{method:'POST',body:form}),env});};
it('preserves QA-compatible Worker MP3 audio bytes and content type',async()=>{
  mocks.media.mockResolvedValue(new Response(new Uint8Array([73,68,51,4]),{headers:{'Content-Type':'audio/mpeg'}}));
  const response=await speak();expect(response.status).toBe(200);expect(response.headers.get('Content-Type')).toBe('audio/mpeg');
  expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([73,68,51,4]);
});
it('loads owned saved replies, checks course access and uses the server voice model',async()=>{
  const response=await speak({conversationId:'chat',messageId:'reply',text:'client injection',model:'different'});
  expect(response.status).toBe(200);expect(eq).toHaveBeenCalledWith('learner_id','owner');expect(mocks.access).toHaveBeenCalledWith(expect.anything(),'owner','course');expect(response.headers.get('Content-Type')).toBe('audio/mpeg');expect(response.headers.get('X-Voice-Parts')).toBe('1');
  expect(mocks.media).toHaveBeenCalledWith(env,'owner',{kind:'speak',text:'The grounded answer.'});
});
it('transcribes permitted microphone recordings using the same server key',async()=>{
  mocks.media.mockResolvedValue(new Response(JSON.stringify({text:' Why do we divide by efficiency? '})));
  const response=await transcribe();expect(response.status).toBe(200);expect(await response.text()).toContain('Why do we divide by efficiency?');
  expect(mocks.media.mock.calls[0][2]).toMatchObject({kind:'transcribe',mimeType:'audio/webm'});
});
it('denies inaccessible course audio before contacting OpenRouter',async()=>{mocks.access.mockResolvedValue(false);expect((await transcribe()).status).toBe(403);expect((await speak()).status).toBe(404);expect(mocks.media).not.toHaveBeenCalled();});
it('denies missing conversations',async()=>{saved.data=null;expect((await speak()).status).toBe(404);expect(mocks.media).not.toHaveBeenCalled();});
it.each(['user','streaming','failed','stopped'])('rejects non-completed reply %s',async status=>{
  saved.data.messages[0]={id:'reply',role:status==='user'?'user':'assistant',status,content:'text'};expect((await speak()).status).toBe(400);expect(mocks.media).not.toHaveBeenCalled();
});
it('supports explicit ordered parts without silently truncating',async()=>{
  saved.data.messages[0].content='Source topic. '.repeat(500)+'Last explanation.';
  const response=await speak({conversationId:'chat',messageId:'reply',part:1});expect(response.status).toBe(200);expect(response.headers.get('X-Voice-Parts')).toBe('2');
  expect(mocks.media.mock.calls[0][2].text).toContain('Last explanation.');
});
it.each([429,401,500])('returns safe provider errors for %s',async status=>{mocks.media.mockResolvedValue(new Response('provider-private-details',{status}));const response=await speak();expect(response.status).toBe(status===429?429:502);expect(await response.text()).not.toContain('provider-private-details');});
it('handles silence without generating a chat response',async()=>{mocks.media.mockResolvedValue(new Response(JSON.stringify({text:''})));expect((await transcribe()).status).toBe(422);});

it('does not repeat an uncertain speech dispatch in the platform',async()=>{
  mocks.media.mockRejectedValue(new Error('EXECUTION_PENDING'));
  expect((await speak()).status).toBe(503);expect(mocks.media).toHaveBeenCalledTimes(1);
});

it('maps a no-clear-transcription Worker result to the existing voice input error',async()=>{
 mocks.media.mockResolvedValue(Response.json({error:{code:'INVALID_MODEL_OUTPUT'}},{status:502}));
 expect((await transcribe()).status).toBe(422);expect(mocks.media).toHaveBeenCalledTimes(1);
});

it.each(['speak','transcribe'])('preserves wrapped provider billing failure for %s without exposing upstream payloads', async operation => {
 mocks.media.mockResolvedValue(Response.json({error:{code:'DEPENDENCY_UNAVAILABLE',message:'OpenRouter audio rejected the request (402); reconcile before retrying'}},{status:502}));
 const response=await (operation==='speak'?speak():transcribe());
 expect(response.status).toBe(502);expect(await response.text()).toContain('provider billing service (402)');expect(mocks.media).toHaveBeenCalledTimes(1);
});
it('never forwards arbitrary Worker error text', async()=>{
 mocks.media.mockResolvedValue(Response.json({error:{code:'DEPENDENCY_UNAVAILABLE',message:'secret-provider-body (402)'}},{status:502}));
 const response=await speak();const body=await response.text();expect(body).not.toContain('secret-provider-body');expect(body).not.toContain('billing service');
});

it('reports interrupted Worker connections without replaying uncertain speech',async()=>{
 mocks.media.mockRejectedValue(new Error('VOICE_EXECUTION_UNAVAILABLE'));
 const response=await speak();expect(response.status).toBe(503);
 expect(await response.text()).toContain('voice service connection was interrupted');
 expect(mocks.media).toHaveBeenCalledOnce();
});

it('preserves Worker timeout as a safe timeout response',async()=>{
 mocks.media.mockResolvedValue(Response.json({error:{code:'DOWNSTREAM_TIMEOUT',message:'private diagnostic'}},{status:502}));
 const response=await speak();expect(response.status).toBe(504);
 const body=await response.text();expect(body).toContain('Voice processing timed out');expect(body).not.toContain('private diagnostic');
});

it.each(['AI_CREDITS_EXHAUSTED','AI_CREDITS_PENDING'])('shows credit denial rather than voice-provider outage: %s',async code=>{
 mocks.media.mockResolvedValue(Response.json({error:{code,message:'private details'}},{status:429}));
 const response=await speak();expect(response.status).toBe(429);const body=await response.text();expect(body).toContain(code==='AI_CREDITS_EXHAUSTED'?'credits are exhausted':'settlement is pending');expect(body).not.toContain('private details');
});
