import { describe, expect, it } from 'vitest';
import { isOwnCertificateLink, learnerGroups, pickTemplateId, type TemplateRule } from '../certificate-templates';

const LEARNERS_EVENT = 'EVT-RM-LRN100-2026-001';
const EDUCATORS_EVENT = 'EVT-RM-EDU100-2026-002';

describe('learnerGroups', () => {
  it.each([
    ['school_student', ['school_learner']],
    ['school', ['school_learner']],
    ['college_student', ['college_learner']],
    [' College ', ['college_learner']],
    ['Teacher', ['teacher']],
    ['educator', ['educator']],
    ['professional', []],
    ['constructor', []],
    ['', []],
    [null, []],
  ])('maps learner type %j to %j', (type, expected) => {
    expect(learnerGroups(type, [])).toEqual(expected);
  });

  it('puts the 100k group before the learner type', () => {
    expect(learnerGroups('college_student', [LEARNERS_EVENT])).toEqual(['100k_learner', 'college_learner']);
    expect(learnerGroups('teacher', [EDUCATORS_EVENT])).toEqual(['100k_educator', 'teacher']);
  });

  it('ignores other events', () => {
    expect(learnerGroups('teacher', ['EVT-RM-EXPR26-2026-001'])).toEqual(['teacher']);
  });
});

describe('pickTemplateId', () => {
  const rule = (template_id: string, course_id: string | null, learner_group: string | null): TemplateRule =>
    ({ template_id, course_id, learner_group });
  // Listed from least to most specific, so the order of rows cannot be what makes this pass.
  const rules = [
    rule('default', null, null),
    rule('every-college', null, 'college_learner'),
    rule('every-100k', null, '100k_learner'),
    rule('course-all', 'c', null),
    rule('course-college', 'c', 'college_learner'),
    rule('course-100k', 'c', '100k_learner'),
  ];
  const groups = learnerGroups('college_student', [LEARNERS_EVENT]);

  it('uses the most specific rule, and the next one when that is missing', () => {
    const remaining = [...rules];
    for (const expected of ['course-100k', 'course-college', 'course-all', 'every-100k', 'every-college', 'default']) {
      expect(pickTemplateId(remaining, groups)).toBe(expected);
      remaining.pop();
      if (expected === 'course-all') expect(remaining.every(r => r.course_id === null)).toBe(true);
    }
    expect(pickTemplateId(remaining, groups)).toBeNull();
  });

  it('never uses a rule for a group the learner is not in', () => {
    expect(pickTemplateId([rule('gold', 'c', 'teacher')], ['college_learner'])).toBeNull();
    expect(pickTemplateId(rules, [])).toBe('course-all');
  });
});

describe('isOwnCertificateLink', () => {
  const me = '10000000-0000-4000-8000-000000000001';
  const request = new Request('https://qa.example/api/course/actions');
  const link = (key: string, origin = 'https://qa.example', path = '/api/storage/course-certificate') =>
    `${origin}${path}?key=${encodeURIComponent(key)}`;
  const file = '1783313945907-c4d34931ff014fd6.png';

  it('accepts a file this login uploaded', () => {
    expect(isOwnCertificateLink(link(`uploads/${me}/${file}`), me, request)).toBe(true);
    expect(isOwnCertificateLink(link(`uploads/${me}/${file}`, 'http://localhost:3000'), me, request)).toBe(true);
  });

  it.each([
    ['another site', link(`uploads/${me}/${file}`, 'https://evil.example')],
    ['another path', link(`uploads/${me}/${file}`, undefined, '/api/other')],
    ['another user', link(`uploads/10000000-0000-4000-8000-000000000002/${file}`)],
    ['a parent folder', link(`uploads/${me}/../x/${file}`)],
    ['not a PNG', link(`uploads/${me}/a.html`)],
    ['no key', 'https://qa.example/api/storage/course-certificate'],
    ['not a URL', 'javascript:alert(1)'],
    ['empty', ''],
  ])('rejects %s', (_name, value) => {
    expect(isOwnCertificateLink(value, me, request)).toBe(false);
  });
});
