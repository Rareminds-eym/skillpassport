// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseDeterministicWorksheet, splitWorksheetContent } from '../../utils/worksheet-content';
describe('generated worksheet separation', () => {
  it('accepts a redundant student-section end directly before private answers without leaking either marker', () => {
    const result = splitWorksheetContent('<!-- STUDENT_WORKSHEET -->\n## Questions\n1. Choose an option.\nA) One\nB) Two\n<!-- END_WORKSHEET -->\n\n<!-- PRIVATE_SOLUTIONS -->\n## Answer key\n1. B. Private explanation.\n<!-- END_WORKSHEET -->');
    expect(result.studentContent).toBe('## Questions\n1. Choose an option.\nA) One\nB) Two');
    expect(result.solutions).toBe('## Answer key\n1. B. Private explanation.');
    expect(result.studentContent).not.toContain('Private explanation');
  });
  it('normalizes escaped redundant section closers before applying the same safe boundary', () => {
    expect(splitWorksheetContent('&lt;!-- STUDENT_WORKSHEET --&gt;Questions&lt;!-- END_WORKSHEET --&gt;\n&lt;!-- PRIVATE_SOLUTIONS --&gt;Private&lt;!-- END_WORKSHEET --&gt;'))
      .toEqual({ studentContent: 'Questions', solutions: 'Private' });
  });
  it.each([
    '<!-- STUDENT_WORKSHEET -->Questions<!-- END_WORKSHEET --><!-- PRIVATE_SOLUTIONS -->Answers',
    '<!-- STUDENT_WORKSHEET -->Questions<!-- END_WORKSHEET -->Unclassified text<!-- PRIVATE_SOLUTIONS -->Answers<!-- END_WORKSHEET -->',
    '<!-- STUDENT_WORKSHEET -->Questions<!-- PRIVATE_SOLUTIONS -->Answers<!-- END_WORKSHEET --><!-- END_WORKSHEET -->',
    '<!-- STUDENT_WORKSHEET -->Questions<!-- END_WORKSHEET --><!-- PRIVATE_SOLUTIONS -->Answers<!-- PRIVATE_SOLUTIONS -->Other answers<!-- END_WORKSHEET -->',
  ])('still rejects ambiguous or incomplete extra delimiters', value => {
    expect(() => splitWorksheetContent(value)).toThrow();
  });
  it('keeps generated questions separate from private answers', () => {
    expect(splitWorksheetContent('<!-- STUDENT_WORKSHEET -->\nQuestions\n<!-- PRIVATE_SOLUTIONS -->\nPRIVATE ANSWERS\n<!-- END_WORKSHEET -->'))
      .toEqual({ studentContent: 'Questions', solutions: 'PRIVATE ANSWERS' });
  });
  it('interprets escaped and code-wrapped markers without leaking private answers', () => {
    expect(splitWorksheetContent('```markdown\n`&lt;!-- STUDENT_WORKSHEET --&gt;`\nQuestions\n`<!-- PRIVATE_SOLUTIONS -->`\nPrivate answers\n`<!-- END_WORKSHEET -->`\n```'))
      .toEqual({ studentContent: 'Questions', solutions: 'Private answers' });
  });
  it('accepts empty private content when no answers were requested', () => {
    expect(splitWorksheetContent('<!-- STUDENT_WORKSHEET -->Questions<!-- PRIVATE_SOLUTIONS --><!-- END_WORKSHEET -->').solutions).toBe('');
  });
  it('prepares an existing blank worksheet with a separate Markdown answer key', () => {
    const text = 'Title: Time management\nWord Bank:\n1. goals\n2. tasks\nQuestions:\n1. Set clear ______.\n2. Prioritize your ______.\n\n**Answer Key:**\n1. goals\n2. tasks';
    const split = splitWorksheetContent(text, { templateType: 'fill_in_blank', questionCount: 2, includeAnswerKey: true });
    expect(split.studentContent).toContain('Prioritize your ______.');
    expect(split.studentContent).not.toContain('Answer Key');
    expect(split.solutions).toContain('1. goals');
  });
  it('does not accept inline answers or a mismatched question count in legacy content', () => {
    const options = { templateType: 'fill_in_blank', questionCount: 1, includeAnswerKey: true };
    expect(() => splitWorksheetContent('1. Set ______. Answer: goals\nAnswer Key:\n1. goals', options)).toThrow();
    expect(() => splitWorksheetContent('1. Set ______.\nAnswer Key:\n1. goals', { ...options, questionCount: 2 })).toThrow();
  });
  it('permits verified question-only legacy content only when no answer key was requested', () => {
    expect(splitWorksheetContent('1. Set ______.', { templateType: 'fill_in_blank', questionCount: 1, includeAnswerKey: false }).solutions).toBe('');
    expect(() => splitWorksheetContent('1. Set ______.', { templateType: 'fill_in_blank', questionCount: 1, includeAnswerKey: true })).toThrow();
  });
  it.each(['Questions with mixed answers', '<!-- STUDENT_WORKSHEET --><!-- PRIVATE_SOLUTIONS -->Answers<!-- END_WORKSHEET -->', '<!-- STUDENT_WORKSHEET -->Questions<!-- PRIVATE_SOLUTIONS -->Answers'])('rejects content without reliable separation', content => {
    expect(() => splitWorksheetContent(content)).toThrow();
  });
});

describe('deterministic worksheet parsing for save (no second AI call)', () => {
  const variant = (difficulty: string, studentContent: string, solutions: string) => ({ difficulty, studentContent, solutions });

  it('parses MCQ and descriptive questions with marks, exact option answers, rubrics and difficulties', () => {
    const result = parseDeterministicWorksheet([
      variant('beginner',
        '## Questions\n1. Choose a time management strategy.\nA) Plan\nB) Delay\n\n2. Explain planning.',
        '## Answer key\n1. (2 marks) | Answer: Plan | Explanation: Planning is effective.\n\n2. (2 marks) | Answer: Prioritize and allocate time. | Explanation: Must mention prioritizing tasks and allocating time.'),
      variant('intermediate',
        '## Questions\n1. Calculate discharge from area 4 and velocity 2.\n\n2. Complete: discharge = volume / ______.',
        '## Answer key\n1. [2 marks] | Answer: 8 cubic metres per second | Explanation: Multiply area by velocity.\n\n2. [1 mark] | Answer: time | Explanation: Time is the denominator.'),
    ], { templateType: 'comprehensive', questionCount: 2 });

    expect(result.questions.map(q => q.kind)).toEqual(['multiple_choice', 'descriptive', 'descriptive', 'fill_blank']);
    expect(result.questions.map(q => q.position)).toEqual([1, 2, 3, 4]);
    expect(result.questions.map(q => q.difficulty)).toEqual(['beginner', 'beginner', 'intermediate', 'intermediate']);
    expect(result.questions.map(q => q.maxMarks)).toEqual([2, 2, 2, 1]);
    expect(result.questions[0].options).toEqual(['Plan', 'Delay']);
    expect(result.rules[0]).toMatchObject({ acceptedAnswers: ['Plan'], rubric: 'Planning is effective.', explanation: 'Planning is effective.' });
    expect(result.rules.map(r => r.questionId)).toEqual(result.questions.map(q => q.id));
    expect(result.rules[1].acceptedAnswers).toEqual(['Prioritize and allocate time.']);
    expect(result.rules[3].acceptedAnswers).toEqual(['time']);
  });

  it('tolerates a harmless repeated correct-option line after the full option list (live model artefact)', () => {
    const result = parseDeterministicWorksheet([
      variant('intermediate',
        '1. Pick one.\nA) One\nB) Two\nC) Three\nD) Four\n\n   B) Two',
        '1. (2 marks) | Answer: B) Two | Explanation: Two is correct.'),
    ], { templateType: 'multiple_choice', questionCount: 1 });
    expect(result.questions[0].options).toEqual(['One', 'Two', 'Three', 'Four']);
    expect(result.rules[0].acceptedAnswers).toEqual(['Two']);
  });

  it('resolves an MCQ letter-only key to the exact option text', () => {
    const result = parseDeterministicWorksheet([
      variant('beginner', '1. Pick one.\nA) Plan\nB) Delay', '1. (1 mark) | Answer: B | Explanation: B is correct.'),
    ], { templateType: 'multiple_choice', questionCount: 1 });
    expect(result.questions[0].kind).toBe('multiple_choice');
    expect(result.rules[0].acceptedAnswers).toEqual(['Delay']);
  });

  it.each([
    ['missing answer key entry', variant('beginner', '1. Q?\n2. Q2?', '1. (1 mark) | Answer: A | Explanation: why')],
    ['count mismatch with config', variant('beginner', '1. Q?', '1. (1 mark) | Answer: A | Explanation: why')],
    ['MCQ answer not among options', variant('beginner', '1. Q?\nA) One\nB) Two', '1. (1 mark) | Answer: Three | Explanation: why')],
    ['missing marks and answer label defaults to 1 but empty answer fails', variant('beginner', '1. Q?', '1. | Explanation: why')],
  ])('fails closed on %s instead of inventing questions or rules', (_label, v) => {
    const config = _label === 'count mismatch with config'
      ? { templateType: 'comprehensive', questionCount: 2 }
      : { templateType: 'comprehensive', questionCount: 1 };
    if (_label === 'missing answer key entry') {
      expect(() => parseDeterministicWorksheet([variant('beginner', '1. Q?\n2. Q2?', '1. (1 mark) | Answer: A | Explanation: why')], { templateType: 'comprehensive', questionCount: 2 })).toThrow('Worksheet conversion failed validation');
      return;
    }
    if (_label === 'MCQ answer not among options') {
      expect(() => parseDeterministicWorksheet([v], config)).toThrow('Worksheet conversion failed validation');
      return;
    }
    if (_label.startsWith('missing marks')) {
      expect(() => parseDeterministicWorksheet([v], config)).toThrow('Worksheet conversion failed validation');
      return;
    }
    expect(() => parseDeterministicWorksheet([v], config)).toThrow('Worksheet conversion failed validation');
  });

  it('fails closed when marks are missing instead of silently defaulting to 1', () => {
    expect(() => parseDeterministicWorksheet([
      variant('beginner', '1. Q?', '1. Answer: A | Explanation: because'),
    ], { templateType: 'short_answer', questionCount: 1 })).toThrow('Worksheet conversion failed validation');
  });

  it.each([0, 101, -2])('fails closed when marks %s are out of range (old schema max was 100)', (marks) => {
    expect(() => parseDeterministicWorksheet([
      variant('beginner', '1. Q?', `1. (${marks} marks) | Answer: A | Explanation: because`),
    ], { templateType: 'short_answer', questionCount: 1 })).toThrow('Worksheet conversion failed validation');
  });

  it('keeps numbered steps inside a descriptive sample solution inside one answer entry', () => {
    const result = parseDeterministicWorksheet([
      variant('beginner',
        '1. Explain continuity.\n\n2. Explain planning.',
        '1. (2 marks) | Answer: Sample solution. | Explanation: Must show steps.\n1. Substitute values.\n2. Simplify.\n\n2. (2 marks) | Answer: Prioritize tasks. | Explanation: Must mention prioritizing.'),
    ], { templateType: 'short_answer', questionCount: 2 });
    expect(result.questions).toHaveLength(2);
    expect(result.rules[0].acceptedAnswers).toEqual(['Sample solution.']);
    expect(result.rules[1].acceptedAnswers).toEqual(['Prioritize tasks.']);
  });

  it('classifies true/false as deterministic fill_blank objective questions with True/False answer', () => {
    const result = parseDeterministicWorksheet([
      variant('beginner',
        '1. A smooth river surface guarantees laminar flow. Write T for True or F for False.',
        '1. (1 mark) | Answer: False | Explanation: Surface smoothness does not indicate internal mixing.'),
    ], { templateType: 'true_false', questionCount: 1 });
    expect(result.questions[0].kind).toBe('fill_blank');
    expect(result.rules[0].acceptedAnswers).toEqual(['False']);
  });

  it('normalizes a T/F letter answer to True/False', () => {
    const result = parseDeterministicWorksheet([
      variant('beginner',
        '1. Discharge equals area times velocity.',
        '1. (1 mark) | Answer: T | Explanation: correct statement'),
    ], { templateType: 'true_false', questionCount: 1 });
    expect(result.rules[0].acceptedAnswers).toEqual(['True']);
  });

  it('parses a proper fill-in-the-blank question as fill_blank', () => {
    const result = parseDeterministicWorksheet([
      variant('beginner', '1. Discharge equals area times __________.', '1. (1 mark) | Answer: velocity | Explanation: velocity is multiplied by area'),
    ], { templateType: 'fill_in_blank', questionCount: 1 });
    expect(result.questions[0].kind).toBe('fill_blank');
    expect(result.questions[0].prompt).toContain('__________');
    expect(result.rules[0].acceptedAnswers).toEqual(['velocity']);
  });

  it('fails closed when a fill-in-the-blank question has no blank (complete-sentence model failure)', () => {
    expect(() => parseDeterministicWorksheet([
      variant('beginner',
        '1. In a pipe contraction the cross-sectional area decreases, which necessitates an increase in mean velocity.',
        '1. (1 mark) | Answer: velocity increases | Explanation: continuity requires it'),
    ], { templateType: 'fill_in_blank', questionCount: 1 })).toThrow('Worksheet conversion failed validation');
  });

  it('fails closed when the fill-in-the-blank answer still appears in the student prompt', () => {
    expect(() => parseDeterministicWorksheet([
      variant('beginner',
        '1. Discharge equals area times velocity __________.',
        '1. (1 mark) | Answer: velocity | Explanation: velocity is multiplied by area'),
    ], { templateType: 'fill_in_blank', questionCount: 1 })).toThrow('Worksheet conversion failed validation');
  });
});
