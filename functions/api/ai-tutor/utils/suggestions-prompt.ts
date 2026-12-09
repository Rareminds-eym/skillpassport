/** Platform-owned business prompt; the Intelligent Core contains no lesson rules. */
export function suggestionsPrompt(input: { lessonTitle: string; moduleTitle: string; lessonContent: string }): string {
  return `Based on the following lesson, generate 3-5 helpful questions that a learner might want to ask to better understand the material.

## Lesson: ${input.lessonTitle}
## Module: ${input.moduleTitle}

### Content:
${input.lessonContent || 'No content available'}

Generate questions that:
1. Help clarify key concepts from the lesson
2. Explore practical applications of the material
3. Connect this lesson to broader course themes
4. Address common points of confusion

Return ONLY a JSON array of question strings, like:
["Question 1?", "Question 2?", "Question 3?"]`;
}
