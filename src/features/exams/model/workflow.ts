import type { UIExam, UISubjectMarks } from './useExams';

export const subjectMarksComplete = (marks?: UISubjectMarks) => !!marks?.learnerMarks.length &&
  marks.learnerMarks.every(mark => mark.isAbsent || mark.isExempt ||
    (mark.marks != null && Number.isFinite(mark.marks) && mark.marks >= 0 && mark.marks <= marks.totalMarks));

export const timetableHasUnpublishedChanges = (exam: UIExam) => {
  const key = (entries: {date:string;start:string;end:string;room:string;subject:string}[]) => JSON.stringify(entries.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))));
  return !exam.timetablePublishedAt || key(exam.timetable.map(entry=>({date:entry.date,start:entry.startTime.slice(0,5),end:entry.endTime.slice(0,5),room:entry.room||'',subject:entry.subjectName}))) !== key((exam.publishedTimetable||[]).map(entry=>({date:entry.exam_date,start:entry.start_time.slice(0,5),end:entry.end_time.slice(0,5),room:entry.room||'',subject:entry.course_name})));
};

export const examHasEnded = (exam: UIExam, now = Date.now()) => !!exam.timetablePublishedAt &&
  !!exam.publishedTimetable?.length && exam.publishedTimetable.every(entry =>
    Date.parse(`${entry.exam_date}T${entry.end_time}+05:30`) <= now);

export function examReadiness(exam: UIExam) {
  const timetableComplete = exam.subjects.length > 0 && exam.subjects.every(subject =>
    exam.timetable.some(entry => entry.subjectId === subject.id || entry.subjectName === subject.name));
  const assignmentsComplete = timetableComplete && exam.timetable.every(entry =>
    exam.invigilation.some(duty => duty.timetableEntryId === entry.id));
  const marksComplete = assignmentsComplete && exam.subjects.every(subject =>
    subjectMarksComplete(exam.marks.find(marks => marks.subjectId === subject.id)));
  const moderationComplete = marksComplete && exam.marks.every(subject =>
    !subject.learnerMarks.some(mark => mark.moderatedBy || (mark.originalMarks != null && mark.originalMarks !== mark.marks)) || subject.isModerated);
  return { timetableComplete, assignmentsComplete, marksComplete, moderationComplete, marksEntryOpen: assignmentsComplete && !timetableHasUnpublishedChanges(exam) && examHasEnded(exam) };
}
