import {validateCourseEmbedding,type CourseEmbeddingService} from '../../functions/api/ai-tutor/utils/course-index';

/** CLI transport only. Provider credentials and inference stay in the AI Worker. */
export function aiWorkerEmbeddingService(origin:string,key:string,fetcher:typeof fetch=fetch):CourseEmbeddingService {
  const url=new URL(origin);
  if(url.username||url.password||url.search||url.hash||url.pathname!=='/'||
    (url.protocol!=='https:' && !(url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))) throw new Error('AI_WORKER_URL must be an HTTPS origin or local HTTP origin');
  if(!key)throw new Error('Missing EMBEDDING_API_KEY for AI Worker');
  const request=async(path:string,body:unknown)=>{
    const response=await fetcher(url.origin+path,{method:'POST',redirect:'manual',
      headers:{'Content-Type':'application/json','X-Internal-Api-Key':key},body:JSON.stringify(body),signal:AbortSignal.timeout(60000)});
    if(!response.ok){await response.body?.cancel();throw new Error(`AI Worker embedding request failed (${response.status}); do not retry uncertain provider work automatically`);}
    const value=await response.json();
    if(value?.success!==true)throw new Error('Invalid AI Worker embedding response');
    return value;
  };
  return {
    async embedText(input,task='RETRIEVAL_DOCUMENT'){
      if(typeof input!=='string')throw new Error('Expected one text chunk');
      const result=await request('/embeddings/text',{input,task_type:task});
      validateCourseEmbedding(result);
      return {embedding:result.embedding,model:result.model,dimensions:result.dimensions};
    },
    async embedTexts(input){
      if(input.length<1||input.length>20||input.some(text=>!text.trim()||text.length>6000))throw new Error('Invalid chunk batch');
      const result=await request('/embeddings/batch-text',{input});
      if(!Array.isArray(result.embeddings)||result.embeddings.length!==input.length)throw new Error('Invalid embedding batch count');
      for(const [index,item] of result.embeddings.entries()){
        if(item.index!==index)throw new Error('Invalid embedding batch order');
        validateCourseEmbedding({...item,model:result.model});
      }
      return {embeddings:result.embeddings,model:result.model,dimensions:result.dimensions};
    },
  };
}
