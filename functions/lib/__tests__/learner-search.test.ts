import { describe, expect, it } from 'vitest';
import { MAX_LEARNER_SEARCH_LENGTH, sanitizeFilterValue, sanitizeLearnerSearch, toSpecializationPattern } from '../learner-search';

describe('sanitizeLearnerSearch', () => {
  it('trims and collapses whitespace', () => {
    expect(sanitizeLearnerSearch('  Riya   Menon ')).toBe('Riya Menon');
  });

  it('keeps characters used in names and emails', () => {
    expect(sanitizeLearnerSearch('riya.menon+1@college-a.edu')).toBe('riya.menon+1@college-a.edu');
    expect(sanitizeLearnerSearch('Zoë Ñúñez')).toBe('Zoë Ñúñez');
  });

  it('removes PostgREST filter syntax so the query cannot be altered', () => {
    expect(sanitizeLearnerSearch('a,college_id.neq.x')).toBe('acollege\\_id.neq.x');
    expect(sanitizeLearnerSearch('x),or(id.not.is.null')).toBe('xorid.not.is.null');
    expect(sanitizeLearnerSearch('"*;\'')).toBeNull();
  });

  it('escapes the ILIKE underscore wildcard and drops %', () => {
    expect(sanitizeLearnerSearch('50%_off')).toBe('50\\_off');
  });

  it('limits length', () => {
    expect(sanitizeLearnerSearch('x'.repeat(150))).toHaveLength(MAX_LEARNER_SEARCH_LENGTH);
  });

  it('returns null for empty or non-string input', () => {
    expect(sanitizeLearnerSearch('')).toBeNull();
    expect(sanitizeLearnerSearch('   ')).toBeNull();
    expect(sanitizeLearnerSearch(undefined)).toBeNull();
    expect(sanitizeLearnerSearch(42)).toBeNull();
  });
});

describe('sanitizeFilterValue', () => {
  it('trims and keeps allowed values unchanged', () => {
    expect(sanitizeFilterValue(' Marketing ')).toBe('Marketing');
    expect(sanitizeFilterValue('A')).toBe('A');
    expect(sanitizeFilterValue('C++')).toBe('C++');
    expect(sanitizeFilterValue('Data.Science')).toBe('Data.Science');
  });

  it('rejects (instead of stripping) values with other characters, so a filter is never widened', () => {
    expect(sanitizeFilterValue('a(b)')).toBeNull();
    expect(sanitizeFilterValue('hr,marketing')).toBeNull();
    expect(sanitizeFilterValue('A;drop')).toBeNull();
  });

  it('rejects empty, too long and non-string values', () => {
    expect(sanitizeFilterValue('')).toBeNull();
    expect(sanitizeFilterValue('   ')).toBeNull();
    expect(sanitizeFilterValue('x'.repeat(MAX_LEARNER_SEARCH_LENGTH + 1))).toBeNull();
    expect(sanitizeFilterValue(3)).toBeNull();
    expect(sanitizeFilterValue(undefined)).toBeNull();
  });
});

describe('toSpecializationPattern', () => {
  it('matches one value inside a comma-separated list', () => {
    expect(toSpecializationPattern('hr')).toBe('(^|,)[[:space:]]*hr[[:space:]]*(,|$)');
  });

  it('brackets the regex characters the allow-list lets through', () => {
    expect(toSpecializationPattern('C++')).toContain('C[+][+]');
    expect(toSpecializationPattern('Data.Science')).toContain('Data[.]Science');
  });

  it('behaves like a token match (checked with an equivalent JS regex)', () => {
    const matches = (value: string, stored: string) =>
      new RegExp(toSpecializationPattern(value).replace(/\[\[:space:\]\]/g, '\\s'), 'i').test(stored);
    expect(matches('hr', 'hr, Marketing')).toBe(true);
    expect(matches('marketing', 'hr, Marketing')).toBe(true);
    expect(matches('hr', 'HRM')).toBe(false);
    expect(matches('Data.Science', 'DataXScience')).toBe(false);
  });
});
