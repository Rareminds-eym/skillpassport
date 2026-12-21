import {examGrade} from '@/shared/lib/examGrades';
export interface SchoolLearnerResult {
  id: string;
  assessment_id: string;
  assessment_code: string;
  type: string;
  exam_date: string;
  subject_name: string;
  marks_obtained?: number | null;
  total_marks: number;
  percentage?: number | null;
  grade?: string;
  is_pass?: boolean | null;
  is_absent: boolean;
  is_exempt: boolean;
  is_moderated: boolean;
  original_marks?: number | null;
  moderation_reason?: string;
  moderation_date?: string;
}

export interface SchoolResultStats {
  totalExams: number;
  passed: number;
  failed: number;
  absent: number;
  averagePercentage: number;
}

export type ResultOutcome = 'pass' | 'fail' | 'absent' | 'exempt' | 'pending';

export function resultOutcome(result: SchoolLearnerResult): ResultOutcome {
  if (result.is_absent) return 'absent';
  if (result.is_exempt) return 'exempt';
  if (result.marks_obtained == null || !Number.isFinite(result.marks_obtained)) return 'pending';
  return result.is_pass === true ? 'pass' : result.is_pass === false ? 'fail' : 'pending';
}

export function resultPercentage(result: SchoolLearnerResult): number | null {
  if (result.is_absent || result.is_exempt || result.marks_obtained == null ||
    !Number.isFinite(result.marks_obtained) || !Number.isFinite(result.total_marks) || result.total_marks <= 0) return null;
  return result.marks_obtained / result.total_marks * 100;
}

export function resultGrade(result:SchoolLearnerResult):string|null {
  const percentage=resultPercentage(result);
  return percentage===null||result.is_pass==null?null:examGrade(percentage,result.is_pass);
}

export function reportAverage(results: SchoolLearnerResult[]): number | null {
  const percentages = results.map(resultPercentage).filter((value): value is number => value !== null);
  return percentages.length ? percentages.reduce((total, value) => total + value, 0) / percentages.length : null;
}

export function groupResultReports(results: SchoolLearnerResult[]) {
  const groups = new Map<string, SchoolLearnerResult[]>();
  results.forEach(result => groups.set(result.assessment_id, [...(groups.get(result.assessment_id) || []), result]));
  return [...groups.entries()].map(([id, subjects]) => ({
    id,
    name: subjects[0].assessment_code,
    date: subjects.reduce((latest, result) => (result.exam_date || '') > latest ? result.exam_date : latest, ''),
    subjects: [...subjects].sort((left, right) => left.subject_name.localeCompare(right.subject_name)),
  })).sort((left, right) => right.date.localeCompare(left.date) || left.name.localeCompare(right.name));
}

export function filterResultSubjects(results: SchoolLearnerResult[], search: string, outcome: ResultOutcome | 'all') {
  const query = search.trim().toLowerCase();
  return results.filter(result => result.subject_name.toLowerCase().includes(query) &&
    (outcome === 'all' || resultOutcome(result) === outcome));
}

export const formatMarks = (value: number) => new Intl.NumberFormat('en-IN', {maximumFractionDigits: 2}).format(value);

export function reportMonth(date: string) {
  const value = new Date(`${date.slice(0,10)}T00:00:00Z`);
  return Number.isFinite(value.getTime()) ? value.toLocaleDateString('en-IN', {month: 'long', year: 'numeric', timeZone: 'UTC'}) : '';
}
