import { describe, expect, it, vi } from 'vitest';
import { callAiEmbedding } from '../embeddingBinding';
const model = 'google/gemini-embedding-2-preview';
const vector = () => Array(1536).fill(0.1);
const result = () => ({ embedding: vector(), model, dimensions: 1536, task_type: 'RETRIEVAL_QUERY' });
describe('generic AI Worker embedding binding', () => {
  it('uses the generic RPC and preserves the retrieval task and vector', async () => {
    const embedText = vi.fn(async () => result());
    expect(await callAiEmbedding('Authorized college profile', { AI_EMBEDDING_SERVICE: { embedText } })).toEqual(vector());
    expect(embedText).toHaveBeenCalledWith('Authorized college profile', 'RETRIEVAL_QUERY');
    expect(embedText).toHaveBeenCalledTimes(1);
  });
  it('preserves the existing input bound', async () => {
    const embedText = vi.fn(async () => result());
    await callAiEmbedding('x'.repeat(11000), { AI_EMBEDDING_SERVICE: { embedText } });
    expect(embedText).toHaveBeenCalledWith('x'.repeat(10000), 'RETRIEVAL_QUERY');
    await expect(callAiEmbedding('short', { AI_EMBEDDING_SERVICE: { embedText } })).rejects.toThrow('Text too short');
    expect(embedText).toHaveBeenCalledTimes(1);
  });
  it('fails when the new binding is missing rather than using an old binding', async () => {
    const old = vi.fn();
    await expect(callAiEmbedding('Authorized college profile', { EMBEDDING_SERVICE: { embedText: old } } as any)).rejects.toThrow('AI_EMBEDDING_SERVICE');
    expect(old).not.toHaveBeenCalled();
  });
  it.each([
    { model: 'another-model' }, { dimensions: 768 }, { embedding: [1, 2] },
    { embedding: Array(1536).fill(0) }, { embedding: Array(1536).fill(NaN) },
  ])('rejects incompatible vectors or metadata: %o', async change => {
    await expect(callAiEmbedding('Authorized college profile', { AI_EMBEDDING_SERVICE: { embedText: async () => ({ ...result(), ...change }) } })).rejects.toThrow();
  });
  it('does not retry provider failures', async () => {
    const embedText = vi.fn(async () => { throw new Error('Provider unavailable'); });
    await expect(callAiEmbedding('Authorized college profile', { AI_EMBEDDING_SERVICE: { embedText } })).rejects.toThrow('Provider unavailable');
    expect(embedText).toHaveBeenCalledTimes(1);
  });
});
