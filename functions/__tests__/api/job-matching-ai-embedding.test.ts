import { expect, it, vi } from 'vitest';
import { callJobMatchingEmbedding } from '../../api/career/utils/job-matching-embedding';
import { refreshJobMatchingIndex } from '../../api/career/utils/job-matching-index';

const model = 'google/gemini-embedding-2-preview';
const embedding = Array(1536).fill(0.1);
const output = { model, embedding, dimensions: 1536, task_type: 'RETRIEVAL_DOCUMENT' };

it('routes learner matching text to AI Worker while preserving the document task', async () => {
  const embedText = vi.fn(async () => output);
  const legacy = vi.fn();
  const env = { MATCHING_EMBEDDING_MODEL: model, AI_EMBEDDING_SERVICE: { embedText }, EMBEDDING_SERVICE: { embedText: legacy } };
  expect(await callJobMatchingEmbedding('Approved learner career profile', env)).toEqual(embedding);
  expect(embedText).toHaveBeenCalledExactlyOnceWith('Approved learner career profile', 'RETRIEVAL_DOCUMENT');
  expect(legacy).not.toHaveBeenCalled();
});

it('does not fall back to the standalone Worker when AI Worker is absent', async () => {
  const legacy = vi.fn();
  await expect(callJobMatchingEmbedding('Approved learner career profile', { EMBEDDING_SERVICE: { embedText: legacy } } as any)).rejects.toThrow('AI_EMBEDDING_SERVICE');
  expect(legacy).not.toHaveBeenCalled();
});

it.each([{ model: 'other' }, { dimensions: 768 }, { embedding: [1, 2] }])('rejects incompatible AI vectors before job publication: %o', async change => {
  const rpc = vi.fn(async () => ({ data: [{ id: 'job', input_text: 'Current approved job description', input_hash: 'hash' }], error: null }));
  await expect(refreshJobMatchingIndex({ rpc } as any, { AI_EMBEDDING_SERVICE: { embedText: async () => ({ ...output, ...change }) } }, model)).rejects.toThrow();
  expect(rpc.mock.calls).toHaveLength(1);
});

it('publishes AI Worker job vectors with the original model and source hash', async () => {
  const embedText = vi.fn(async () => output);
  const rpc = vi.fn(async (name: string) => name === 'get_job_matching_index_batch'
    ? { data: [{ id: 'job', input_text: 'Current approved job description', input_hash: 'hash' }], error: null }
    : { data: true, error: null });
  await refreshJobMatchingIndex({ rpc } as any, { MATCHING_EMBEDDING_MODEL: model, AI_EMBEDDING_SERVICE: { embedText } }, model);
  expect(embedText).toHaveBeenCalledExactlyOnceWith('Current approved job description', 'RETRIEVAL_DOCUMENT');
  expect(rpc).toHaveBeenLastCalledWith('publish_job_matching_vector', { p_id: 'job', p_model: model, p_input_hash: 'hash', p_embedding: embedding });
});

it('does not publish or dispatch to a legacy provider after an AI Worker failure', async () => {
  const embedText = vi.fn(async () => { throw new Error('PROVIDER_ERROR: unavailable'); });
  const legacy = vi.fn();
  const rpc = vi.fn(async () => ({ data: [{ id: 'job', input_text: 'Current approved job description', input_hash: 'hash' }], error: null }));
  await expect(refreshJobMatchingIndex({ rpc } as any, { AI_EMBEDDING_SERVICE: { embedText }, EMBEDDING_SERVICE: { embedText: legacy } }, model)).rejects.toThrow('PROVIDER_ERROR');
  expect(embedText).toHaveBeenCalledOnce();
  expect(legacy).not.toHaveBeenCalled();
  expect(rpc).toHaveBeenCalledOnce();
});
