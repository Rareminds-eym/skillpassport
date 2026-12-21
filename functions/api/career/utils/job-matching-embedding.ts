import { callAiEmbedding, type AiEmbeddingEnv } from '../../ai/lib/embeddingBinding';
import { EMBEDDING_TASK_TYPES } from '../../embedding/config/constants';

/** Preserve the existing matching vector space and document task for both sides.
 * Infrastructure is platform-funded; access and vector publication stay in the app.
 */
export function callJobMatchingEmbedding(text: string, env: AiEmbeddingEnv): Promise<number[]> {
  return callAiEmbedding(text, env, EMBEDDING_TASK_TYPES.RETRIEVAL_DOCUMENT);
}
