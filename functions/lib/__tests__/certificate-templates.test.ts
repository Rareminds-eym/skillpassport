import { describe, expect, it } from 'vitest';
import { isOwnCertificateLink, learnerGroup, pickTemplateId, type TemplateRule } from '../certificate-templates';

describe('learnerGroup', () => {
  it.each([
    ['school_student', 'school_learner'],
    ['school', 'school_learner'],
    ['college_student', 'college_learner'],
    [' College ', 'college_learner'],
    ['Teacher', 'teacher'],
    ['educator', null],
    ['professional', null],
    ['constructor', null],
    ['', null],
    [null, null],
  ])('maps learner type %j to %j', (type, expected) => {
    expect(learnerGroup(type)).toBe(expected);
  });
});

describe('pickTemplateId', () => {
  const rule = (template_id: string, course_id: string | null, learner_group: string): TemplateRule =>
    ({ template_id, course_id, learner_group });
  // Listed from least to most specific, so the order of rows cannot be what makes this pass.
  const rules = [
    rule('every-teacher', null, 'teacher'),
    rule('every-college', null, 'college_learner'),
    rule('course-teacher', 'c', 'teacher'),
    rule('course-college', 'c', 'college_learner'),
  ];

  it("uses this course's design for the learner's group, then the default for that group", () => {
    expect(pickTemplateId(rules, 'college_learner')).toBe('course-college');
    expect(pickTemplateId(rules.filter(r => r.template_id !== 'course-college'), 'college_learner')).toBe('every-college');
    expect(pickTemplateId(rules.filter(r => r.learner_group !== 'college_learner'), 'college_learner')).toBeNull();
  });

  it('never uses a rule for a group the learner is not in', () => {
    expect(pickTemplateId([rule('gold', 'c', 'teacher')], 'college_learner')).toBeNull();
    expect(pickTemplateId(rules, 'teacher')).toBe('course-teacher');
  });

  it('gives no design to a learner without a type (they pick it after their first login)', () => {
    expect(pickTemplateId(rules, null)).toBeNull();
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
