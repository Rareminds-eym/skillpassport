// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { firstUnansweredBefore } from '../api/assessment/handlers/check-in-progress';

const sections = [{ questions: [{ id: 'a' }, { id: 'b' }] }, { questions: [{ id: 'c' }] }, { questions: [] }];

describe('firstUnansweredBefore', () => {
  it('should return the first missed question when an earlier section was skipped', () => {
    expect(firstUnansweredBefore(sections, { a: 1 }, 2)).toEqual({ sectionIndex: 0, questionIndex: 1 });
  });
  it('should return null when everything before the saved section is answered', () => {
    expect(firstUnansweredBefore(sections, { a: 0, b: '' }, 1)).toBeNull();
  });
  it('should ignore the saved section itself and missing sections', () => {
    expect(firstUnansweredBefore(sections, { a: 1, b: 1 }, 1)).toBeNull();
    expect(firstUnansweredBefore(null, {}, 3)).toBeNull();
  });
});
