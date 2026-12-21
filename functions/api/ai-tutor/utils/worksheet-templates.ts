/**
 * Worksheet Template Prompt Builders
 * 
 * Each template type has its own prompt builder function that generates
 * AI prompts tailored to that specific worksheet format.
 */

import type { WorksheetConfig, WorksheetTemplateType, DifficultyLevel } from '../types/worksheet';
import type { CourseContext } from './course-context';
import { formatCourseContextForPrompt } from './course-context';

// ==================== DIFFICULTY INSTRUCTIONS ====================

/**
 * Get difficulty-specific instructions for the AI
 */
function getDifficultyInstructions(difficulty: DifficultyLevel): string {
  const instructions: Record<DifficultyLevel, string> = {
    low: `
- Use simple, clear language
- Focus on basic concepts and fundamental understanding
- Avoid complex terminology
- Keep questions straightforward and concrete
- Include examples to illustrate concepts`,
    
    medium: `
- Use clear academic language
- Include subject-specific terminology with context
- Require moderate analytical thinking
- Balance recall with application questions
- Encourage critical thinking at an intermediate level`,
    
    high: `
- Use advanced academic language
- Include complex subject-specific terminology
- Require deep analytical and critical thinking
- Challenge students with multi-step reasoning
- Include questions that require synthesis and evaluation`,
  };
  
  return instructions[difficulty];
}

// ==================== TEMPLATE PROMPT BUILDERS ====================

/**
 * Comprehensive worksheet template (mixed question types)
 */
function buildComprehensivePrompt(config: WorksheetConfig, context: CourseContext): string {
  const courseContextStr = formatCourseContextForPrompt(context);
  const difficultyInstructions = getDifficultyInstructions(config.difficulty);
  
  return `Create a comprehensive worksheet for "${context.courseTitle}".

${courseContextStr}

Think through your approach:
- Review the course material and identify key concepts
- Create ${config.questionCount} questions mixing multiple choice, short answer, and application
- Adjust complexity for ${config.difficulty} difficulty level
${difficultyInstructions}
- ${config.includeAnswerKey ? 'Prepare answers with explanations' : 'Focus on clear questions'}

Now create:

Title: [Engaging title]
Learning Objective: [What students will master]
Instructions: [Clear guidance for students]

Questions:
[${config.questionCount} varied questions testing different skills]

${config.includeAnswerKey ? 'Answer Key:\n[One numbered entry per question, in the exact shape: <number>. (<marks> marks) | Answer: <accepted answer or complete sample answer> | Explanation: <correct-answer explanation or, for descriptive questions, the key points a correct answer must include>]' : '**IMPORTANT: Do NOT include answers, solutions, or any indication of correct responses in the student questions. The private answer section must still contain one numbered entry per question in the exact shape below, clearly separated from the student questions: <number>. (<marks> marks) | Answer: <accepted answer or complete sample answer> | Explanation: <why this is correct / key points required>**'}
${config.includeRubric ? 'Grading Rubric:\n[Point distribution and criteria]' : ''}
${config.includeExtension ? 'Extension Activity:\n[Challenge for advanced students]' : ''}`;
}

/**
 * Multiple choice template
 */
function buildMultipleChoicePrompt(config: WorksheetConfig, context: CourseContext): string {
  const courseContextStr = formatCourseContextForPrompt(context);
  const difficultyInstructions = getDifficultyInstructions(config.difficulty);
  
  return `Create a multiple-choice quiz for "${context.courseTitle}".

${courseContextStr}

Think through each question:
- Identify a key concept to test
- Write a clear question
- Create one correct answer
- Add three plausible but incorrect options
${difficultyInstructions}

Create ${config.questionCount} questions:

Title: [Engaging quiz title]
Learning Objective: [What this assesses]
Instructions: Choose the best answer.

Questions:
${config.includeAnswerKey ? `[${config.questionCount} questions with options A, B, C, D - NEVER mark or indicate the correct answer in the student questions]` : `[${config.questionCount} questions with options A, B, C, D - DO NOT indicate which answer is correct in the student questions, DO NOT write "Correct Answer:", DO NOT mark the right answer in any way]`}

${config.includeAnswerKey ? `Answer Key:
[One numbered entry per question in a separate private section, exact shape: <number>. (<marks> marks) | Answer: <exact correct option text, copied word-for-word> | Explanation: <why this option is correct>. Never give only the option letter.]` : '**IMPORTANT: Do NOT include answers in the student questions. The private answer section must still contain one numbered entry per question in the exact shape below: <number>. (<marks> marks) | Answer: <exact correct option text, copied word-for-word> | Explanation: <why this option is correct>**'}`;
}

/**
 * Short answer template
 */
function buildShortAnswerPrompt(config: WorksheetConfig, context: CourseContext): string {
  const courseContextStr = formatCourseContextForPrompt(context);
  const difficultyInstructions = getDifficultyInstructions(config.difficulty);
  
  return `Create short answer questions for "${context.courseTitle}".

${courseContextStr}

For each question, think:
- What concept needs deeper understanding?
- How can I ask for explanation, not just facts?
- What would a good 2-4 sentence answer include?
${difficultyInstructions}

Create ${config.questionCount} questions:

Title: [Engaging title]
Learning Objective: [Understanding being assessed]
Instructions: Answer each question in 2-4 complete sentences.

Questions:
[${config.questionCount} questions requiring explanation or analysis]

${config.includeRubric ? 'Grading Rubric:\n[Point values and what makes a complete answer]' : ''}
${config.includeAnswerKey ? 'Sample Answers:\n[One numbered entry per question in a separate private section, exact shape: <number>. (<marks> marks) | Answer: <complete sample answer> | Explanation: <key points a correct answer must include>]' : '**IMPORTANT: Do NOT include answers in the student questions. The private answer section must still contain one numbered entry per question in the exact shape below: <number>. (<marks> marks) | Answer: <complete sample answer> | Explanation: <key points a correct answer must include>**'}`;
}

/**
 * Fill in the blank template
 */
function buildFillInBlankPrompt(config: WorksheetConfig, context: CourseContext): string {
  const courseContextStr = formatCourseContextForPrompt(context);
  const difficultyInstructions = getDifficultyInstructions(config.difficulty);
  
  return `You are creating a fill-in-the-blank worksheet for "${context.courseTitle}".

${courseContextStr}

First, think through your approach:
1. Identify ${config.questionCount} key concepts from the course material
2. For each concept, write a complete sentence that teaches it
3. Choose ONE important word in each sentence to remove
4. Replace that word with ___________
5. Collect all removed words for the word bank
${difficultyInstructions}

Now create the worksheet:

Title: [Engaging title about the topic]
Learning Objective: [What students will learn]
Instructions: Fill in each blank using words from the word bank.

Word Bank:
[${config.questionCount} words in alphabetical order]

Sentences:
**CRITICAL: You MUST number each sentence. Start with "1." and continue sequentially.**

1. [First complete sentence with one ___________ replacing a key term]
2. [Second complete sentence with one ___________ replacing a key term]
3. [Third complete sentence with one ___________ replacing a key term]
[Continue numbering through ${config.questionCount}]

**Example format:**
1. The process of photosynthesis produces ___________ as a byproduct.
2. Plants absorb ___________ through their roots.
3. ___________ is the green pigment found in leaves.

${config.includeAnswerKey ? `Answer Key:
[One numbered entry per question in a separate private section, exact shape: <number>. (<marks> marks) | Answer: <exact word or phrase that fills the blank> | Explanation: <why this fits the sentence>
1. (1 mark) | Answer: [correct word] | Explanation: [why this fits]
2. (1 mark) | Answer: [correct word] | Explanation: [why this fits]
[Continue through ${config.questionCount}]` : '**IMPORTANT: Do NOT include answers in the student questions. The private answer section must still contain one numbered entry per question in the exact shape below: <number>. (<marks> marks) | Answer: <exact word or phrase that fills the blank> | Explanation: <why this fits the sentence>**'}

**CRITICAL FORMATTING RULES:**
- Every sentence MUST start with a number followed by a period (1., 2., 3., etc.)
- Number sentences sequentially from 1 to ${config.questionCount}
- Each sentence must be on its own line
- Do NOT use bullet points or dashes instead of numbers
- EVERY sentence MUST contain exactly one visible blank written as "___________" (at least 8 underscores) replacing the missing word or phrase. A complete sentence with no blank is NOT a fill-in-the-blank question and must never be output.`;
}

/**
 * True/False template
 */
function buildTrueFalsePrompt(config: WorksheetConfig, context: CourseContext): string {
  const courseContextStr = formatCourseContextForPrompt(context);
  const difficultyInstructions = getDifficultyInstructions(config.difficulty);
  
  return `Create true/false questions for "${context.courseTitle}".

${courseContextStr}

For each statement, think:
- Take a fact from the course material
- Either state it correctly (true) or modify it slightly (false)
- Make sure it's unambiguous
- Aim for roughly half true, half false
${difficultyInstructions}

Create ${config.questionCount} statements:

Title: [Engaging title]
Learning Objective: [What this tests]
Instructions: Write T for True or F for False.

Questions:
${config.includeAnswerKey ? `[${config.questionCount} clear statements - NEVER indicate which are true/false in the student questions]` : `[${config.questionCount} clear statements - DO NOT indicate which are true or false in the student questions, DO NOT write "Answer: T" or "Answer: F" there]`}

${config.includeAnswerKey ? `Answer Key:
[One numbered entry per statement in a separate private section, exact shape: <number>. (<marks> marks) | Answer: <True or False> | Explanation: <why the statement is true or false>]` : '**IMPORTANT: Do NOT include answers in the student questions. The private answer section must still contain one numbered entry per statement in the exact shape below: <number>. (<marks> marks) | Answer: <True or False> | Explanation: <why the statement is true or false>**'}`;
}

/**
 * Problem solving template
 */
function buildProblemSolvingPrompt(config: WorksheetConfig, context: CourseContext): string {
  const courseContextStr = formatCourseContextForPrompt(context);
  const difficultyInstructions = getDifficultyInstructions(config.difficulty);
  
  return `Create problem-solving exercises for "${context.courseTitle}".

${courseContextStr}

For each problem, think:
- What concept can be applied practically?
- Create a realistic scenario
- Make it require multiple steps
${difficultyInstructions}

Create ${config.questionCount} problems:

Title: [Engaging title]
Learning Objective: [Skills being developed]
Instructions: Solve each problem. Show your work.

Problems:
[${config.questionCount} multi-step problems with space for work]

${config.includeRubric ? 'Grading Rubric:\n[Points for correct answer, method, and showing work]' : ''}
${config.includeAnswerKey ? 'Solutions:\n[One numbered entry per problem in a separate private section, exact shape: <number>. (<marks> marks) | Answer: <complete step-by-step solution with final answer> | Explanation: <method and key points a correct solution must show>]' : '**IMPORTANT: Do NOT include answers in the student questions. The private answer section must still contain one numbered entry per problem in the exact shape below: <number>. (<marks> marks) | Answer: <complete step-by-step solution with final answer> | Explanation: <method and key points a correct solution must show>**'}`;
}

// ==================== MAIN PROMPT BUILDER ====================

/**
 * Build worksheet prompt based on template type and configuration
 */
export function buildWorksheetPrompt(
  config: WorksheetConfig,
  context: CourseContext
): string {
  const builders: Record<WorksheetTemplateType, (config: WorksheetConfig, context: CourseContext) => string> = {
    comprehensive: buildComprehensivePrompt,
    multiple_choice: buildMultipleChoicePrompt,
    short_answer: buildShortAnswerPrompt,
    fill_in_blank: buildFillInBlankPrompt,
    true_false: buildTrueFalsePrompt,
    problem_solving: buildProblemSolvingPrompt,
  };
  
  const builder = builders[config.templateType];
  if (!builder) {
    throw new Error(`Unknown worksheet template type: ${config.templateType}`);
  }
  
  return `${config.gradeLevel ? `Teaching level: ${config.gradeLevel}. Adapt vocabulary, examples and expected prior knowledge to this audience.\n\n` : ''}${builder(config, context)}`;
}
