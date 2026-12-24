import { z } from 'zod';
import { CoreOutputSchema } from '@rareminds-eym/ai-protocol';
import { prepareCoreRequest } from '../lib/core-request';
import { getAiWorker,type AiServiceEnv } from '../lib/aiBinding';

/** Only the voice Facilitator invokes this signed, user-funded embedding action. */
export async function voiceEmbedding(env:AiServiceEnv & {AI_SERVICE_SECRET?:string},userId:string,text:string) {
  if(!env.AI_SERVICE_SECRET)throw new Error('AI assertion configuration unavailable');
  const operationId=crypto.randomUUID();
  const request=await prepareCoreRequest(env.AI_SERVICE_SECRET,{requestId:crypto.randomUUID(),operationId,
    actor:{actorId:userId,product:'skillpassport'},action:'facilitator.voice_embedding',actionVersion:'1',mode:'response',
    input:{sessionId:operationId,prompt:{id:'skillpassport.facilitator.voice_embedding',version:'1',system:'Embed the authorized voice question for semantic retrieval.'},
      message:text,history:[],evidence:[],outputSchemaId:'embedding/1'}},['career_ai']);
  let response:Response;
  try{response=await getAiWorker(env).intelligentCore(request);}catch{throw new Error('EMBEDDING_EXECUTION_PENDING: Verify the previous embedding before retrying');}
  const body=await response.json() as {data?:unknown;error?:{code?:string}};
  if(!response.ok)throw new Error(`${body.error?.code??'DEPENDENCY_UNAVAILABLE'}: Voice embedding unavailable`);
  if((body.data as {duplicate?:boolean})?.duplicate)throw new Error('EMBEDDING_EXECUTION_PENDING: Verify the previous embedding before retrying');
  const result=CoreOutputSchema.parse(body.data);
  return z.object({model:z.string(),dimensions:z.literal(1536),embedding:z.array(z.number().finite()).length(1536)}).strict().parse(result.structured);
}
