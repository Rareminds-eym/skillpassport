import { describe, it, expect, vi } from 'vitest';
import { runSummarizeVideo } from '../video';
import { CoreExecutionPendingError } from '../inference';
const input = { transcript: 'A lesson about fractions.', segments: [], enableQuiz: true, enableFlashcards: true };
describe('platform-owned video enrichment', () => {
  it('runs the summary before optional outputs and preserves their inputs', async () => {
    const actions: string[] = [];
    const inference = { complete: vi.fn(async (action: string) => { actions.push(action); return action === 'video.summary' ? JSON.stringify({ summary: 'Useful summary', keyPoints: ['Fractions'], topics: ['Math'] }) : '{}'; }), stream: vi.fn() };
    expect(await runSummarizeVideo(inference, input)).toMatchObject({ summary: 'Useful summary', keyPoints: ['Fractions'], quotes: [], quiz: [], flashcards: [] });
    expect(actions).toEqual(['video.summary', 'video.quotes', 'video.quiz', 'video.flashcards']);
    expect(JSON.stringify(inference.complete.mock.calls)).toContain('Useful summary');
  });
  it('does not call disabled quiz or flashcard actions', async () => {
    const inference = { complete: vi.fn(async () => '{}'), stream: vi.fn() };
    await runSummarizeVideo(inference, { ...input, enableQuiz: false, enableFlashcards: false });
    expect(inference.complete).toHaveBeenCalledTimes(2);
  });
  it('preserves existing empty-result degradation for invalid optional output', async () => {
    const inference = { complete: vi.fn(async () => '{invalid'), stream: vi.fn() };
    expect(await runSummarizeVideo(inference, input)).toEqual({ summary: '', keyPoints: [], topics: [], chapters: [], quotes: [], quiz: [], flashcards: [] });
  });
  it('preserves existing per-component transport failure handling', async () => {
    const inference = { complete: vi.fn(async () => { throw new Error('unavailable'); }), stream: vi.fn() };
    expect((await runSummarizeVideo(inference, input)).summary).toBe('');
  });
});

it('does not mark an uncertain summary as successful or launch dependent generations', async () => {
  const inference = { complete: vi.fn(async () => { throw new CoreExecutionPendingError('existing-operation'); }), stream: vi.fn() };
  await expect(runSummarizeVideo(inference, input)).rejects.toMatchObject({ name: 'CoreExecutionPendingError' });
  expect(inference.complete).toHaveBeenCalledTimes(1);
});
