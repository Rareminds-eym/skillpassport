/**
 * Teacher bulk CSV import: column definitions, template, parsing and validation.
 *
 * Pure functions only (no React, no network) so the rules are easy to test and
 * reuse. The rules mirror the manual Teacher Onboarding form
 * (TeacherOnboarding.tsx handleSubmit), minus documents, which cannot travel in
 * a CSV. The SSO worker re-validates every row server-side; this module exists
 * for a fast, clear preview.
 */

export const TEACHER_ROLES = ['subject_teacher', 'class_teacher', 'it_admin', 'principal', 'school_admin'] as const;
export type TeacherRole = (typeof TEACHER_ROLES)[number];

export const PROFICIENCY_LEVELS = ['beginner', 'intermediate', 'advanced', 'expert'] as const;
export type Proficiency = (typeof PROFICIENCY_LEVELS)[number];

export const GENDERS = ['male', 'female', 'other', 'prefer_not_to_say'] as const;
export type Gender = (typeof GENDERS)[number];

export const MAX_TEACHER_ROWS = 500;
const MAX_EXPERIENCE_YEARS = 50;

export interface SubjectExpertise {
  name: string;
  proficiency: Proficiency;
  years_experience: number;
}

/** Canonical field keys. The normalized header (lowercase, alphanumeric only) equals the key lowercased. */
export type TeacherField =
  | 'firstName' | 'lastName' | 'email' | 'phone' | 'designation' | 'department' | 'qualification'
  | 'specialization' | 'experienceYears' | 'employeeId' | 'gender' | 'address' | 'city' | 'state'
  | 'country' | 'pincode' | 'dateOfBirth' | 'teacherRole' | 'subjects';

export interface TeacherCsvColumn {
  field: TeacherField;
  required: boolean;
  /** Short help text shown in the column guide. */
  hint: string;
  /** Values for the two example rows of the template. */
  examples: readonly [string, string];
}

export const TEACHER_CSV_COLUMNS: readonly TeacherCsvColumn[] = [
  { field: 'firstName', required: true, hint: 'Up to 100 characters', examples: ['Priya', 'Rahul'] },
  { field: 'lastName', required: true, hint: 'Up to 100 characters', examples: ['Sharma', 'Verma'] },
  { field: 'email', required: true, hint: 'Must be unique', examples: ['priya.sharma@example.com', 'rahul.verma@example.com'] },
  { field: 'phone', required: true, hint: '10-15 digits, e.g. +91 9876543210', examples: ['+91 9876543210', '9876543211'] },
  { field: 'designation', required: true, hint: 'e.g. Senior Teacher', examples: ['Senior Teacher', 'Teacher'] },
  { field: 'department', required: true, hint: 'e.g. Science', examples: ['Mathematics', 'Science'] },
  { field: 'qualification', required: true, hint: 'e.g. M.Sc. Mathematics', examples: ['M.Sc. Mathematics', 'B.Ed. Physics'] },
  { field: 'specialization', required: false, hint: 'e.g. Applied Mathematics', examples: ['Applied Mathematics', ''] },
  { field: 'experienceYears', required: true, hint: 'Whole number 0-50 (use 0 for none)', examples: ['8', '0'] },
  { field: 'employeeId', required: false, hint: 'At least 3 characters, unique in your school', examples: ['EMP001', 'EMP002'] },
  { field: 'gender', required: false, hint: GENDERS.join(' | '), examples: ['female', 'male'] },
  { field: 'address', required: false, hint: 'Full address', examples: ['12 MG Road', ''] },
  { field: 'city', required: false, hint: 'e.g. Mumbai', examples: ['Mumbai', 'Pune'] },
  { field: 'state', required: false, hint: 'e.g. Maharashtra', examples: ['Maharashtra', 'Maharashtra'] },
  { field: 'country', required: false, hint: 'e.g. India', examples: ['India', 'India'] },
  { field: 'pincode', required: false, hint: '5-6 digits', examples: ['400001', '411001'] },
  { field: 'dateOfBirth', required: true, hint: 'YYYY-MM-DD or DD-MM-YYYY; age 18-100', examples: ['1988-04-15', '20-11-1996'] },
  { field: 'teacherRole', required: false, hint: `${TEACHER_ROLES.join(' | ')} (blank = subject_teacher)`, examples: ['subject_teacher', 'class_teacher'] },
  {
    field: 'subjects',
    required: true,
    hint: `Name:level:years separated by ";" (level = ${PROFICIENCY_LEVELS.join(' | ')})`,
    examples: ['Mathematics:advanced:8; Statistics:intermediate:3', 'Physics'],
  },
];

export const REQUIRED_TEACHER_FIELDS: readonly TeacherField[] = TEACHER_CSV_COLUMNS.filter((c) => c.required).map((c) => c.field);

/** Alternative header spellings people commonly use (already normalized). */
const HEADER_ALIASES: Record<string, TeacherField> = {
  phonenumber: 'phone',
  contactnumber: 'phone',
  mobile: 'phone',
  dob: 'dateOfBirth',
  role: 'teacherRole',
  subjectexpertise: 'subjects',
  experience: 'experienceYears',
  totalexperience: 'experienceYears',
  totalexperienceyears: 'experienceYears',
};

const FIELD_BY_NORMALIZED_HEADER: Record<string, TeacherField> = {
  ...Object.fromEntries(TEACHER_CSV_COLUMNS.map((c) => [c.field.toLowerCase(), c.field])),
  ...HEADER_ALIASES,
};

/** Normalize a header the same way the SSO worker does: strip BOM, trim, lowercase, keep a-z0-9. */
export function normalizeHeader(header: string): string {
  return header.replace(/^﻿/, '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Map a raw header to its canonical field, or null when the column is unknown (ignored). */
export function headerToField(header: string): TeacherField | null {
  return FIELD_BY_NORMALIZED_HEADER[normalizeHeader(header)] ?? null;
}

/** Required columns that are missing from the uploaded file's headers. */
export function findMissingColumns(headers: readonly string[]): TeacherField[] {
  const present = new Set(headers.map(headerToField).filter((f): f is TeacherField => f !== null));
  return REQUIRED_TEACHER_FIELDS.filter((field) => !present.has(field));
}

export interface TeacherImportRow {
  /** Line number in the spreadsheet (header is line 1). */
  rowNumber: number;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  designation: string;
  department: string;
  qualification: string;
  specialization: string;
  experienceYears: number | null;
  employeeId: string;
  gender: Gender | '';
  address: string;
  city: string;
  state: string;
  country: string;
  pincode: string;
  /** ISO YYYY-MM-DD, or '' when missing/invalid. */
  dateOfBirth: string;
  teacherRole: TeacherRole;
  subjects: SubjectExpertise[];
  errors: string[];
}

const EMAIL_REGEX = /^(?!.*\.\.)[^\s@]+@[^\s@]+\.[a-zA-Z]{2,}$/;
const PHONE_FORMAT_REGEX = /^[+]?[\d\s\-()]{10,15}$/;

/** DD-MM-YYYY, DD/MM/YYYY or YYYY-MM-DD -> YYYY-MM-DD; null when not a real calendar date. */
export function toISODate(value: string): string | null {
  const trimmed = value.trim();
  let year: number, month: number, day: number;
  const iso = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  const dmy = trimmed.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (iso) [year, month, day] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (dmy) [year, month, day] = [Number(dmy[3]), Number(dmy[2]), Number(dmy[1])];
  else return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Whole years between an ISO birth date and `today`. */
export function ageInYears(isoDate: string, today: Date): number {
  const [y, m, d] = isoDate.split('-').map(Number);
  let age = today.getFullYear() - y;
  if (today.getMonth() + 1 < m || (today.getMonth() + 1 === m && today.getDate() < d)) age -= 1;
  return age;
}

/** "Mathematics:advanced:5; Physics" -> subject expertise list (defaults: intermediate, 0 years). */
export function parseSubjects(raw: string): { subjects: SubjectExpertise[]; errors: string[] } {
  const subjects: SubjectExpertise[] = [];
  const errors: string[] = [];
  for (const part of raw.split(/[;\n]/).map((p) => p.trim()).filter(Boolean)) {
    const [namePart = '', levelPart = '', yearsPart = ''] = part.split(':').map((p) => p.trim());
    if (!namePart) {
      errors.push(`Subject "${part}" has no name`);
      continue;
    }
    const level = (levelPart || 'intermediate').toLowerCase();
    if (!(PROFICIENCY_LEVELS as readonly string[]).includes(level)) {
      errors.push(`Subject "${namePart}": level must be one of ${PROFICIENCY_LEVELS.join(', ')}`);
      continue;
    }
    const years = yearsPart === '' ? 0 : Number(yearsPart);
    if (!Number.isInteger(years) || years < 0 || years > MAX_EXPERIENCE_YEARS) {
      errors.push(`Subject "${namePart}": years must be a whole number 0-${MAX_EXPERIENCE_YEARS}`);
      continue;
    }
    if (subjects.some((s) => s.name.toLowerCase() === namePart.toLowerCase())) {
      errors.push(`Subject "${namePart}" is listed twice`);
      continue;
    }
    subjects.push({ name: namePart.slice(0, 100), proficiency: level as Proficiency, years_experience: years });
  }
  return { subjects, errors };
}

/** Lowercase and turn spaces/hyphens into underscores: "Subject Teacher" -> "subject_teacher". */
function toEnumValue(value: string): string {
  return value.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

function maxLength(errors: string[], label: string, value: string, max: number): void {
  if (value.length > max) errors.push(`${label} must be at most ${max} characters`);
}

/**
 * Validate one CSV record (keys = raw headers) and map it to a typed row.
 * `rowNumber` is the spreadsheet line (data starts at 2).
 */
export function validateTeacherRecord(record: Record<string, unknown>, rowNumber: number, today: Date = new Date()): TeacherImportRow {
  const value: Partial<Record<TeacherField, string>> = {};
  for (const [header, cell] of Object.entries(record)) {
    const field = headerToField(header);
    if (field && value[field] === undefined) value[field] = String(cell ?? '').trim();
  }
  const get = (field: TeacherField) => value[field] ?? '';
  const errors: string[] = [];

  const labels: Record<TeacherField, string> = {
    firstName: 'First name', lastName: 'Last name', email: 'Email', phone: 'Phone', designation: 'Designation',
    department: 'Department', qualification: 'Qualification', specialization: 'Specialization',
    experienceYears: 'Experience years', employeeId: 'Employee ID', gender: 'Gender', address: 'Address',
    city: 'City', state: 'State', country: 'Country', pincode: 'Pincode', dateOfBirth: 'Date of birth',
    teacherRole: 'Teacher role', subjects: 'Subjects',
  };
  for (const field of REQUIRED_TEACHER_FIELDS) {
    if (!get(field)) errors.push(`${labels[field]} is required`);
  }

  const email = get('email').toLowerCase();
  if (email && !EMAIL_REGEX.test(email)) errors.push('Email format is invalid');

  const phone = get('phone');
  if (phone) {
    const digits = phone.replace(/\D/g, '').length;
    if (digits < 10 || digits > 15 || !PHONE_FORMAT_REGEX.test(phone)) errors.push('Phone must have 10-15 digits');
  }

  let dateOfBirth = '';
  let age: number | null = null;
  if (get('dateOfBirth')) {
    const iso = toISODate(get('dateOfBirth'));
    if (!iso) errors.push('Date of birth must be YYYY-MM-DD or DD-MM-YYYY');
    else {
      age = ageInYears(iso, today);
      const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
      if (iso >= todayIso) errors.push('Date of birth must be in the past');
      else if (age < 18) errors.push('Teacher must be at least 18 years old');
      else if (age > 100) errors.push('Date of birth is not valid');
      dateOfBirth = iso;
    }
  }

  let experienceYears: number | null = null;
  if (get('experienceYears')) {
    const n = Number(get('experienceYears'));
    if (!Number.isInteger(n) || n < 0 || n > MAX_EXPERIENCE_YEARS) errors.push(`Experience years must be a whole number 0-${MAX_EXPERIENCE_YEARS}`);
    else {
      experienceYears = n;
      if (age !== null && age >= 18 && n > age - 18) errors.push('Experience years cannot exceed working age (age - 18)');
    }
  }

  const pincode = get('pincode');
  if (pincode && !/^\d{5,6}$/.test(pincode)) errors.push('Pincode must be 5-6 digits');

  const employeeId = get('employeeId');
  if (employeeId && employeeId.length < 3) errors.push('Employee ID must be at least 3 characters');
  maxLength(errors, 'Employee ID', employeeId, 50);

  const genderRaw = get('gender');
  const gender = genderRaw ? toEnumValue(genderRaw) : '';
  if (gender && !(GENDERS as readonly string[]).includes(gender)) errors.push(`Gender must be one of ${GENDERS.join(', ')}`);

  const roleRaw = get('teacherRole');
  const role = roleRaw ? toEnumValue(roleRaw) : 'subject_teacher';
  if (!(TEACHER_ROLES as readonly string[]).includes(role)) errors.push(`Teacher role must be one of ${TEACHER_ROLES.join(', ')}`);

  const parsedSubjects = parseSubjects(get('subjects'));
  errors.push(...parsedSubjects.errors);
  if (get('subjects') && parsedSubjects.subjects.length === 0 && parsedSubjects.errors.length === 0) errors.push('Subjects is required');

  maxLength(errors, 'First name', get('firstName'), 100);
  maxLength(errors, 'Last name', get('lastName'), 100);
  maxLength(errors, 'Email', email, 255);
  maxLength(errors, 'Phone', phone, 20);
  maxLength(errors, 'Designation', get('designation'), 100);
  maxLength(errors, 'Department', get('department'), 100);
  maxLength(errors, 'Qualification', get('qualification'), 255);
  maxLength(errors, 'Specialization', get('specialization'), 100);
  maxLength(errors, 'City', get('city'), 100);
  maxLength(errors, 'State', get('state'), 100);
  maxLength(errors, 'Country', get('country'), 100);

  return {
    rowNumber,
    firstName: get('firstName'),
    lastName: get('lastName'),
    email,
    phone,
    designation: get('designation'),
    department: get('department'),
    qualification: get('qualification'),
    specialization: get('specialization'),
    experienceYears,
    employeeId,
    gender: (GENDERS as readonly string[]).includes(gender) ? (gender as Gender) : '',
    address: get('address'),
    city: get('city'),
    state: get('state'),
    country: get('country'),
    pincode,
    dateOfBirth,
    teacherRole: (TEACHER_ROLES as readonly string[]).includes(role) ? (role as TeacherRole) : 'subject_teacher',
    subjects: parsedSubjects.subjects,
    errors,
  };
}

/** Validate every record and flag duplicate emails / employee IDs inside the same file. */
export function validateTeacherRecords(records: readonly Record<string, unknown>[], today: Date = new Date()): TeacherImportRow[] {
  const rows = records.map((record, index) => validateTeacherRecord(record, index + 2, today));
  const seenEmails = new Map<string, number>();
  const seenEmployeeIds = new Map<string, number>();
  for (const row of rows) {
    if (row.email) {
      const first = seenEmails.get(row.email);
      if (first !== undefined) row.errors.push(`Duplicate email (same as row ${first})`);
      else seenEmails.set(row.email, row.rowNumber);
    }
    if (row.employeeId) {
      const key = row.employeeId.toLowerCase();
      const first = seenEmployeeIds.get(key);
      if (first !== undefined) row.errors.push(`Duplicate employee ID (same as row ${first})`);
      else seenEmployeeIds.set(key, row.rowNumber);
    }
  }
  return rows;
}

/** Mark rows whose email / employee ID already exists in the system (server precheck result). */
export function applyExistingConflicts(
  rows: readonly TeacherImportRow[],
  existing: { emails: readonly string[]; employeeIds: readonly string[] },
): TeacherImportRow[] {
  const emails = new Set(existing.emails.map((e) => e.toLowerCase()));
  const employeeIds = new Set(existing.employeeIds.map((e) => e.toLowerCase()));
  return rows.map((row) => {
    const extra: string[] = [];
    if (row.email && emails.has(row.email)) extra.push('A teacher or user with this email already exists');
    if (row.employeeId && employeeIds.has(row.employeeId.toLowerCase())) extra.push('This employee ID is already used in your school');
    return extra.length ? { ...row, errors: [...row.errors, ...extra] } : row;
  });
}

/** Quote a CSV cell when needed. With `escapeFormulas`, cells starting with = + - @ are prefixed with ' (safe for Excel). */
export function toCsvCell(value: string | number | null | undefined, escapeFormulas = false): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (escapeFormulas && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function subjectsToCsv(subjects: readonly SubjectExpertise[]): string {
  return subjects.map((s) => `${s.name}:${s.proficiency}:${s.years_experience}`).join('; ');
}

const CSV_HEADER = TEACHER_CSV_COLUMNS.map((c) => c.field).join(',');

/** Downloadable template: header + two example rows. */
export function buildTeacherTemplateCsv(): string {
  const example = (i: 0 | 1) => TEACHER_CSV_COLUMNS.map((c) => toCsvCell(c.examples[i])).join(',');
  return [CSV_HEADER, example(0), example(1)].join('\n') + '\n';
}

/**
 * Canonical CSV of valid rows, sent to the server (the SSO worker re-validates it).
 * Line breaks inside cells become spaces: the worker's parser reads one row per line.
 * The worker numbers rows by their position in this file (1 = first teacher);
 * use mapImportedRowNumber() to show the admin's original spreadsheet line.
 */
export function serializeTeacherRows(rows: readonly TeacherImportRow[]): string {
  const oneLine = (value: string | number | null) => (typeof value === 'string' ? value.replace(/\s*[\r\n]+\s*/g, ' ') : value);
  const lines = rows.map((r) => {
    const cells: Record<TeacherField, string | number | null> = {
      firstName: r.firstName, lastName: r.lastName, email: r.email, phone: r.phone, designation: r.designation,
      department: r.department, qualification: r.qualification, specialization: r.specialization,
      experienceYears: r.experienceYears, employeeId: r.employeeId, gender: r.gender, address: r.address,
      city: r.city, state: r.state, country: r.country, pincode: r.pincode, dateOfBirth: r.dateOfBirth,
      teacherRole: r.teacherRole, subjects: subjectsToCsv(r.subjects),
    };
    return TEACHER_CSV_COLUMNS.map((c) => toCsvCell(oneLine(cells[c.field]))).join(',');
  });
  return [CSV_HEADER, ...lines].join('\n');
}

/**
 * Worker row number (position among the sent rows, 0 = whole-batch issue) ->
 * the admin's spreadsheet line, when the sent rows are known.
 */
export function mapImportedRowNumber(workerRow: number, sentRowNumbers: readonly number[] | null): number {
  if (workerRow < 1 || !sentRowNumbers) return workerRow;
  return sentRowNumbers[workerRow - 1] ?? workerRow;
}

export interface TeacherImportFailure {
  row: number;
  email: string;
  error: string;
}

/** Error report for download; formula-escaped because it is opened in spreadsheet apps. */
export function buildErrorReportCsv(failures: readonly TeacherImportFailure[]): string {
  return ['row,email,error', ...failures.map((f) => [f.row, f.email, f.error].map((v) => toCsvCell(v, true)).join(','))].join('\n');
}

/** Trigger a browser download of CSV text. */
export function downloadCsv(filename: string, csv: string): void {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
