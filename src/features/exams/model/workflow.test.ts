import { describe, expect, it } from 'vitest';
import { examReadiness, subjectMarksComplete } from './workflow';
import { examResultsCsv } from './resultsExport';
import type { UIExam } from './useExams';

const exam = (): UIExam => ({
  id: 'exam', name: 'Term exam', type: 'term_exam', grade: '10', academicYear: '2026-2027',
  startDate: '2026-12-01', endDate: '2026-12-10', status: 'draft', createdBy: 'admin', createdAt: '',
  subjects: [{ id: 'math', name: 'Mathematics', totalMarks: 50, passingMarks: 20, duration: 60 }],
  timetable: [{ id: 'session', subjectId: 'math', subjectName: 'Mathematics', date: '2026-12-01', startTime: '09:00', endTime: '10:00' }],
  invigilation: [{ id: 'duty', timetableEntryId: 'session', teacherId: 'teacher', teacherName: 'Teacher', room: 'A1', date: '2026-12-01', startTime: '09:00', endTime: '10:00' }],
  marks: [{ subjectId: 'math', subjectName: 'Mathematics', totalMarks: 50, learnerMarks: [
    { learnerId: 'learner', learnerName: 'Learner', rollNumber: '1', marks: 0, isAbsent: false, isExempt: false },
  ] }],
});

describe('exam workflow readiness', () => {
  it('allows admin marks without a marks-entry teacher assignment or submission',()=>{expect(examReadiness(exam()).assignmentsComplete).toBe(true);expect(examReadiness(exam()).marksComplete).toBe(true);});
  it('exports zero, absent and exempt results without corrupting CSV names', () => {
    const value = exam(); value.marks[0].learnerMarks[0].learnerName = 'Learner, One';
    expect(examResultsCsv(value)).toContain('"Learner, One","Mathematics","0"');
    value.marks[0].learnerMarks[0].isAbsent = true;
    expect(examResultsCsv(value)).toContain('"Absent"');
    value.marks[0].learnerMarks[0].isAbsent = false; value.marks[0].learnerMarks[0].isExempt = true;
    expect(examResultsCsv(value)).toContain('"Exempt"');
  });
  it('retains a zero mark as a completed result', () => expect(examReadiness(exam()).moderationComplete).toBe(true));
  it('does not treat a partial timetable as ready for marks', () => {
    const value = exam(); value.subjects.push({ ...value.subjects[0], id: 'english', name: 'English' });
    expect(examReadiness(value).assignmentsComplete).toBe(false);
  });
  it('requires every learner mark or an absent/exempt status', () => {
    const value = exam(); value.marks[0].learnerMarks[0].marks = null;
    expect(examReadiness(value).marksComplete).toBe(false);
    value.marks[0].learnerMarks[0].isExempt = true;
    expect(examReadiness(value).marksComplete).toBe(true);
  });
  it('blocks an empty roster and marks outside the configured subject total', () => {
    expect(subjectMarksComplete({ ...exam().marks[0], learnerMarks: [] })).toBe(false);
    const value = exam(); value.marks[0].learnerMarks[0].marks = 51;
    expect(examReadiness(value).marksComplete).toBe(false);
  });
  it('requires approval after moderation, including moderation from zero', () => {
    const value = exam(); value.marks[0].learnerMarks[0].originalMarks = 0;
    value.marks[0].learnerMarks[0].marks = 5;
    expect(examReadiness(value).moderationComplete).toBe(false);
    value.marks[0].isModerated = true;
    expect(examReadiness(value).moderationComplete).toBe(true);
  });
});
