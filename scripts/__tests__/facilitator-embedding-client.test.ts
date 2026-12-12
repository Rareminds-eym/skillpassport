// @vitest-environment node
import {expect,it,vi} from 'vitest';
import {aiWorkerEmbeddingService} from '../lib/facilitator-embedding-client';
import {COURSE_EMBEDDING_MODEL as model} from '../../functions/api/ai-tutor/utils/course-index';

it('routes indexing batches to AI Worker without provider credentials',async()=>{
  const fetcher=vi.fn(async(url,init)=>{
    expect(url).toBe('http://127.0.0.1:9025/embeddings/batch-text');
    expect(init?.redirect).toBe('manual');
    expect(init?.headers).toMatchObject({'X-Internal-Api-Key':'internal-test'});
    expect(JSON.parse(String(init?.body))).toEqual({input:['one','two']});
    return Response.json({success:true,model,dimensions:1536,embeddings:[0,1].map(index=>({index,dimensions:1536,embedding:Array(1536).fill(.1)}))});
  });
  expect((await aiWorkerEmbeddingService('http://127.0.0.1:9025','internal-test',fetcher).embedTexts!(['one','two'])).embeddings).toHaveLength(2);
});
it('validates single vectors and preserves document task type',async()=>{
  const fetcher=vi.fn(async(url,init)=>{
    expect(url).toBe('https://worker.example/embeddings/text');
    expect(JSON.parse(String(init?.body))).toEqual({input:'text',task_type:'RETRIEVAL_DOCUMENT'});
    return Response.json({success:true,model,dimensions:1536,embedding:[1]});
  });
  await expect(aiWorkerEmbeddingService('https://worker.example','test',fetcher).embedText('text')).rejects.toThrow('Incompatible');
});
it('rejects unsafe endpoints and never automatically retries failed provider work',async()=>{
  for(const url of ['http://external.example','https://user:pass@worker.example','https://worker.example/path'])expect(()=>aiWorkerEmbeddingService(url,'test')).toThrow();
  const fetcher=vi.fn(async()=>new Response(null,{status:502}));
  await expect(aiWorkerEmbeddingService('https://worker.example','test',fetcher).embedText('text')).rejects.toThrow('502');
  expect(fetcher).toHaveBeenCalledOnce();
});
