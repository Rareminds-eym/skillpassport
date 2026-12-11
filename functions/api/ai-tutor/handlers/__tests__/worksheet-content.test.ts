// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { splitWorksheetContent } from '../../utils/worksheet-content';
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
