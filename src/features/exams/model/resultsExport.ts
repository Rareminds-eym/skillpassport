import type { UIExam } from './useExams';

const csvCell = (value: string | number) => {
  const text = String(value);
  const safe = /^[=+@-]/.test(text) && typeof value === 'string' ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
};
export function examResultsCsv(exam: UIExam) {
  const rows: (string | number)[][] = [['Roll No', 'Learner Name', 'Subject', 'Marks']];
  exam.marks.forEach(subject => subject.learnerMarks.forEach(learner => rows.push([
    learner.rollNumber, learner.learnerName, subject.subjectName,
    learner.isAbsent ? 'Absent' : learner.isExempt ? 'Exempt' : learner.marks ?? '',
  ])));
  return rows.map(row => row.map(csvCell).join(',')).join('\r\n');
}
export function downloadExamResults(exam: UIExam) {
  const url = URL.createObjectURL(new Blob([examResultsCsv(exam)], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url; link.download = `${exam.name.replace(/\s+/g, '_')}_results.csv`;
  link.click(); URL.revokeObjectURL(url);
}
