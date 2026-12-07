import { describe, expect, it } from 'vitest';
import { matchSchoolClass, normalizeAcademicYear, placeLearnersInSchoolClasses, type SchoolClassSeats } from '../schoolClassPlacement';

const cls = (id: string, academic_year: string, extra: Partial<SchoolClassSeats> = {}): SchoolClassSeats => ({
  id, grade: '5', section: 'A', academic_year, max_learners: 30, current_learners: 0, ...extra,
});

describe('normalizeAcademicYear', () => {
  it.each([['2026-2027', '2026-2027'], ['2026-27', '2026-2027'], [' 2026 / 27 ', '2026-2027'], ['2099-00', '2099-2100']])('reads %s', (input, expected) => {
    expect(normalizeAcademicYear(input)).toBe(expected);
  });
  it.each(['', '2026', '2026-2028', '26-27', 'next year', null])('rejects %s', (input) => {
    expect(normalizeAcademicYear(input)).toBeNull();
  });
});

describe('matchSchoolClass', () => {
  const classes = [cls('5A-25', '2025-2026'), cls('5A-26', '2026-2027')];

  it('picks the class of the same grade and section for the given academic year', () => {
    expect(matchSchoolClass({ grade: '5', section: 'a', academicYear: '2026-27' }, classes)).toEqual({ classId: '5A-26' });
    expect(matchSchoolClass({ grade: ' 5 ', section: 'A', academicYear: '2025-2026' }, classes)).toEqual({ classId: '5A-25' });
  });

  it('enrolls without a class when the row names no class', () => {
    expect(matchSchoolClass({}, classes)).toEqual({ classId: null });
  });

  it.each([
    [{ grade: '5' }, 'Section is required when grade is provided'],
    [{ section: 'A' }, 'Grade is required when section is provided'],
    [{ grade: '5', section: 'A' }, 'Academic year is required for class 5-A'],
    [{ grade: '5', section: 'A', academicYear: '2026' }, 'Invalid academic year. Use YYYY-YYYY, for example 2026-2027'],
    [{ grade: '6', section: 'A', academicYear: '2026-2027' }, 'Class 6-A does not exist. Please create the class first.'],
    [{ grade: '5', section: 'A', academicYear: '2027-2028' }, 'Class 5-A does not exist for academic year 2027-2028'],
  ])('rejects %o', (input, error) => {
    expect(matchSchoolClass(input, classes)).toEqual({ classId: null, error });
  });

  it('rejects an ambiguous match instead of guessing', () => {
    const twins = [cls('one', '2026-2027'), cls('two', '2026-27')];
    expect(matchSchoolClass({ grade: '5', section: 'A', academicYear: '2026-2027' }, twins).error).toBe('More than one class 5-A exists for academic year 2026-2027');
  });
});

describe('placeLearnersInSchoolClasses', () => {
  const row = { grade: '5', section: 'A', academicYear: '2026-2027' };

  it('fills the free seats in CSV order and rejects the rest as full', () => {
    const placements = placeLearnersInSchoolClasses([row, row, row], [cls('5A', '2026-2027', { max_learners: 30, current_learners: 28 })]);
    expect(placements).toEqual([{ classId: '5A' }, { classId: '5A' }, { classId: null, error: 'Class 5-A (2026-2027) is full' }]);
  });

  it('treats a class without max_learners as unlimited and passes other rows through', () => {
    const placements = placeLearnersInSchoolClasses([row, {}], [cls('5A', '2026-2027', { max_learners: null, current_learners: 500 })]);
    expect(placements).toEqual([{ classId: '5A' }, { classId: null }]);
  });
});
