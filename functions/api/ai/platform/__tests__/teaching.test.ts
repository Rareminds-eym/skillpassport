import { describe, it, expect, vi } from 'vitest';
import { tutorChat, generateMaterial } from '../teaching';
import type { ChatMessage } from '../inference';
import type { TutorChatInput, EducatorMaterialInput } from '@rareminds-eym/ai-protocol';
function setup() { return { complete: vi.fn(async (_action: string, _messages: ChatMessage[]) => 'Approved outline'), stream: vi.fn(async (_action: string, _messages: ChatMessage[]) => new Response('stream')) }; }
const base = { conversationId: '123e4567-e89b-12d3-a456-426614174000', message: 'Help me', history: [], userRole: 'learner', course: { courseTitle: 'Fractions', courseDescription: 'Learn fractions', modules: [], availableResources: [] } } as unknown as TutorChatInput;
const material = (extra: Partial<EducatorMaterialInput> = {}) => ({ ...base, userRole: 'educator', messageCount: 0,
  worksheetConfig: { topic: 'Fractions', templateType: 'comprehensive', difficulty: 'medium', questionCount: 5 }, ...extra }) as EducatorMaterialInput;
describe('platform-owned teaching decisions', () => {
  it.each([[0, 'opening'], [2, 'exploring'], [6, 'deep_dive']])('selects the bounded phase for %s persisted messages', async (count, phase) => {
    const inference = setup(); const history = Array.from({ length: Number(count) }, () => ({ role: 'user' as const, content: 'prior' }));
    await tutorChat(inference, { ...base, history });
    expect(inference.stream.mock.calls[0]?.[0]).toBe(`tutor.chat.${phase}`);
  });
  it('rejects educator use of learner tutoring before inference', () => {
    const inference = setup(); expect(() => tutorChat(inference, { ...base, userRole: 'educator' })).toThrow('INVALID_INPUT');
    expect(inference.stream).not.toHaveBeenCalled();
  });
  it('rejects learner use of educator generation before inference', async () => {
    const inference = setup(); await expect(generateMaterial(inference, material({ userRole: 'learner' }))).rejects.toThrow('INVALID_INPUT');
    expect(inference.stream).not.toHaveBeenCalled();
  });
  it('requires explicit generation configuration', async () => {
    await expect(generateMaterial(setup(), material({ worksheetConfig: undefined }))).rejects.toThrow('configuration');
  });
  it('streams a single-pass worksheet without an outline model call', async () => {
    const inference = setup(); await generateMaterial(inference, material());
    expect(inference.complete).not.toHaveBeenCalled(); expect(inference.stream).toHaveBeenCalledTimes(1);
  });
  it('grounds a two-pass final in the outline and does not expose the outline as an answer', async () => {
    const inference = setup(); await generateMaterial(inference, material({ lessonPlanConfig: { useTwoPass: true, templateType: 'standard', duration: 45 } as never }));
    expect(inference.complete.mock.calls[0]?.[0]).toBe('material.outline');
    expect(inference.stream.mock.calls[0]?.[0]).toBe('material.final');
    expect(JSON.stringify(inference.stream.mock.calls)).toContain('Approved outline');
  });
  it('never launches a final generation after outline failure', async () => {
    const inference = setup(); inference.complete.mockRejectedValue(new Error('unavailable'));
    await expect(generateMaterial(inference, material({ lessonPlanConfig: { useTwoPass: true } as never }))).rejects.toThrow('unavailable');
    expect(inference.stream).not.toHaveBeenCalled();
  });
});

describe('retained generation template catalogue', () => {
  it.each(['comprehensive', 'multiple_choice', 'short_answer', 'fill_in_blank', 'true_false', 'problem_solving'])('builds %s worksheets through the platform prompt boundary', async templateType => {
    const inference = setup(); await generateMaterial(inference, material({ worksheetConfig: { templateType, topic: 'Fractions', difficulty: 'medium', questionCount: 5 } as never }));
    expect(inference.stream).toHaveBeenCalledTimes(1); expect(JSON.stringify(inference.stream.mock.calls)).toContain('Fractions');
  });
  it.each(['standard', 'udl', '5e', 'project_based'])('builds %s lesson plans without changing the model execution entrypoint', async templateType => {
    const inference = setup(); await generateMaterial(inference, material({ lessonPlanConfig: { templateType, duration: 45, subject: 'Math' } as never }));
    expect(inference.stream.mock.calls[0]![0]).toBe('material.generate.opening');
    expect(JSON.stringify(inference.stream.mock.calls)).toContain('Fractions');
  });
});
