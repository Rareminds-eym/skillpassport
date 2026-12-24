import {expect,it,vi} from 'vitest';
import {voiceEmbedding} from '../embedding';
const secret='offline-voice-embedding-assertion-secret-32-characters';
it('signs a voice-only embedding action under the authenticated actor',async()=>{
 const intelligentCore=vi.fn(async(_input:unknown)=>Response.json({data:{executionId:'e',text:'',structured:{model:'google/gemini-embedding-2-preview',dimensions:1536,embedding:Array(1536).fill(0.1)}}}));
 await voiceEmbedding({AI_SERVICE_SECRET:secret,AI_SERVICE:{intelligentCore} as never},'actor','voice question');
 expect(intelligentCore.mock.calls[0][0]).toMatchObject({action:'facilitator.voice_embedding',actor:{actorId:'actor'},input:{message:'voice question',outputSchemaId:'embedding/1'}});
});
it('does not retry a lost acknowledgement or fall back to an unbilled embedding',async()=>{
 const intelligentCore=vi.fn(async()=>{throw new Error('private RPC error');});
 await expect(voiceEmbedding({AI_SERVICE_SECRET:secret,AI_SERVICE:{intelligentCore} as never},'actor','question')).rejects.toThrow('EMBEDDING_EXECUTION_PENDING');
 expect(intelligentCore).toHaveBeenCalledOnce();
});
