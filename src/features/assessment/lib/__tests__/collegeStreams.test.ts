// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { resolveCollegeStreamId } from '../collegeStreams';

describe('resolveCollegeStreamId', () => {
  it.each(['BCA', 'BBA', 'B.Com', 'M.Com', 'M.Tech', 'M.Sc Physics', 'ME', 'Company Secretary', 'An unknown program', 'x'.repeat(255), '', null])(
    'should use the shared college stream when %s has no college stream of its own',
    (program) => expect(resolveCollegeStreamId(program)).toBe('college')
  );

  it.each([
    ['MCA', 'mca'],
    ['MBA Marketing', 'mba'],
    ['Master of Business Administration - Finance', 'mba'],
    ['Master of Business Administration', 'mba'],
  ])('should keep the existing stream when the program is %s', (program, expected) => {
    expect(resolveCollegeStreamId(program)).toBe(expected);
  });
});
