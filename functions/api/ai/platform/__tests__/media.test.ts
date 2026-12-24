import { expect, it, vi } from 'vitest';
import { callCoreMedia, audioBase64 } from '../media';
const secret='offline-media-client-signing-secret-32-characters';
it('passes only bounded speech data and signed identity through the core binding',async()=>{
 const intelligentCore=vi.fn(async(..._args:any[])=>Response.json({data:{executionId:'e',text:'Question'}}));
 const env={AI_SERVICE_SECRET:secret,AI_SERVICE:{intelligentCore} as never};const operationId=crypto.randomUUID();
 await callCoreMedia(env,'owner',{kind:'transcribe',audio:audioBase64(new Uint8Array([1,2,3])),mimeType:'audio/webm'},operationId);
 const request=intelligentCore.mock.calls[0][0];expect(request).toMatchObject({actor:{actorId:'owner'},operationId,action:'facilitator.transcribe',input:{sessionId:operationId,media:{kind:'transcribe'}}});
 expect(request.executionAssertion).not.toBe('preparing');expect(JSON.stringify(request)).not.toContain(secret);
});
it('keeps an uncertain response pending and does not redispatch audio',async()=>{
 const intelligentCore=vi.fn(async()=>Response.json({data:{duplicate:true,executionId:'e'}}));
 await expect(callCoreMedia({AI_SERVICE_SECRET:secret,AI_SERVICE:{intelligentCore} as never},'owner',{kind:'speak',text:'Saved reply'})).rejects.toThrow('EXECUTION_PENDING');
 expect(intelligentCore).toHaveBeenCalledTimes(1);
});

it('labels RPC disconnects safely without replaying a possibly dispatched call',async()=>{
 const intelligentCore=vi.fn(async()=>{throw new Error('private connection internals');});
 await expect(callCoreMedia({AI_SERVICE_SECRET:secret,AI_SERVICE:{intelligentCore} as never},'owner',{kind:'speak',text:'Saved reply'}))
  .rejects.toThrow('VOICE_EXECUTION_UNAVAILABLE');
 expect(intelligentCore).toHaveBeenCalledOnce();
});
