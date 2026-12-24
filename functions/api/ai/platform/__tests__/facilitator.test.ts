import { expect, it, vi } from 'vitest';
import { facilitatorProvider } from '../facilitator';
const secret='offline-facilitator-test-signing-secret-32';
it('preserves a timeout through the teaching stream instead of hiding it as generic reconciliation failure',async()=>{
 const e=env([{type:'failed',error:{code:'DOWNSTREAM_TIMEOUT',message:'private details',requestId:'request-timeout'}}]);
 const response=await facilitatorProvider(e,'user')('facilitator.voice_chat',{messages:[{role:'user',content:'question'}],stream:true});
 await expect(response.text()).rejects.toThrow(/^DOWNSTREAM_TIMEOUT: The AI response timed out\./);
 expect(e.intelligentCore).toHaveBeenCalledTimes(1);
});
function env(events: unknown[]){const intelligentCore=vi.fn(async(..._args:any[])=>new Response(new ReadableStream({start(c){const enc=new TextEncoder();for(const event of events){const text=`data: ${JSON.stringify(event)}\n\n`;c.enqueue(enc.encode(text.slice(0,7)));c.enqueue(enc.encode(text.slice(7)));}c.close();}}),{headers:{'Content-Type':'text/event-stream'}}));return {AI_SERVICE_SECRET:secret,AI_SERVICE:{intelligentCore} as never,intelligentCore};}
it('preserves teaching deltas and requires explicit successful completion',async()=>{
 const e=env([{type:'started'},{type:'delta',text:'A grounded answer.'},{type:'completed'}]);
 const response=await facilitatorProvider(e,'user')('facilitator.chat',{messages:[{role:'user',content:'question'}],stream:true,max_tokens:1600});
 const text=await response.text();expect(text).toContain('A grounded answer.');expect(text).toContain('[DONE]');
 expect(e.intelligentCore.mock.calls[0][0]).toMatchObject({action:'facilitator.chat',input:{generation:{maxOutputTokens:1600}}});
});
it.each([{events:[{type:'delta',text:'partial'}]},{events:[{type:'failed',error:{message:'private'}}]}])('does not treat incomplete/failed streams as success',async ({events})=>{
 const e=env(events);const response=await facilitatorProvider(e,'user')('facilitator.chat',{messages:[{role:'user',content:'question'}],stream:true});
 await expect(response.text()).rejects.toThrow();expect(e.intelligentCore).toHaveBeenCalledTimes(1);
});
it('keeps one group identity and separate operation IDs for repeated worksheet steps',async()=>{
 const intelligentCore=vi.fn(async(..._args:any[])=>Response.json({data:{executionId:'e',text:'outline'}}));const call=facilitatorProvider({AI_SERVICE_SECRET:secret,AI_SERVICE:{intelligentCore} as never},'user');
 await call('facilitator.material_outline',{messages:[{role:'user',content:'one'}]});await call('facilitator.material_outline',{messages:[{role:'user',content:'two'}]});
 const [a,b]=intelligentCore.mock.calls.map(c=>c[0]);expect(a.operationId).not.toBe(b.operationId);expect(a.input.sessionId).toBe(b.input.sessionId);
});

it('exposes only explicit model-output limits as continuation signals',async()=>{
 const e=env([{type:'delta',text:'partial formula'},{type:'failed',error:{code:'PARTIAL_MODEL_OUTPUT',message:'MODEL_OUTPUT_LIMIT'}}]);
 const response=await facilitatorProvider(e,'user')('facilitator.chat',{messages:[{role:'user',content:'question'}],stream:true});
 const text=await response.text();expect(text).toContain('partial formula');expect(text).toContain('"finish_reason":"length"');
});

it('preserves safe Gateway diagnostics and the request ID without retrying',async()=>{
 const e=env([{type:'failed',error:{code:'INVALID_MODEL_OUTPUT',message:'OpenRouter rejected the request (401)',requestId:'request-123'}}]);
 const response=await facilitatorProvider(e,'user')('facilitator.chat',{messages:[{role:'user',content:'question'}],stream:true});
 await expect(response.text()).rejects.toThrow('OpenRouter rejected the request (401) (request request-123)');
 expect(e.intelligentCore).toHaveBeenCalledTimes(1);
});

it('does not expose arbitrary upstream errors or unsafe request identifiers',async()=>{
 const e=env([{type:'failed',error:{message:'private provider response',requestId:'secret\nvalue'}}]);
 const response=await facilitatorProvider(e,'user')('facilitator.chat',{messages:[{role:'user',content:'question'}],stream:true});
 await expect(response.text()).rejects.toThrow(/^AI execution failed; reconcile before retrying$/);
});

it('preserves a safe wallet-denial message for the Facilitator stream',async()=>{
 const e=env([{type:'failed',error:{code:'AI_CREDITS_EXHAUSTED',message:'private balance details'}}]);
 const response=await facilitatorProvider(e,'user')('facilitator.chat',{messages:[{role:'user',content:'hi'}],stream:true});
 await expect(response.text()).rejects.toThrow('AI credits are exhausted');
});
