/**
 * Rules for placing a bulk-imported school learner into an existing class.
 * Shared by the CSV preview (browser), the bulk-upload check and the learner sync (server),
 * so all three accept and reject exactly the same rows.
 */
export interface SchoolClassSeats {
  id: string;
  grade: string;
  section: string | null;
  academic_year: string;
  max_learners?: number | null;
  current_learners?: number | null;
}

export interface ClassPlacementInput {
  grade?: unknown;
  section?: unknown;
  academicYear?: unknown;
}

/** `classId` null with no `error`: the row names no class and is enrolled without one. */
export type ClassPlacement = { classId: string | null; error?: undefined } | { classId: null; error: string };

const text = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '');
const same = (a: unknown, b: unknown) => text(a).toLowerCase() === text(b).toLowerCase();

/** "2026-27", "2026-2027" and "2026/27" all become "2026-2027"; anything else is null. */
export function normalizeAcademicYear(value: unknown): string | null {
  const match = /^(\d{4})\s*[-/]\s*(\d{2}|\d{4})$/.exec(text(value));
  if (!match) return null;
  const start = Number(match[1]);
  const end = start + 1;
  const given = Number(match[2]);
  return given === (match[2].length === 2 ? end % 100 : end) ? `${start}-${end}` : null;
}

/** Finds the one class with this grade, section and academic year. Seats are not checked here. */
export function matchSchoolClass(input: ClassPlacementInput, classes: readonly SchoolClassSeats[]): ClassPlacement {
  const grade = text(input.grade);
  const section = text(input.section);
  if (!grade && !section) return { classId: null };
  if (!section) return { classId: null, error: 'Section is required when grade is provided' };
  if (!grade) return { classId: null, error: 'Grade is required when section is provided' };

  const name = `${grade}-${section}`;
  const year = normalizeAcademicYear(input.academicYear);
  if (!text(input.academicYear)) return { classId: null, error: `Academic year is required for class ${name}` };
  if (!year) return { classId: null, error: 'Invalid academic year. Use YYYY-YYYY, for example 2026-2027' };

  const sameClass = classes.filter((c) => same(c.grade, grade) && same(c.section, section));
  if (!sameClass.length) return { classId: null, error: `Class ${name} does not exist. Please create the class first.` };
  const matches = sameClass.filter((c) => normalizeAcademicYear(c.academic_year) === year);
  if (!matches.length) return { classId: null, error: `Class ${name} does not exist for academic year ${year}` };
  if (matches.length > 1) return { classId: null, error: `More than one class ${name} exists for academic year ${year}` };
  return { classId: matches[0].id };
}

/**
 * Places rows in order and rejects the rows that do not fit in the class's free seats.
 * A class without `max_learners` has no limit, as in class management.
 */
export function placeLearnersInSchoolClasses(
  rows: readonly ClassPlacementInput[],
  classes: readonly SchoolClassSeats[],
): ClassPlacement[] {
  const taken = new Map<string, number>();
  return rows.map((row) => {
    const placement = matchSchoolClass(row, classes);
    const cls = classes.find((c) => c.id === placement.classId);
    if (!cls) return placement;
    const used = taken.get(cls.id) ?? cls.current_learners ?? 0;
    if (cls.max_learners != null && used >= cls.max_learners) {
      return { classId: null, error: `Class ${text(cls.grade)}-${text(cls.section)} (${text(cls.academic_year)}) is full` };
    }
    taken.set(cls.id, used + 1);
    return placement;
  });
}
