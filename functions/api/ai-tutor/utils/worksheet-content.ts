const STUDENT = '<!-- STUDENT_WORKSHEET -->';
const PRIVATE = '<!-- PRIVATE_SOLUTIONS -->';
const END = '<!-- END_WORKSHEET -->';
export const WORKSHEET_ASSIGNMENT_FORMAT = `
Assignment format overrides conflicting formatting instructions above:
Start with ${STUDENT}, then the title, instructions and all student questions.
Never mark the correct choice, fill in blanks, or include answers/explanations in student questions.
Then write ${PRIVATE}, followed by all answer keys, sample answers, grading guidance and solutions (or leave empty if none requested). Do not write ${END} before this private section: it closes the entire worksheet, including its answers.
Use Markdown headings: "## Questions" before the questions and "## Answer key" before private answers. Restart answer-key numbering at 1; answers are not additional questions.
Number every student question sequentially from 1. Separate questions with a blank line.
For fill-in-the-blank questions, EVERY student question MUST contain exactly one visible blank written as a run of underscores (e.g. "__________") in place of the missing word or phrase. Never output a complete sentence without a blank for a fill-in-the-blank question.
For multiple-choice questions put the question on its own line, then each option A), B), C), D) on a separate indented line. Never place option A on the question line.
For every question, write exactly one private answer-key entry using this exact shape:
<MARKS> mark(s) | Answer: <accepted answer or sample answer> | Explanation: <why this is correct>
Rules for the private entries:
- Start each entry with its question number, e.g. "1."
- Put the number of marks for that question immediately after the number, e.g. "1. (2 marks) | Answer: ... | Explanation: ..." — or "1. [2 marks] | Answer: ... | Explanation: ..." — never omit marks.
- For multiple-choice questions, the accepted answer MUST be the exact text of the correct option (copy it word-for-word), not only its letter. You may add the letter before it, e.g. "B) Plan".
- For fill-in-the-blank questions, the accepted answer MUST be the exact word or phrase that fills the blank.
- For true/false questions, the accepted answer MUST be exactly "True" or "False", followed by a short explanation.
- For short-answer, descriptive and problem-solving questions, the accepted answer MUST be a complete sample answer; the explanation MUST state the key points a correct learner answer must include (the grading rubric).
- If no answer key was requested, write one entry per question stating the accepted answer and marks as above, or leave the private section empty only when answers were explicitly not requested.
Finish with ${END}. Use each marker exactly once, as a literal unescaped HTML comment on its own line. Do not put markers or the worksheet inside backticks or code fences. Keep student content and private content strictly separate.`;

export interface WorksheetSeparationOptions {
  templateType?: string;
  questionCount?: number;
  includeAnswerKey?: boolean;
}

function splitLegacyWorksheet(content: string, options?: WorksheetSeparationOptions) {
  // Older fill-in-the-blank worksheets have a verifiable question form and separate key.
  // Other legacy formats may mark correct options inline, so do not infer their safety.
  if (options?.templateType !== 'fill_in_blank' || !Number.isInteger(options.questionCount) || !options.questionCount) {
    throw new Error('Regenerate this worksheet to prepare separate learner questions and private answers automatically.');
  }
  const lines = content.split(/\r?\n/);
  const privateIndex = lines.findIndex(line => /^(?:answer key|sample answers|solutions|model answers|grading rubric|scoring guide)\s*:?$/i.test(line.replace(/^\s*#{1,6}\s*/, '').replace(/\*\*|__/g, '').trim()));
  if (privateIndex < 0 && options.includeAnswerKey !== false) throw new Error('The worksheet answer section could not be identified safely. Please regenerate it.');
  const studentContent = (privateIndex < 0 ? lines : lines.slice(0, privateIndex)).join('\n').trim();
  const normalized = studentContent.replace(/\*\*/g, '');
  const blanks = normalized.split('\n').filter(line => /^\s*\d+[.)]\s+.*_{2,}/.test(line));
  if (blanks.length !== options.questionCount || /\b(?:correct answer|answer|solution|explanation)\s*:\s*\S/i.test(normalized) || /[✓✔✅]/u.test(normalized)) {
    throw new Error('The learner questions could not be separated safely. Please regenerate this worksheet.');
  }
  return { studentContent, solutions: privateIndex < 0 ? '' : lines.slice(privateIndex).join('\n').trim() };
}

export function splitWorksheetContent(content: string, options?: WorksheetSeparationOptions): { studentContent: string; solutions: string } {
  // Models sometimes quote or HTML-escape delimiters. Normalize only known protocol markers.
  content = content.replace(/```(?:markdown|md|html|text)?[ \t]*\n([\s\S]*?)```/gi, (block, body: string) => /(?:STUDENT_WORKSHEET|PRIVATE_SOLUTIONS|END_WORKSHEET)/.test(body) ? body : block)
    .replace(/`((?:\\?<!--|&lt;!--)\s*(?:STUDENT_WORKSHEET|PRIVATE_SOLUTIONS|END_WORKSHEET)\s*--(?:\\?>|&gt;))`/gi, '$1')
    .replace(/(?:\\?<!--|&lt;!--)\s*(STUDENT_WORKSHEET|PRIVATE_SOLUTIONS|END_WORKSHEET)\s*--(?:\\?>|&gt;)/gi, (_match, name: string) => `<!-- ${name.toUpperCase()} -->`);
  // Some models close the student section before opening the private section.
  // Only normalize that adjacent boundary; missing final ends, repeated private
  // sections and end markers mixed with substantive text remain invalid.
  content = content.replace(/<!-- END_WORKSHEET -->\s*(?=<!-- PRIVATE_SOLUTIONS -->)/g, '');
  if (![STUDENT, PRIVATE, END].some(marker => content.includes(marker))) return splitLegacyWorksheet(content, options);
  const start = content.indexOf(STUDENT), middle = content.indexOf(PRIVATE), end = content.indexOf(END);
  if (start < 0 || middle <= start || end <= middle || [STUDENT, PRIVATE, END].some(marker => content.split(marker).length !== 2)) {
    throw new Error('Regenerate this worksheet to prepare separate learner questions and private answers automatically.');
  }
  const studentContent = content.slice(start + STUDENT.length, middle).trim();
  if (!studentContent) throw new Error('The generated learner worksheet is empty. Please regenerate it.');
  return { studentContent, solutions: content.slice(middle + PRIVATE.length, end).trim() };
}

export interface DeterministicVariant {
  difficulty: string;
  studentContent: string;
  solutions: string;
}

export interface DeterministicQuestion {
  id: string;
  position: number;
  kind: 'multiple_choice' | 'fill_blank' | 'short_answer' | 'descriptive';
  prompt: string;
  options: string[];
  maxMarks: number;
  difficulty: string;
  skills: string[];
}

export interface DeterministicRule {
  questionId: string;
  acceptedAnswers: string[];
  rubric: string;
  explanation: string;
}

const QUESTION_HEADING = /^\s*(?:#{1,6}\s*)?(?:questions|question)\s*:?\s*(?:#{1,6}\s*)?$/i;
const ANSWER_HEADING = /^\s*(?:#{1,6}\s*)?(?:answer\s*key|sample\s*answers?|solutions?|model\s*answers?|grading\s*rubric|scoring\s*guide)\s*:?\s*(?:#{1,6}\s*)?$/i;
const QUESTION_START = /^\s*(\d+)\s*[.)]\s+(.+)$/;
const OPTION_LINE = /^\s*([A-H])\s*[.)]\s+(.+)$/;
const MARKS_PREFIX = /^\s*(?:\(\s*|\[\s*)([0-9]+(?:\.[0-9]+)?)\s*marks?\s*(?:\)|\])\s*(?:\||[-–—:])?\s*/i;
const ENTRY_START = /^\s*\d+\s*[.)]\s*(?:\(\s*\d+(?:\.\d+)?\s*marks?\s*\)|\[\s*\d+(?:\.\d+)?\s*marks?\s*\])\s*\|\s*answer\s*:/i;
const ANSWER_LABEL = /^\s*answer\s*:\s*/i;
const EXPLANATION_LABEL = /\s*\|\s*explanation\s*:\s*/i;

function cleanWorksheetText(value: string): string {
  return value
    .replace(/\*\*/g, '')
    .replace(/^\s*>\s?/gm, '')
    .trim();
}

function splitNumberedBlocks(content: string, requireEntryShape = false): Array<{ number: number; body: string }> {
  const blocks: Array<{ number: number; body: string }> = [];
  let current: { number: number; lines: string[] } | null = null;
  for (const line of content.split(/\r?\n/)) {
    const match = line.match(QUESTION_START);
    const expected = current ? current.number + 1 : 1;
    const startsEntry = match?.[1] !== undefined && Number(match[1]) === expected && (!requireEntryShape || ENTRY_START.test(line));
    // A numbered line only starts a new block when it is the next sequence
    // number (or the first). Solution entries additionally require the
    // canonical "(N marks) | Answer:" shape, so numbered worked steps inside
    // a sample solution (e.g. "2. Substitute ...") cannot become entries.
    if (match && startsEntry) {
      if (current) blocks.push({ number: current.number, body: current.lines.join('\n').trim() });
      current = { number: Number(match[1]), lines: [match[2]] };
      continue;
    }
    if (current) current.lines.push(line);
  }
  if (current) blocks.push({ number: current.number, body: current.lines.join('\n').trim() });
  return blocks;
}

function stripHeadings(content: string): string {
  return content.split(/\r?\n/)
    .filter(line => !QUESTION_HEADING.test(line.trim()) && !ANSWER_HEADING.test(line.trim()))
    .join('\n')
    .trim();
}

function parseQuestionBlock(body: string): { prompt: string; options: string[] } {
  const lines = body.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const promptLines: string[] = [];
  const options: string[] = [];
  let readingOptions = false;
  for (const line of lines) {
    const option = line.match(OPTION_LINE);
    if (option) {
      readingOptions = true;
      const expectedLetter = String.fromCharCode(65 + options.length);
      const letter = option[1].toUpperCase();
      if (letter === expectedLetter) {
        options.push(cleanWorksheetText(option[2]));
      } else if (options.length >= 2 && letter < expectedLetter) {
        // Models sometimes repeat the correct option line after the full
        // option list (observed in live generations). A repeated earlier
        // option with identical text is a harmless duplicate: skip it.
        // A conflicting repeat fails closed below via validation.
        const existing = options[letter.charCodeAt(0) - 65];
        if (existing && normalizeForMatch(existing) === normalizeForMatch(cleanWorksheetText(option[2]))) continue;
        throw new Error('Worksheet options are not sequential. Please regenerate it.');
      } else {
        throw new Error('Worksheet options are not sequential. Please regenerate it.');
      }
      continue;
    }
    if (!readingOptions) promptLines.push(line);
    else if (options.length) options[options.length - 1] = `${options[options.length - 1]} ${line}`.trim();
  }
  const prompt = cleanWorksheetText(promptLines.join(' '));
  if (!prompt) throw new Error('A worksheet question is empty. Please regenerate it.');
  return { prompt, options: options.map(cleanWorksheetText) };
}

interface ParsedSolution {
  marks?: number;
  acceptedAnswers: string[];
  rubric: string;
  explanation: string;
}

function parseSolutionBlock(raw: string): ParsedSolution {
  const text = cleanWorksheetText(raw);
  const marksMatch = text.match(MARKS_PREFIX);
  const marks = marksMatch ? Number(marksMatch[1]) : undefined;
  const rest = marksMatch ? text.slice(marksMatch[0].length) : text;
  const [answerPart, explanationPart] = rest.split(EXPLANATION_LABEL);
  const answerText = cleanWorksheetText(answerPart.replace(ANSWER_LABEL, ''));
  const explanation = explanationPart !== undefined ? cleanWorksheetText(explanationPart) : '';
  return {
    marks,
    acceptedAnswers: answerText ? [answerText] : [],
    rubric: explanation || answerText,
    explanation,
  };
}

function resolveMcqAnswer(options: string[], answerText: string): string {
  const trimmed = answerText.trim();
  const letterMatch = trimmed.match(/^([A-H])\s*[.)-]?\s*(.*)$/i);
  if (letterMatch) {
    const byLetter = options[letterMatch[1].toUpperCase().charCodeAt(0) - 65];
    const remainder = letterMatch[2].trim();
    if (byLetter && (!remainder || normalizeForMatch(remainder) === normalizeForMatch(byLetter))) return byLetter;
    if (byLetter && !remainder) return byLetter;
  }
  const exact = options.find(option => normalizeForMatch(option) === normalizeForMatch(trimmed));
  if (exact) return exact;
  throw new Error('Worksheet conversion failed validation');
}

function normalizeForMatch(value: string): string {
  return value.normalize('NFKC').trim().toLocaleLowerCase('en').replace(/\s+/g, ' ');
}

function isTrueFalsePrompt(prompt: string): boolean {
  return /\b(true\s*(?:or|\/|and)\s*false|false\s*(?:or|\/|and)\s*true)\b/i.test(prompt)
    || /\bwrite\s+[tf]\b/i.test(prompt)
    || /\btrue\s+or\s+false\b/i.test(prompt);
}

function classifyQuestion(
  parsed: { prompt: string; options: string[] },
  templateType: string | undefined,
  acceptedAnswer: string,
): DeterministicQuestion['kind'] {
  if (parsed.options.length >= 2) return 'multiple_choice';
  // True/false is objective: grade it deterministically like MCQ/fill-blank
  // instead of sending it to the descriptive model grader.
  if (templateType === 'true_false' || isTrueFalsePrompt(parsed.prompt) || /^(true|false)$/i.test(acceptedAnswer.trim())) return 'fill_blank';
  if (/_+/.test(parsed.prompt)) return 'fill_blank';
  if (templateType === 'problem_solving' || templateType === 'comprehensive') return 'descriptive';
  return 'short_answer';
}

export function parseDeterministicWorksheet(
  variants: DeterministicVariant[],
  config: Record<string, unknown>,
): { questions: DeterministicQuestion[]; rules: DeterministicRule[] } {
  const templateType = typeof config.templateType === 'string' ? config.templateType : undefined;
  const perLevel = Number(config.questionCount);
  const hasExpectedCount = Number.isFinite(perLevel) && perLevel > 0;
  const questions: DeterministicQuestion[] = [];
  const rules: DeterministicRule[] = [];

  for (const variant of variants) {
    const studentBlocks = splitNumberedBlocks(stripHeadings(variant.studentContent));
    const solutionBlocks = splitNumberedBlocks(stripHeadings(variant.solutions), true);
    if (!studentBlocks.length) throw new Error('A worksheet variant has no numbered questions. Please regenerate it.');
    studentBlocks.forEach((block, index) => {
      if (block.number !== index + 1) throw new Error('Worksheet questions are not numbered sequentially. Please regenerate it.');
    });
    if (hasExpectedCount && studentBlocks.length !== perLevel) {
      throw new Error('Worksheet conversion failed validation');
    }
    if (solutionBlocks.length !== studentBlocks.length) {
      throw new Error('Worksheet conversion failed validation');
    }
    solutionBlocks.forEach((block, index) => {
      if (block.number !== index + 1) throw new Error('Worksheet conversion failed validation');
    });

    studentBlocks.forEach((block, index) => {
      const parsed = parseQuestionBlock(block.body);
      const solution = solutionBlocks[index].body;
      const parsedSolution = parseSolutionBlock(solution);
      // Marks are part of the canonical entry shape. Missing, non-positive,
      // or >100 marks fail closed instead of silently becoming 1 (the old
      // schema capped maxMarks at 100).
      const maxMarks = parsedSolution.marks;
      if (maxMarks === undefined || !Number.isFinite(maxMarks) || maxMarks <= 0 || maxMarks > 100) {
        throw new Error('Worksheet conversion failed validation');
      }
      if (!parsedSolution.acceptedAnswers.length || !parsedSolution.rubric) {
        throw new Error('Worksheet conversion failed validation');
      }
      const trueFalse = templateType === 'true_false' || isTrueFalsePrompt(parsed.prompt) || /^(true|false)$/i.test(parsedSolution.acceptedAnswers[0].trim());
      const kind = classifyQuestion(parsed, templateType, parsedSolution.acceptedAnswers[0]);
      if (trueFalse && kind !== 'multiple_choice') {
        // Normalize T/F/F/T spellings to the canonical accepted answer, and
        // give the learner visible True/False options for deterministic grading.
        const normalizedAnswer = /^(t|true)$/i.test(parsedSolution.acceptedAnswers[0].trim()) ? 'True' : 'False';
        parsedSolution.acceptedAnswers = [normalizedAnswer];
        if (!parsed.options.length) parsed.options = ['True', 'False'];
      }
      if (templateType === 'fill_in_blank') {
        // A fill-in-the-blank question without a visible blank is not a
        // fill-in-the-blank question at all (common model failure). Fail
        // closed instead of silently saving it as descriptive/short_answer.
        if (!/_{2,}/.test(parsed.prompt)) {
          throw new Error('Worksheet conversion failed validation');
        }
        // The blank must actually hide the answer: reject if the accepted
        // answer text still appears verbatim in the student prompt.
        const promptWithoutBlank = normalizeForMatch(parsed.prompt.replace(/_{2,}/g, ' '));
        if (parsedSolution.acceptedAnswers.some(answer => {
          const normalized = normalizeForMatch(answer);
          return normalized.length >= 3 && promptWithoutBlank.includes(normalized);
        })) {
          throw new Error('Worksheet conversion failed validation');
        }
      }
      let acceptedAnswers = parsedSolution.acceptedAnswers;
      if (kind === 'multiple_choice') {
        acceptedAnswers = [resolveMcqAnswer(parsed.options, parsedSolution.acceptedAnswers[0])];
      }
      if ((kind === 'multiple_choice' || kind === 'fill_blank') && !acceptedAnswers.length) {
        throw new Error('Worksheet conversion failed validation');
      }
      const question: DeterministicQuestion = {
        id: crypto.randomUUID(),
        position: questions.length + 1,
        kind,
        prompt: parsed.prompt,
        options: parsed.options,
        maxMarks,
        difficulty: variant.difficulty,
        skills: [],
      };
      questions.push(question);
      rules.push({
        questionId: question.id,
        acceptedAnswers,
        rubric: parsedSolution.rubric,
        explanation: parsedSolution.explanation,
      });
    });
  }

  if (!questions.length || questions.length > 90) throw new Error('Worksheet conversion failed validation');
  if (hasExpectedCount && questions.length !== perLevel * variants.length) {
    throw new Error('Worksheet conversion failed validation');
  }
  return { questions, rules };
}
