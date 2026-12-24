// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  client: { from: vi.fn(), rpc: vi.fn() },
  selectPersona: vi.fn(), retrieve: vi.fn(), increment: vi.fn(), guide:vi.fn(), roles: ['college_educator'],
}));
vi.mock('../../../../lib/auth', () => ({
  getContextUser: () => ({ id: 'educator-id', roles: mocks.roles }),
  getServiceClient: () => mocks.client,
}));
vi.mock('../../../ai/platform/facilitator', () => ({
  facilitatorProvider: () => (action: string, input: unknown, signal?: AbortSignal) => fetch(`https://fixture.test/${action}`, { method: 'POST', body: JSON.stringify(input), signal }),
}));
vi.mock('../../utils/course-context', async original => ({
  ...await original<typeof import('../../utils/course-context')>(),
  buildCourseContext: vi.fn().mockResolvedValue({ courseTitle:'Time Management', courseDescription:'Planning tasks', courseCode:'TM', currentModule:null, currentLesson:null, availableResources:[], allModules:[], allLessons:[], videoSummary:null, learnerProgress:{completedLessons:[],currentLessonStatus:null,totalLessons:0,completionPercentage:0} }),
}));
vi.mock('../../utils/generation-limit', () => ({
  hasReachedLimit: vi.fn().mockResolvedValue(false),
  incrementGenerationCount: mocks.increment,
}));
vi.mock('../../utils/course-index', async importOriginal => ({
  ...await importOriginal<typeof import('../../utils/course-index')>(),
  retrieveCourseEvidence: mocks.retrieve,
}));
vi.mock('../../utils/saved-materials', async original => ({
  ...await original<typeof import('../../utils/saved-materials')>(),
  materialContextFingerprint: vi.fn().mockResolvedValue('context-hash'),
}));
vi.mock('../../utils/persona-selection', () => ({selectAutomaticPersona:mocks.selectPersona}));
vi.mock('../../utils/guide-evidence',async original=>({...await original<typeof import('../../utils/guide-evidence')>(),loadGuideEvidence:mocks.guide}));
vi.mock('../../utils/course-evidence', () => ({
  buildCourseEvidence: async (db:any, env:any, user:string, course:string, input:any) => {
    const evidence = await mocks.retrieve(db,env,user,course,input.question,input.scope === 'lesson' ? [input.lessonId] : undefined,40) || [];
    return { evidence, prompt: JSON.stringify(evidence) };
  },
}));
import { handleTeachingChat as handleAiTutorChat } from '../teaching-chat';

describe('tutor conversation persistence', () => {
  let saveResult: { data: { id: string } | null; error: { message: string } | null };
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.selectPersona.mockResolvedValue('facilitator-of-learning');
    mocks.roles = ['college_educator'];
    mocks.retrieve.mockResolvedValue([{chunk_id:'source',analysis_id:'a',lesson_id:'l',resource_id:'r',content:'Verified course topic',source_location:{name:'Source PPTX'},similarity:1}]);
    saveResult = { data: { id: 'saved-conversation' }, error: null };
    mocks.client.from.mockImplementation((table: string) => {
      const query: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'insert', 'order']) query[method] = vi.fn(() => query);
      query.limit = vi.fn().mockResolvedValue({ data: [], error: null });
      query.maybeSingle = vi.fn().mockResolvedValue({
        data: ['learners', 'ai_assignments', 'ai_lesson_plans'].includes(table) ? null : { messages: [] }, error: null,
      });
      query.single = vi.fn(() => Promise.resolve(saveResult));
      return query;
    });
    mocks.client.rpc.mockResolvedValue({ error: null });
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(
      'data: {"choices":[{"delta":{"content":"Generated worksheet"}}]}\n\ndata: [DONE]\n\n',
      { status: 200 },
    )));
  });

  async function generate(conversationId?: string, difficultyLevels = ['medium'], questionCount = 10, chat = false, voice = false) {
    const response = await handleAiTutorChat({
      request: new Request('https://example.test/api/ai-tutor/chat', {
        method: 'POST', body: JSON.stringify({
          ...(voice ? {inputMode:'voice'} : {}),
          courseId: 'course-id', conversationId, message: chat ? 'Is that assigned to all the learners?' : 'Generate a worksheet',
          ...(chat ? {} : { worksheetConfig: { templateType: 'multiple_choice', difficulty: 'medium', difficultyLevels, questionCount } }),
        }),
      }),
      env: { SUPABASE_URL: 'https://example.test', SUPABASE_SERVICE_ROLE_KEY:'test', AI_SERVICE:{}, AI_SERVICE_SECRET:'test-only-server-signing-secret-long-enough' },
    } as Parameters<typeof handleAiTutorChat>[0]);
    return response.text();
  }

  it.each([false,true])('continues a learner explanation and saves one complete answer (voice=%s)', async(voice)=>{
    mocks.roles=['learner'];
    vi.mocked(fetch).mockResolvedValueOnce(new Response('data: {"choices":[{"delta":{"content":"Power = "},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n'))
      .mockResolvedValueOnce(new Response('data: {"choices":[{"delta":{"content":"1962 W."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
    const stream=await generate(undefined,[],5,true,voice);
    expect(stream).toContain('Completing your explanation');expect(stream).not.toContain('event: error');
    const requests=vi.mocked(fetch).mock.calls.map(([,init])=>JSON.parse(String(init?.body)));
    expect(requests[0].max_tokens).toBe(voice ? 1600 : 2400);
    expect(requests[1].messages.at(-2)).toEqual({role:'assistant',content:'Power = '});
    const query=mocks.client.from.mock.results.find(result=>result.value.insert.mock.calls.length)?.value;
    expect(query.insert).toHaveBeenCalledTimes(1);
    expect(query.insert.mock.calls[0][0].messages.at(-1).content).toBe('Power = 1962 W.');
  });
  it('stops after one continuation and does not save an incomplete answer',async()=>{
    mocks.roles=['learner'];
    vi.mocked(fetch).mockImplementation(async()=>new Response('data: {"choices":[{"delta":{"content":"More "},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n'));
    const stream=await generate(undefined,[],5,true);
    expect(stream).toContain('Ask about one step at a time');expect(fetch).toHaveBeenCalledTimes(2);
    expect(mocks.client.from.mock.results.some(result=>result.value.insert.mock.calls.length)).toBe(false);
  });

  it('adds server-loaded submission evidence to the model prompt and persists only its reference',async()=>{
    mocks.guide.mockResolvedValue('\nVERIFIED RESPONSE: Learner wrote Plan tasks. Rubric: prioritize.');
    const id='00000000-0000-4000-8000-000000000001';
    const response=await handleAiTutorChat({request:new Request('https://example.test/chat',{method:'POST',body:JSON.stringify({courseId:'course-id',message:'Give feedback on this response',guideSubmissionId:id,facilitatorMode:'mentor-and-guide'})}),env:{SUPABASE_URL:'https://example.test',SUPABASE_SERVICE_ROLE_KEY:'test', AI_SERVICE:{}, AI_SERVICE_SECRET:'test-only-server-signing-secret-long-enough'}} as Parameters<typeof handleAiTutorChat>[0]);
    await response.text();
    expect(mocks.guide).toHaveBeenCalledWith(mocks.client,expect.anything(),'educator-id','course-id',id);
    const call=vi.mocked(fetch).mock.calls.find(([,init])=>String(init?.body).includes('VERIFIED RESPONSE'));
    expect(call).toBeDefined();
    const request=JSON.parse(String(call![1]!.body));expect(request.messages[0].content).toContain('Learner wrote Plan tasks');
    const query=mocks.client.from.mock.results.find(result=>result.value.insert.mock.calls.length)?.value;
    const saved=query.insert.mock.calls[0][0].messages;
    expect(saved[0]).toMatchObject({guideSubmissionId:id,role:'user'});
    expect(saved[0].content).not.toContain('VERIFIED RESPONSE');
  });
  it('rejects learner attempts to fetch another learner evidence through chat',async()=>{
    mocks.roles=['learner'];
    const response=await handleAiTutorChat({request:new Request('https://example.test/chat',{method:'POST',body:JSON.stringify({courseId:'course-id',message:'Guide',guideSubmissionId:'00000000-0000-4000-8000-000000000001'})}),env:{SUPABASE_URL:'https://example.test',SUPABASE_SERVICE_ROLE_KEY:'test', AI_SERVICE:{}, AI_SERVICE_SECRET:'test-only-server-signing-secret-long-enough'}} as Parameters<typeof handleAiTutorChat>[0]);
    expect(response.status).toBe(403);expect(mocks.guide).not.toHaveBeenCalled();
  });
  it('reloads the selected submission for a mentor follow-up',async()=>{
    const id='00000000-0000-4000-8000-000000000001';mocks.guide.mockResolvedValue('\nVERIFIED FOLLOW-UP EVIDENCE');
    const original=mocks.client.from.getMockImplementation()!;
    mocks.client.from.mockImplementation((table:string)=>{const query=original(table);if(table==='tutor_conversations')query.maybeSingle.mockResolvedValue({data:{messages:[{id:'prior',role:'user',content:'Guide this learner',guideSubmissionId:id}]},error:null});return query;});
    const response=await handleAiTutorChat({request:new Request('https://example.test/chat',{method:'POST',body:JSON.stringify({conversationId:'existing',courseId:'course-id',message:'What should they practise next?',facilitatorMode:'mentor-and-guide'})}),env:{SUPABASE_URL:'https://example.test',SUPABASE_SERVICE_ROLE_KEY:'test', AI_SERVICE:{}, AI_SERVICE_SECRET:'test-only-server-signing-secret-long-enough'}} as Parameters<typeof handleAiTutorChat>[0]);
    await response.text();expect(mocks.guide).toHaveBeenCalledWith(mocks.client,expect.anything(),'educator-id','course-id',id);
  });
  it('treats the actual Guide prompt containing an assignment title as feedback, never worksheet generation',async()=>{
    mocks.guide.mockResolvedValue('\nVERIFIED learner response and rubric');
    const response=await handleAiTutorChat({request:new Request('https://example.test/chat',{method:'POST',body:JSON.stringify({courseId:'course-id',message:'Guide me on Anusha â€” Intermediate - 10 questions. Use the saved learner response and grading criteria to give targeted feedback and one next step.',guideSubmissionId:'00000000-0000-4000-8000-000000000001',facilitatorMode:'mentor-and-guide',worksheetConfig:{templateType:'multiple_choice',difficulty:'medium',difficultyLevels:['medium'],questionCount:10}})}),env:{SUPABASE_URL:'https://example.test',SUPABASE_SERVICE_ROLE_KEY:'test', AI_SERVICE:{}, AI_SERVICE_SECRET:'test-only-server-signing-secret-long-enough',}} as Parameters<typeof handleAiTutorChat>[0]);
    const stream=await response.text();
    expect(stream).toContain('"facilitator":"mentor-and-guide"');
    expect(stream).not.toContain('"worksheetAvailable":true');
    expect(mocks.guide).toHaveBeenCalled();
    expect(mocks.client.rpc.mock.calls.some(([name])=>name==='ai_worksheet_context')).toBe(false);
    const call=vi.mocked(fetch).mock.calls.find(([,init])=>String(init?.body).includes('VERIFIED learner'));
    const prompt=JSON.parse(String(call![1]!.body)).messages[0].content;
    expect(prompt).toContain('Do not reproduce the worksheet');
    const query=mocks.client.from.mock.results.find(result=>result.value.insert.mock.calls.length)?.value;
    expect(query.insert.mock.calls[0][0].messages.at(-1).worksheetConfig).toBeUndefined();
  });

  it.each(['mentor-and-guide','resource-provider'])('does not reuse old Guide evidence for a new worksheet (selected=%s)',async facilitatorMode=>{
    const original=mocks.client.from.getMockImplementation()!;
    mocks.client.from.mockImplementation((table:string)=>{const query=original(table);if(table==='tutor_conversations')query.maybeSingle.mockResolvedValue({data:{messages:[{id:'prior',role:'user',content:'Review this submission',guideSubmissionId:'00000000-0000-4000-8000-000000000001'}]},error:null});return query;});
    mocks.client.rpc.mockImplementation(async name=>name==='ai_worksheet_context'?{data:{gradeLevel:'College/University'},error:null}:{error:null});
    const response=await handleAiTutorChat({request:new Request('https://example.test/chat',{method:'POST',body:JSON.stringify({conversationId:'existing',courseId:'course-id',message:'Generate a multiple-choice worksheet with 5 questions',facilitatorMode})}),env:{SUPABASE_URL:'https://example.test',SUPABASE_SERVICE_ROLE_KEY:'test', AI_SERVICE:{}, AI_SERVICE_SECRET:'test-only-server-signing-secret-long-enough'}} as Parameters<typeof handleAiTutorChat>[0]);
    const stream=await response.text();
    expect(stream).toContain('"facilitator":"resource-provider"');expect(stream).toContain('"worksheetAvailable":true');expect(mocks.guide).not.toHaveBeenCalled();
    const saved=mocks.client.rpc.mock.calls.find(([name])=>name==='append_tutor_messages');
    expect(saved).toBeDefined();
  });

  it('reviews the selected zero-mark submission without including the other same-title 75-mark review',async()=>{
    const zero='00000000-0000-4000-8000-000000000001';const high='00000000-0000-4000-8000-000000000002';
    mocks.guide.mockResolvedValue('VERIFIED SELECTED SUBMISSION: total_marks=0');
    const original=mocks.client.from.getMockImplementation()!;
    mocks.client.from.mockImplementation((table:string)=>{const query=original(table);if(table==='tutor_conversations')query.maybeSingle.mockResolvedValue({data:{messages:[{id:'old',role:'user',content:'Anusha Intermediate',guideSubmissionId:high},{id:'feedback',role:'assistant',content:'Other submission scored 75 marks',guideSubmissionId:high}]},error:null});return query;});
    const response=await handleAiTutorChat({request:new Request('https://example.test/chat',{method:'POST',body:JSON.stringify({conversationId:'existing',courseId:'course-id',message:'Review Anusha Intermediate',guideSubmissionId:zero,facilitatorMode:'mentor-and-guide'})}),env:{SUPABASE_URL:'https://example.test',SUPABASE_SERVICE_ROLE_KEY:'test', AI_SERVICE:{}, AI_SERVICE_SECRET:'test-only-server-signing-secret-long-enough'}} as Parameters<typeof handleAiTutorChat>[0]);
    await response.text();expect(mocks.guide).toHaveBeenCalledWith(mocks.client,expect.anything(),'educator-id','course-id',zero);
    const payload=vi.mocked(fetch).mock.calls.map(([,init])=>String(init?.body)).find(body=>body.includes('VERIFIED SELECTED'))!;
    expect(payload).toContain('total_marks=0');expect(payload).not.toContain('75 marks');
  });

  it('routes a typed worksheet request to CREATE and preserves the selected mode', async () => {
    mocks.client.rpc.mockImplementation(async name => name === 'ai_worksheet_context' ? { data: { gradeLevel: 'College/University' }, error: null } : { error: null });
    const response = await handleAiTutorChat({ request: new Request('https://example.test/chat', { method: 'POST', body: JSON.stringify({ courseId: 'course-id', message: 'Create a worksheet with 15 questions', facilitatorMode: 'organizer' }) }), env: { SUPABASE_URL: 'https://example.test', SUPABASE_SERVICE_ROLE_KEY:'test', AI_SERVICE:{}, AI_SERVICE_SECRET:'test-only-server-signing-secret-long-enough' } } as Parameters<typeof handleAiTutorChat>[0]);
    const stream = await response.text();
    expect(stream).toContain('"facilitator":"resource-provider"');
    expect(stream).toContain('"worksheetAvailable":true');
    const query = mocks.client.from.mock.results.find(result => result.value.insert.mock.calls.length)?.value;
    expect(query.insert.mock.calls[0][0].messages.at(-1)).toMatchObject({ facilitatorMode: 'organizer', worksheetConfig: { questionCount: 15, gradeLevel: 'College/University' } });
  });
  it('generates assignable question variants after a clarification reply', async () => {
    const original = mocks.client.from.getMockImplementation()!;
    mocks.client.from.mockImplementation((table: string) => {
      const query = original(table);
      if (table === 'tutor_conversations') query.maybeSingle.mockResolvedValue({ data: { messages: [
        { id: 'request', role: 'user', content: 'I need a worksheet with 5 multiple-choice questions for beginner and intermediate levels' },
        { id: 'clarification', role: 'assistant', content: 'I need to clarify. Do you want specific topics?', facilitatorMode: 'auto', facilitator: 'facilitator-of-learning' },
      ] }, error: null });
      return query;
    });
    mocks.client.rpc.mockImplementation(async name => name === 'ai_worksheet_context' ? { data: { gradeLevel: 'College/University' }, error: null } : { error: null });
    const response = await handleAiTutorChat({ request: new Request('https://example.test/chat', { method: 'POST', body: JSON.stringify({ courseId: 'course-id', conversationId: 'conversation', message: 'it can general', facilitatorMode: 'auto' }) }), env: { SUPABASE_URL: 'https://example.test', SUPABASE_SERVICE_ROLE_KEY:'test', AI_SERVICE:{}, AI_SERVICE_SECRET:'test-only-server-signing-secret-long-enough' } } as Parameters<typeof handleAiTutorChat>[0]);
    const stream = await response.text();
    expect(stream).toContain('"facilitator":"resource-provider"');
    expect(stream).toContain('"worksheetAvailable":true');
    expect(stream).toContain('event: done');
    const saved = mocks.client.rpc.mock.calls.find(call => call[0] === 'append_tutor_messages')?.[1].p_new_messages.at(-1);
    expect(saved.worksheetVariants.map((variant: { difficulty: string }) => variant.difficulty)).toEqual(['beginner', 'intermediate']);
    expect(saved.worksheetConfig).toMatchObject({ questionCount: 5, templateType: 'multiple_choice' });
  });
  it('routes assignment requests to an existing source without publishing', async () => {
    const original = mocks.client.from.getMockImplementation()!;
    mocks.client.from.mockImplementation((table: string) => {
      const query = original(table);
      if (table === 'tutor_conversations') query.maybeSingle.mockResolvedValue({ data: { messages: [{ id: 'source-worksheet', role: 'assistant', content: 'Questions', worksheetConfig: { difficulty: 'medium', questionCount: 10 }, worksheetVariants: [{}] }] }, error: null });
      return query;
    });
    const response = await handleAiTutorChat({ request: new Request('https://example.test/chat', { method: 'POST', body: JSON.stringify({ courseId: 'course-id', conversationId: 'conversation', message: 'Assign this to my learners' }) }), env: { SUPABASE_URL: 'https://example.test', SUPABASE_SERVICE_ROLE_KEY:'test', AI_SERVICE:{}, AI_SERVICE_SECRET:'test-only-server-signing-secret-long-enough' } } as Parameters<typeof handleAiTutorChat>[0]);
    const stream = await response.text();
    expect(stream).toContain('"assignmentSourceId":"source-worksheet"');
    expect(stream).toContain('Review the learner details below');
    expect(fetch).not.toHaveBeenCalled();
    expect(stream).toContain('"worksheetAvailable":false');
    expect(mocks.client.rpc.mock.calls.map(call => call[0])).toEqual(['append_tutor_messages']);
  });
  it.each([
    ['learner','college_educator'],
    ['college_admin','school_educator'],
    ['college_admin','educator'],
  ])('accepts verified educator roles regardless of order: %j', async (...roles) => {
    mocks.roles = roles;
    const stream = await generate('existing-conversation');
    expect(stream).toContain('event: done');
    expect(fetch).toHaveBeenCalled();
  });
  it.each(['learner','college_admin','not_an_educator'])('denies teaching generation for non-educator role %s', async role => {
    mocks.roles=[role];
    const response=await handleAiTutorChat({request:new Request('https://example.test/chat',{method:'POST',body:JSON.stringify({courseId:'course-id',message:'Generate a worksheet',worksheetConfig:{difficulty:'medium',difficultyLevels:['medium'],questionCount:5}})}),env:{SUPABASE_URL:'https://example.test',SUPABASE_SERVICE_ROLE_KEY:'test', AI_SERVICE:{}, AI_SERVICE_SECRET:'test-only-server-signing-secret-long-enough'}} as Parameters<typeof handleAiTutorChat>[0]);
    expect(response.status).toBe(403);expect(fetch).not.toHaveBeenCalled();
  });
  it.each(['organizer', 'resource-provider', 'facilitator-of-learning', 'individualized-support', 'mentor-and-guide', 'problem-solver'])('uses learner-only prompts for selected persona %s', async facilitatorMode => {
    mocks.roles = ['learner'];
    const response = await handleAiTutorChat({ request: new Request('https://example.test/chat', { method: 'POST', body: JSON.stringify({ courseId: 'course-id', message: 'Help me study', facilitatorMode }) }), env: { SUPABASE_URL: 'https://example.test', SUPABASE_SERVICE_ROLE_KEY:'test', AI_SERVICE:{}, AI_SERVICE_SECRET:'test-only-server-signing-secret-long-enough' } } as Parameters<typeof handleAiTutorChat>[0]);
    expect(response.status).toBe(200);
    const stream = await response.text();
    const payload = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
    expect(payload.messages[0].content).toContain('for learners.');
    expect(payload.messages[0].content).not.toContain('for educators.');
    expect(stream).toContain(facilitatorMode);
    expect(mocks.selectPersona).not.toHaveBeenCalled();
    expect(mocks.guide).not.toHaveBeenCalled();
  });
  it.each([
    ['Plan my study schedule','organizer'],
    ['Use guided questions','facilitator-of-learning'],
    ['Adapt this explanation','individualized-support'],
    ['Give me 5 practice questions','resource-provider'],
    ['I am confused','problem-solver'],
    ['Give me feedback','mentor-and-guide'],
  ])('automatically selects learner persona for %s', async (message, facilitator) => {
    mocks.roles=['learner'];
    mocks.selectPersona.mockResolvedValue(facilitator);
    const response=await handleAiTutorChat({request:new Request('https://example.test/chat',{method:'POST',body:JSON.stringify({courseId:'course-id',message,facilitatorMode:'auto'})}),env:{SUPABASE_URL:'https://example.test',SUPABASE_SERVICE_ROLE_KEY:'test', AI_SERVICE:{}, AI_SERVICE_SECRET:'test-only-server-signing-secret-long-enough'}} as Parameters<typeof handleAiTutorChat>[0]);
    expect(response.status).toBe(200);
    const stream=await response.text();
    expect(stream).toContain(`"facilitator":"${facilitator}"`);
    expect(mocks.selectPersona).toHaveBeenCalledWith(expect.objectContaining({message,educator:false,courseTitle:'Time Management'}));
    expect(stream).toContain('"worksheetAvailable":false');
    const payload=JSON.parse(vi.mocked(fetch).mock.calls[0][1]?.body as string);
    expect(payload.messages[0].content).toContain('for learners.');
    expect(payload.messages[0].content).not.toContain('for educators.');
    expect(mocks.guide).not.toHaveBeenCalled();
  });
  it('uses semantic selection for educator chat without routing keywords', async () => {
    mocks.selectPersona.mockResolvedValue('individualized-support');
    const message='The same explanation works for everyone else, but one student needs a different way in.';
    const response=await handleAiTutorChat({request:new Request('https://example.test/chat',{method:'POST',body:JSON.stringify({courseId:'course-id',message,facilitatorMode:'auto'})}),env:{SUPABASE_URL:'https://example.test',SUPABASE_SERVICE_ROLE_KEY:'test', AI_SERVICE:{}, AI_SERVICE_SECRET:'test-only-server-signing-secret-long-enough'}} as Parameters<typeof handleAiTutorChat>[0]);
    const stream=await response.text();
    expect(stream).toContain('"facilitator":"individualized-support"');
    expect(mocks.selectPersona).toHaveBeenCalledWith(expect.objectContaining({message,educator:true}));
    const payload=JSON.parse(vi.mocked(fetch).mock.calls[0][1]?.body as string);
    expect(payload.messages[0].content).toContain('for educators.');
  });
  it('keeps worksheet tool ownership without an extra selection call', async () => {
    await generate();
    expect(mocks.selectPersona).not.toHaveBeenCalled();
  });
  it.each(['learner','college_educator'])('keeps voice turns grounded and saves them in existing conversations for %s', async role => {
    mocks.roles=[role];
    const response=await handleAiTutorChat({request:new Request('https://example.test/chat',{method:'POST',body:JSON.stringify({courseId:'course-id',conversationId:'existing',message:'Create a worksheet about this concept',inputMode:'voice'})}),env:{SUPABASE_URL:'https://example.test',SUPABASE_SERVICE_ROLE_KEY:'test', AI_SERVICE:{}, AI_SERVICE_SECRET:'test-only-server-signing-secret-long-enough'}} as Parameters<typeof handleAiTutorChat>[0]);
    const stream=await response.text();expect(stream).toContain('event: done');expect(stream).toContain('"worksheetAvailable":false');
    const requestBody=JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));expect(requestBody.messages[0].content).toContain('VOICE CONVERSATION');expect(requestBody.messages[0].content).toContain('Verified course topic');
    const append=mocks.client.rpc.mock.calls.find(([name])=>name==='append_tutor_messages');expect(append).toBeDefined();expect(append![1].p_new_messages).toEqual(expect.arrayContaining([expect.objectContaining({role:'user',inputMode:'voice'}),expect.objectContaining({role:'assistant',inputMode:'voice'})]));
  });
  it('requires a verified teaching level for typed generation', async () => {
    mocks.client.rpc.mockResolvedValue({ data: null, error: null });
    const response = await handleAiTutorChat({ request: new Request('https://example.test/chat', { method: 'POST', body: JSON.stringify({ courseId: 'course-id', message: 'Create a worksheet' }) }), env: { SUPABASE_URL: 'https://example.test', SUPABASE_SERVICE_ROLE_KEY:'test', AI_SERVICE:{}, AI_SERVICE_SECRET:'test-only-server-signing-secret-long-enough' } } as Parameters<typeof handleAiTutorChat>[0]);
    expect(response.status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('rejects invalid persona IDs before calling the provider', async () => {
    const response = await handleAiTutorChat({ request: new Request('https://example.test/chat', { method: 'POST', body: JSON.stringify({ courseId: 'course-id', message: 'Hello', facilitatorMode: '__proto__' }) }), env: { SUPABASE_URL: 'https://example.test', SUPABASE_SERVICE_ROLE_KEY:'test', AI_SERVICE:{}, AI_SERVICE_SECRET:'test-only-server-signing-secret-long-enough' } } as Parameters<typeof handleAiTutorChat>[0]);
    expect(response.status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('completes only after saving a new educator conversation', async () => {
    const stream = await generate();
    expect(stream).toContain('event: done');
    expect(stream).toContain('saved-conversation');
    expect(stream).not.toContain('event: error');
    expect(stream).toContain('"worksheetAvailable":true');
    const conversationQuery = mocks.client.from.mock.results.find(result => result.value.insert.mock.calls.length)?.value;
    const saved = conversationQuery.insert.mock.calls[0][0].messages.at(-1);
    expect(saved.worksheetVariants).toEqual([{ difficulty: 'intermediate', content: 'Generated worksheet' }]);
  });

  it('reports an insert failure instead of claiming success', async () => {
    saveResult = { data: null, error: { message: 'Foreign key violation' } };
    const stream = await generate();
    expect(stream).toContain('Generated worksheet');
    expect(stream).toContain('could not be saved');
    expect(stream).not.toContain('event: done');
    expect(mocks.increment).not.toHaveBeenCalled();
  });

  it('reports an append failure instead of claiming success', async () => {
    mocks.client.rpc.mockResolvedValue({ error: { message: 'Database unavailable' } });
    const stream = await generate('existing-conversation');
    expect(stream).toContain('could not be saved');
    expect(stream).not.toContain('event: done');
  });
  it('generates the selected count separately for each checked level', async () => {
    const stream = await generate(undefined, ['low', 'high'], 15);
    expect(stream).toContain('Beginner');
    expect(stream).toContain('Advanced');
    expect(stream).toContain('event: done');
    const requests = vi.mocked(fetch).mock.calls.map(([, init]) => JSON.parse(String(init?.body))).filter(body => body.stream);
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request.messages[0].content).toContain('GLOBAL RULES');
      expect(request.messages[0].content).toContain('ROLE: CREATE');
      expect(request.messages[0].content).not.toContain('ROLE: ADAPT');
    }
    expect(requests[0].messages.at(-1).content).toContain('exactly 15 questions at Beginner difficulty only');
    expect(requests[1].messages.at(-1).content).toContain('exactly 15 questions at Advanced difficulty only');
    expect(requests[0].max_tokens).toBeGreaterThan(2000);
  });

  it('uses the PLAN foundation in both lesson-plan passes and preserves selected settings', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({choices:[{message:{content:'A timed outline'}}]})));
    const response=await handleAiTutorChat({request:new Request('https://example.test/chat',{method:'POST',body:JSON.stringify({courseId:'course-id',conversationId:'existing',message:'Plan time management with the 12 techniques',facilitatorMode:'problem-solver',lessonPlanConfig:{templateType:'5e',duration:45,gradeLevel:'Grade 9',useTwoPass:true}})}),env:{SUPABASE_URL:'https://example.test',SUPABASE_SERVICE_ROLE_KEY:'test', AI_SERVICE:{}, AI_SERVICE_SECRET:'test-only-server-signing-secret-long-enough'}} as Parameters<typeof handleAiTutorChat>[0]);
    const stream=await response.text();
    const requests=vi.mocked(fetch).mock.calls.map(([,init])=>JSON.parse(String(init?.body)));
    expect(requests).toHaveLength(2);
    for(const request of requests){
      expect(request.messages[0].role).toBe('system');
      expect(request.messages[0].content).toContain('GLOBAL RULES');
      expect(request.messages[0].content).toContain('ROLE: PLAN');
      expect(request.messages[0].content).toContain('Teaching level: Grade 9');
      expect(request.messages[0].content).not.toContain('ROLE: SOLVE');
    }
    expect(requests[0].messages.at(-1).content).toContain('12 techniques');
    expect(requests[1].messages.at(-1).content).toContain('A timed outline');
    expect(requests[1].max_tokens).toBe(5000);
    expect(requests[0].messages[0].content).toContain('## EVALUATE');
    expect(stream).toContain('"facilitator":"organizer"');
  });
  it.each(['length','disconnect'])('does not save a two-pass plan after %s',async failure=>{
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({choices:[{finish_reason:'stop',message:{content:'Five phase outline'}}]}))
      .mockResolvedValueOnce(new Response(`data: ${JSON.stringify({choices:[{delta:{content:'## ENGAGE only'},...(failure==='length'?{finish_reason:'length'}:{})}]})}\n\n${failure==='length'?'data: [DONE]\n\n':''}`));
    const response=await handleAiTutorChat({request:new Request('https://example.test/chat',{method:'POST',body:JSON.stringify({courseId:'course-id',message:'Generate a 5E lesson plan',lessonPlanConfig:{templateType:'5e',duration:45,useTwoPass:true}})}),env:{SUPABASE_URL:'https://example.test',SUPABASE_SERVICE_ROLE_KEY:'test', AI_SERVICE:{}, AI_SERVICE_SECRET:'test-only-server-signing-secret-long-enough'}} as Parameters<typeof handleAiTutorChat>[0]);
    const stream=await response.text();
    expect(stream).toContain('event: error');expect(stream).not.toContain('event: done');
    expect(mocks.client.from.mock.results.some(result=>result.value.insert.mock.calls.length)).toBe(false);
  });
  it('keeps the ordinary learner tutor free of educator persona prompts', async()=>{
    mocks.roles=['learner'];
    const response=await handleAiTutorChat({request:new Request('https://example.test/chat',{method:'POST',body:JSON.stringify({courseId:'course-id',message:'Explain time blocking'})}),env:{SUPABASE_URL:'https://example.test',SUPABASE_SERVICE_ROLE_KEY:'test', AI_SERVICE:{}, AI_SERVICE_SECRET:'test-only-server-signing-secret-long-enough'}} as Parameters<typeof handleAiTutorChat>[0]);
    await response.text();
    const prompt=JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body)).messages[0].content;
    expect(prompt).toContain('helpful course tutor for learners');
    expect(prompt).not.toContain('GLOBAL RULES');
    expect(prompt).not.toContain('ROLE: PLAN');
  });

  it('rejects no difficulty selection without calling the provider', async () => {
    const stream = await generate(undefined, []);
    expect(stream).toContain('VALIDATION_ERROR');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not report completion when the provider truncates the material', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response('data: {"choices":[{"delta":{"content":"Partial material"},"finish_reason":"length"}]}\n\n'));
    const stream = await generate();
    expect(stream).toContain('response limit');
    expect(stream).not.toContain('event: done');
  });

  it('aborts the provider and never starts the next difficulty after client cancellation', async () => {
    let providerSignal: AbortSignal | undefined;
    vi.mocked(fetch).mockImplementation(async (_url, init) => {
      providerSignal = init?.signal as AbortSignal;
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"First questions"}}]}\n\n'));
          providerSignal!.addEventListener('abort', () => controller.error(providerSignal!.reason), { once: true });
        },
      }));
    });
    const response = await handleAiTutorChat({
      request: new Request('https://example.test/api/ai-tutor/chat', { method: 'POST', body: JSON.stringify({
        courseId: 'course', message: 'Generate', worksheetConfig: {
          templateType: 'multiple_choice', difficulty: 'low', difficultyLevels: ['low', 'high'], questionCount: 10,
        },
      }) }),
      env: { SUPABASE_URL: 'https://example.test', SUPABASE_SERVICE_ROLE_KEY:'test', AI_SERVICE:{}, AI_SERVICE_SECRET:'test-only-server-signing-secret-long-enough' },
    } as Parameters<typeof handleAiTutorChat>[0]);
    await response.body!.cancel();
    // Flush the rejected provider read and the server's cancellation handler.
    await Promise.resolve();
    await Promise.resolve();
    expect(providerSignal?.aborted).toBe(true);
    expect(fetch).toHaveBeenCalledOnce();
    expect(mocks.client.rpc).not.toHaveBeenCalled();
    expect(mocks.increment).not.toHaveBeenCalled();
  });

  it('answers educator questions without regenerating and supplies verified assignment counts', async () => {
    const original = mocks.client.from.getMockImplementation()!;
    const eq = vi.fn();
    mocks.client.from.mockImplementation((table: string) => {
      if (table !== 'ai_assignment_learners') return original(table);
      const query: Record<string, ReturnType<typeof vi.fn>> = {};
      query.select = vi.fn(() => query); query.eq = eq.mockImplementation(() => query); query.order = vi.fn(() => query);
      query.limit = vi.fn().mockResolvedValue({ data: [...Array.from({length:8},()=>({assignment_id:'saved-material',assignment:{title:'Time worksheet',generation_config:{difficultyLevels:['beginner','intermediate','advanced']}}}))], error: null });
      return query;
    });
    const stream = await generate('existing-conversation', ['medium'], 10, true);
    expect(stream).toContain('event: done');
    expect(stream).toContain('"worksheetAvailable":false');
    expect(stream).not.toContain('Intermediate -');
    const payload = vi.mocked(fetch).mock.calls.map(([, init]) => JSON.parse(String(init?.body))).find(body => body.stream);
    expect(payload.messages[0].content).toContain('"count":8');
    expect(payload.messages[0].content).toContain('Verified course assignments');
    expect(payload.messages.at(-1).content).toBe('Is that assigned to all the learners?');
    expect(eq).toHaveBeenCalledWith('assigned_by', 'educator-id');
    expect(eq).toHaveBeenCalledWith('assignment.course_id', 'course-id');
    expect(mocks.client.from).not.toHaveBeenCalledWith('ai_worksheet_sets');
    expect(mocks.increment).not.toHaveBeenCalled();
  });

  it('blocks generation without indexed evidence rather than inventing a title-based plan',async()=>{
    mocks.retrieve.mockResolvedValue([]);
    const response=await handleAiTutorChat({request:new Request('https://example.test/chat',{method:'POST',body:JSON.stringify({courseId:'course-id',message:'Generate a 15-minute lesson plan',lessonPlanConfig:{duration:15,templateType:'5e'}})}),env:{SUPABASE_URL:'https://example.test',SUPABASE_SERVICE_ROLE_KEY:'test', AI_SERVICE:{}, AI_SERVICE_SECRET:'test-only-server-signing-secret-long-enough'}} as Parameters<typeof handleAiTutorChat>[0]);
    expect(response.status).toBe(503);expect(await response.text()).toContain('COURSE_EVIDENCE_REQUIRED');expect(fetch).not.toHaveBeenCalled();
  });
  it('passes retrieved course passages to the chat model and persists source references', async () => {
    const evidence = { chunk_id: 'chunk-1', analysis_id: 'analysis-1', lesson_id: 'lesson-2', resource_id: 'resource-1', content: 'Verified lesson evidence', source_location: { name: 'Course PDF' }, similarity: .9 };
    mocks.retrieve.mockResolvedValue([evidence]);
    const response = await handleAiTutorChat({ request: new Request('https://example.test/chat', { method: 'POST', body: JSON.stringify({ courseId: 'course-id', message: 'Explain the lesson' }) }), env: { SUPABASE_URL: 'https://example.test', SUPABASE_SERVICE_ROLE_KEY:'test', AI_SERVICE:{}, AI_SERVICE_SECRET:'test-only-server-signing-secret-long-enough',  } } as Parameters<typeof handleAiTutorChat>[0]);
    const stream = await response.text();
    expect(stream).toContain('event: done');
    expect(stream).toContain('"chunkId":"chunk-1"');
    const payload = vi.mocked(fetch).mock.calls.map(([, init]) => JSON.parse(String(init?.body))).find(body => body.stream);
    expect(payload.messages[0].content).toContain('Verified lesson evidence');
    expect(payload.messages[0].content).toContain('Course PDF');
    expect(mocks.retrieve).toHaveBeenCalledWith(mocks.client, expect.objectContaining({ }), 'educator-id', 'course-id', 'Explain the lesson', undefined, 40);
    const savedQuery = mocks.client.from.mock.results.find(result => result.value.insert.mock.calls.length)?.value;
    expect(savedQuery.insert.mock.calls[0][0].messages.at(-1).citations[0].chunkId).toBe('chunk-1');
  });

  it('reuses a saved worksheet without making a new generation call', async () => {
    const original = mocks.client.from.getMockImplementation()!;
    mocks.client.rpc.mockImplementation(async (name: string) => name==='ai_worksheet_context' ? {data:{gradeLevel:'College/University'},error:null}:{error:null});
    mocks.client.from.mockImplementation((table:string)=>{
      const query:any=original(table);
      if(table==='ai_assignments')query.maybeSingle=vi.fn().mockResolvedValue({data:{id:'saved-material',content:{questions:[{id:'q1',position:1,prompt:'Saved question',options:['Plan','Delay'],difficulty:'beginner'}]},grading_rules:[{questionId:'q1',acceptedAnswers:['Plan'],rubric:'Correct'}]},error:null});
      return query;
    });
    const response=await handleAiTutorChat({request:new Request('https://example.test/chat',{method:'POST',body:JSON.stringify({courseId:'course-id',conversationId:'existing',message:'Generate a worksheet',worksheetConfig:{templateType:'multiple_choice',difficulty:'low',difficultyLevels:['low'],questionCount:5}})}),env:{SUPABASE_URL:'https://example.test',SUPABASE_SERVICE_ROLE_KEY:'test', AI_SERVICE:{}, AI_SERVICE_SECRET:'test-only-server-signing-secret-long-enough',}} as Parameters<typeof handleAiTutorChat>[0]);
    const stream=await response.text();
    expect(stream).toContain('Saved question');expect(stream).toContain('event: done');
    expect(fetch).not.toHaveBeenCalled();
    expect(mocks.increment).not.toHaveBeenCalled();
  });


  it('forces English for voice replies even when the current transcript and history use another language',async()=>{
    mocks.roles=['learner'];
    const original=mocks.client.from.getMockImplementation()!;
    mocks.client.from.mockImplementation((table:string)=>{
      const query=original(table);
      if(table==='tutor_conversations')query.maybeSingle.mockResolvedValue({data:{messages:[{id:'old',role:'assistant',content:'Þetta er fyrra svar.',timestamp:new Date().toISOString()}]},error:null});
      return query;
    });
    const response=await handleAiTutorChat({request:new Request('https://example.test/chat',{method:'POST',body:JSON.stringify({courseId:'course-id',conversationId:'existing',message:'En hún er hvað hljóðið.',inputMode:'voice'})}),env:{SUPABASE_URL:'https://example.test',SUPABASE_SERVICE_ROLE_KEY:'test', AI_SERVICE:{}, AI_SERVICE_SECRET:'test-only-server-signing-secret-long-enough'}} as Parameters<typeof handleAiTutorChat>[0]);
    expect(await response.text()).toContain('event: done');
    const payload=JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
    expect(payload.messages[0].content).toContain('Write every answer and clarification in English');
    expect(payload.messages[0].content).toContain('ask the learner in English to repeat');
    expect(payload.messages).toEqual(expect.arrayContaining([expect.objectContaining({content:'Þetta er fyrra svar.'})]));
  });
  it('does not apply the voice English constraint to normal text chat',async()=>{
    mocks.roles=['learner'];await generate(undefined,[],5,true,false);
    const payload=JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
    expect(payload.messages[0].content).not.toContain('VOICE LANGUAGE:');
  });
});
