export interface SchoollearnerExam {
  id: string;
  assessment_id: string;
  assessment_code: string;
  type: string;
  subject_name: string;
  exam_date: string;
  start_time: string;
  end_time: string;
  duration_minutes: number;
  total_marks: number;
  room?: string;
  instructions?: string;
}

export interface SchoolGroupedExam {
  assessment_id: string;
  assessment_code: string;
  type: string;
  overall_total_marks: number;
  instructions?: string;
  subjects: SchoollearnerExam[];
}

export interface CalendarExam extends SchoollearnerExam {
  key: string;
  examName: string;
}

export function flattenExamCalendar(exams: SchoolGroupedExam[]): CalendarExam[] {
  return exams.flatMap(exam => exam.subjects.map(subject => ({
    ...subject,
    key: `${exam.assessment_id}:${subject.id}`,
    assessment_id: exam.assessment_id,
    examName: exam.assessment_code,
    type: exam.type,
    instructions: subject.instructions || exam.instructions,
  }))).sort((left, right) => `${left.exam_date}T${left.start_time}`.localeCompare(`${right.exam_date}T${right.start_time}`));
}

export function schoolDateKey(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit'}).format(now);
}

export function monthDates(month: string): string[] {
  const [year, number] = month.split('-').map(Number);
  const first = new Date(Date.UTC(year, number - 1, 1));
  const offset = (first.getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(year, number, 0)).getUTCDate();
  return Array.from({length: Math.ceil((offset + days) / 7) * 7}, (_, index) =>
    new Date(Date.UTC(year, number - 1, 1 - offset + index)).toISOString().slice(0, 10));
}

export function shiftMonth(month: string, direction: number) {
  const [year, number] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number - 1 + direction, 1)).toISOString().slice(0, 7);
}

export function calendarDateLabel(date: string, weekday = false) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-IN', {
    timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric', ...(weekday ? {weekday: 'long'} : {}),
  });
}

export function calendarTimeLabel(time: string) {
  const [hour, minute] = time.split(':');
  const hours = Number(hour);
  return `${hours % 12 || 12}:${minute} ${hours >= 12 ? 'PM' : 'AM'}`;
}

export const examTypeLabel = (value: string) => value.replace(/_/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase());
export const examStarts = (exam: CalendarExam) => Date.parse(`${exam.exam_date}T${exam.start_time}+05:30`);
export const examEnds = (exam: CalendarExam) => Date.parse(`${exam.exam_date}T${exam.end_time}+05:30`);

export function filterCalendarExams(exams: CalendarExam[], filters: {
  search: string; type: string; subject: string; status: string;
}, now = Date.now()) {
  const search = filters.search.trim().toLowerCase();
  return exams.filter(exam =>
    (!search || `${exam.examName} ${exam.subject_name} ${exam.room || ''}`.toLowerCase().includes(search)) &&
    (!filters.type || exam.type === filters.type) &&
    (!filters.subject || exam.subject_name === filters.subject) &&
    (filters.status === 'all' || (filters.status === 'ongoing'
      ? examStarts(exam) <= now && examEnds(exam) >= now
      : examEnds(exam) >= now)));
}
