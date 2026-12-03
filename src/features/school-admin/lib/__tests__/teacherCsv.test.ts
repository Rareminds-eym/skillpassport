import Papa from 'papaparse';
import { describe, expect, it } from 'vitest';
import {
  applyExistingConflicts,
  buildErrorReportCsv,
  buildTeacherTemplateCsv,
  findMissingColumns,
  headerToField,
  mapImportedRowNumber,
  parseSubjects,
  serializeTeacherRows,
  toCsvCell,
  toISODate,
  validateTeacherRecord,
  validateTeacherRecords,
} from '../teacherCsv';

const TODAY = new Date(2026, 11, 2); // 2 Dec 2026

const valid = {
  firstName: 'Priya', lastName: 'Sharma', email: 'Priya.Sharma@Example.com', phone: '+91 9876543210',
  designation: 'Senior Teacher', department: 'Mathematics', qualification: 'M.Sc. Mathematics',
  experienceYears: '8', dateOfBirth: '1988-04-15', subjects: 'Mathematics:advanced:8',
};

describe('headers', () => {
  it('normalizes case, spaces, underscores, BOM and aliases', () => {
    expect(headerToField('﻿First Name')).toBe('firstName');
    expect(headerToField('first_name')).toBe('firstName');
    expect(headerToField('Phone Number')).toBe('phone');
    expect(headerToField('DOB')).toBe('dateOfBirth');
    expect(headerToField('Role')).toBe('teacherRole');
    expect(headerToField('something else')).toBeNull();
  });

  it('lists missing required columns', () => {
    expect(findMissingColumns(['First Name', 'email'])).toEqual(
      expect.arrayContaining(['lastName', 'phone', 'designation', 'department', 'qualification', 'experienceYears', 'dateOfBirth', 'subjects']),
    );
    expect(findMissingColumns(Object.keys(valid))).toEqual([]);
  });
});

describe('dates and subjects', () => {
  it('accepts ISO and DD-MM-YYYY, rejects impossible dates', () => {
    expect(toISODate('1990-08-15')).toBe('1990-08-15');
    expect(toISODate('15-08-1990')).toBe('1990-08-15');
    expect(toISODate('5/8/1990')).toBe('1990-08-05');
    expect(toISODate('31-02-1990')).toBeNull();
    expect(toISODate('08/15/1990')).toBeNull();
    expect(toISODate('yesterday')).toBeNull();
  });

  it('parses subjects with defaults and reports bad ones', () => {
    expect(parseSubjects('Mathematics:advanced:5; Physics').subjects).toEqual([
      { name: 'Mathematics', proficiency: 'advanced', years_experience: 5 },
      { name: 'Physics', proficiency: 'intermediate', years_experience: 0 },
    ]);
    expect(parseSubjects('Maths:guru:2').errors[0]).toMatch(/level must be one of/);
    expect(parseSubjects('Maths:expert:2.5').errors[0]).toMatch(/whole number/);
    expect(parseSubjects('Maths; maths').errors[0]).toMatch(/listed twice/);
  });
});

describe('row validation (same rules as manual onboarding)', () => {
  it('accepts a complete row and normalizes values', () => {
    const row = validateTeacherRecord({ ...valid, gender: 'Female', teacherRole: 'Class Teacher' }, 2, TODAY);
    expect(row.errors).toEqual([]);
    expect(row).toMatchObject({ email: 'priya.sharma@example.com', experienceYears: 8, gender: 'female', teacherRole: 'class_teacher', dateOfBirth: '1988-04-15' });
  });

  it('defaults a blank role to subject_teacher and allows every school role', () => {
    expect(validateTeacherRecord(valid, 2, TODAY).teacherRole).toBe('subject_teacher');
    for (const role of ['principal', 'school_admin', 'it_admin']) {
      expect(validateTeacherRecord({ ...valid, teacherRole: role }, 2, TODAY).errors).toEqual([]);
    }
    expect(validateTeacherRecord({ ...valid, teacherRole: 'janitor' }, 2, TODAY).errors[0]).toMatch(/Teacher role/);
  });

  it.each([
    [{ email: 'bad@' }, /Email format/],
    [{ phone: '12345' }, /10-15 digits/],
    [{ dateOfBirth: '2010-01-01' }, /at least 18/],
    [{ dateOfBirth: '2030-01-01' }, /in the past/],
    [{ dateOfBirth: '1900-01-01' }, /not valid/],
    [{ experienceYears: '5.5' }, /whole number/],
    [{ experienceYears: '30' }, /working age/],
    [{ pincode: '12' }, /5-6 digits/],
    [{ employeeId: 'E1' }, /at least 3/],
    [{ gender: 'unknown' }, /Gender/],
    [{ subjects: '' }, /Subjects is required/],
    [{ subjects: ';;' }, /Subjects is required/],
    [{ designation: '' }, /Designation is required/],
    [{ experienceYears: '' }, /Experience years is required/],
  ])('rejects %o', (override, message) => {
    const row = validateTeacherRecord({ ...valid, ...override }, 2, TODAY);
    expect(row.errors.join(' | ')).toMatch(message);
  });

  it('flags duplicate emails and employee IDs inside the file', () => {
    const rows = validateTeacherRecords([
      { ...valid, employeeId: 'EMP001' },
      { ...valid, email: 'PRIYA.sharma@example.com', employeeId: 'emp001' },
    ], TODAY);
    expect(rows[0].errors).toEqual([]);
    expect(rows[1].rowNumber).toBe(3);
    expect(rows[1].errors).toEqual(['Duplicate email (same as row 2)', 'Duplicate employee ID (same as row 2)']);
  });

  it('marks rows that already exist on the server', () => {
    const [row] = applyExistingConflicts(validateTeacherRecords([{ ...valid, employeeId: 'EMP001' }], TODAY), {
      emails: ['priya.sharma@example.com'],
      employeeIds: ['EMP001'],
    });
    expect(row.errors).toHaveLength(2);
  });
});

describe('CSV output', () => {
  it('template has every column and its example rows pass validation', () => {
    const parsed = Papa.parse<Record<string, string>>(buildTeacherTemplateCsv(), { header: true, skipEmptyLines: true });
    expect(findMissingColumns(parsed.meta.fields ?? [])).toEqual([]);
    expect(parsed.data).toHaveLength(2);
    expect(validateTeacherRecords(parsed.data, TODAY).flatMap((r) => r.errors)).toEqual([]);
  });

  it('serialized rows round-trip through the parser', () => {
    const rows = validateTeacherRecords([{ ...valid, address: '12, "Main" Road' }], TODAY);
    const parsed = Papa.parse<Record<string, string>>(serializeTeacherRows(rows), { header: true, skipEmptyLines: true });
    const again = validateTeacherRecords(parsed.data, TODAY);
    expect(again[0]).toEqual(rows[0]);
  });

  it('keeps every row on one line (the worker parses line by line)', () => {
    const rows = validateTeacherRecords([{ ...valid, address: '12 Main Road\r\nFlat 4\nPune' }], TODAY);
    const csv = serializeTeacherRows(rows);
    expect(csv.split('\n')).toHaveLength(2);
    expect(csv).toContain('12 Main Road Flat 4 Pune');
  });

  it('maps worker row numbers back to spreadsheet lines', () => {
    expect(mapImportedRowNumber(2, [2, 5, 9])).toBe(5);
    expect(mapImportedRowNumber(0, [2, 5])).toBe(0);
    expect(mapImportedRowNumber(3, null)).toBe(3);
    expect(mapImportedRowNumber(7, [2])).toBe(7);
  });

  it('quotes cells and escapes spreadsheet formulas in the error report', () => {
    expect(toCsvCell('a,b')).toBe('"a,b"');
    expect(toCsvCell('=1+1', true)).toBe("'=1+1");
    expect(buildErrorReportCsv([{ row: 2, email: '=cmd', error: 'Already exists' }])).toBe("row,email,error\n2,'=cmd,Already exists");
  });
});
