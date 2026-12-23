import { describe, expect, it } from 'vitest';
import { getStageGuidanceValidationErrors, normalizeStageGuidance } from '../report-generator';
import { MIDDLE_SCHOOL_STAGE_CONTRACT } from '../../../prompts/reports/middle-school-contract';

function validGuidance() {
  return {
    version: 2,
    ...Object.fromEntries(Object.entries(MIDDLE_SCHOOL_STAGE_CONTRACT).map(([stageId, contract]) => [stageId, {
      sections: Object.fromEntries(contract.kinds.map(kind => [kind, {
        desc: `Evidence based ${kind} guidance sentence for ${stageId}.`,
        highlights: Array.from({ length: contract.highlights }, (_, i) => `${stageId} ${kind} point ${i + 1}`),
      }])),
    }])),
  };
}

describe('normalizeStageGuidance', () => {
  it('leaves canonical guidance valid', () => {
    const guidance = validGuidance();
    normalizeStageGuidance(guidance);
    expect(getStageGuidanceValidationErrors(guidance)).toEqual([]);
  });

  it('repairs description alias, object highlights, and over-count on thinkingStyle', () => {
    const guidance = validGuidance();
    const sections = (guidance as any).thinkingStyle.sections;
    sections.parent = {
      description: 'Parent observation sentence here.',
      highlights: [{ text: 'One' }, { highlight: 'Two' }, { title: 'Three' }, { text: 'Four extra' }],
    };
    sections.teacher = {
      desc: 'Teacher sentence here.',
      points: ['Alpha', 'Beta', 'Gamma', 'Delta extra'],
    };
    normalizeStageGuidance(guidance);
    expect(getStageGuidanceValidationErrors(guidance)).toEqual([]);
    expect(sections.parent.desc).toBe('Parent observation sentence here.');
    expect(sections.parent.highlights).toEqual(['One', 'Two', 'Three']);
    expect(sections.teacher.highlights).toEqual(['Alpha', 'Beta', 'Gamma']);
  });

  it('converts array-shaped sections to the canonical object shape', () => {
    const guidance = validGuidance();
    (guidance as any).thinkingStyle.sections = [
      { kind: 'parent', desc: 'Parent sentence.', highlights: ['a', 'b', 'c'] },
      { type: 'teacher', desc: 'Teacher sentence.', highlights: ['d', 'e', 'f'] },
      { name: 'action', desc: 'Action sentence.', highlights: ['g', 'h', 'i'] },
    ];
    normalizeStageGuidance(guidance);
    expect(getStageGuidanceValidationErrors(guidance)).toEqual([]);
  });

  it('does not fabricate content: missing desc and under-count stay invalid', () => {
    const guidance = validGuidance();
    (guidance as any).thinkingStyle.sections.parent = { highlights: ['only', 'two'] };
    normalizeStageGuidance(guidance);
    const errors = getStageGuidanceValidationErrors(guidance);
    expect(errors).toContain('stage_guidance.thinkingStyle.sections.parent requires a non-empty desc and exactly 3 non-empty string highlights');
  });
});
