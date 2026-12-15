import type { EmbedTextResult } from '../../embedding/lib/embeddingBinding';
import { EMBEDDING_CONFIG, EMBEDDING_TASK_TYPES } from '../../embedding/config/constants';
import { validateEmbeddingVector } from '../../embedding/services/embeddingValidation';

export interface AiEmbeddingEnv {
  AI_EMBEDDING_SERVICE?: { embedText(input: unknown, taskType?: string): Promise<EmbedTextResult> };
  MATCHING_EMBEDDING_MODEL?: string;
}

/** Generic platform-funded embedding RPC. No user-wallet admission or legacy fallback. */
export async function callAiEmbedding(text: string, env: AiEmbeddingEnv, taskType: string = EMBEDDING_TASK_TYPES.RETRIEVAL_QUERY): Promise<number[]> {
  if (!text || text.trim().length < EMBEDDING_CONFIG.MIN_TEXT_LENGTH) throw new Error('INVALID_INPUT: Text too short for embedding');
  const service = env.AI_EMBEDDING_SERVICE;
  if (!service) throw new Error('DEPENDENCY_UNAVAILABLE: AI_EMBEDDING_SERVICE is not configured');
  const result = await service.embedText(text.slice(0, EMBEDDING_CONFIG.MAX_TEXT_LENGTH), taskType);
  validateEmbeddingVector(result?.embedding);
  if (result.dimensions !== EMBEDDING_CONFIG.EXPECTED_DIMENSIONS || result.model !== (env.MATCHING_EMBEDDING_MODEL ?? EMBEDDING_CONFIG.EMBEDDING_SPACES.legacy.model)) {
    throw new Error('INVALID_MODEL_OUTPUT: Embedding model or dimensions do not match the existing vector space');
  }
  return result.embedding;
}
