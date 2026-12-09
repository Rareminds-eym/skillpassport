import type { TutorChatInput, EducatorMaterialInput } from '@rareminds-eym/ai-protocol';
import type { PlatformInference } from './inference';
import { buildTutorChatMessages, getTutorConversationPhase } from './prompts/tutor-chat-v1';
import { buildWorksheetPrompt } from './prompts/worksheet-prompts-v1';
import { buildLessonPlanPrompt } from './prompts/lesson-plan-prompts-v1';

export function tutorChat(inference: PlatformInference, input: TutorChatInput): Promise<Response> {
  if (input.userRole.toLowerCase().includes('educator')) throw new Error('INVALID_INPUT: Tutor chat is not available for educator roles');
  const phase = getTutorConversationPhase(input.history.length);
  return inference.stream(`tutor.chat.${phase}`, buildTutorChatMessages({ ...input, phase }));
}
export async function generateMaterial(inference: PlatformInference, input: EducatorMaterialInput): Promise<Response> {
  if (!input.userRole.toLowerCase().includes('educator')) throw new Error('INVALID_INPUT: Material generation is only available for educator roles');
  if (input.lessonPlanConfig?.useTwoPass) {
    const outline = await inference.complete('material.outline', [{ role: 'user', content: buildLessonPlanPrompt(input.lessonPlanConfig, input.course, true) }]);
    return inference.stream('material.final', [{ role: 'user', content: buildLessonPlanPrompt(input.lessonPlanConfig, input.course, true, outline) }]);
  }
  const system = input.lessonPlanConfig ? buildLessonPlanPrompt(input.lessonPlanConfig, input.course)
    : input.worksheetConfig ? buildWorksheetPrompt(input.worksheetConfig, input.course) : null;
  if (!system) throw new Error('INVALID_INPUT: Worksheet or lesson-plan configuration is required');
  const phase = getTutorConversationPhase(input.messageCount);
  return inference.stream(`material.generate.${phase}`, [{ role: 'system', content: system }, ...input.history.slice(-6), { role: 'user', content: input.message }]);
}
