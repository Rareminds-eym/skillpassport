import { describe, expect, it } from 'vitest';
import { MAX_LEARNER_SEARCH_LENGTH, sanitizeLearnerSearch } from '../learner-search';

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
