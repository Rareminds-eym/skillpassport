import * as Papa from 'papaparse';

export type ExamAttendanceStatus = 'present' | 'absent' | 'exempt' | '';
type Learner = {id: string; name: string; email?: string; roll_number?: string; admission_number?: string};
const attendanceColumn = 'Attendance (P=Present, A=Absent)';
const columns = ['Roll', 'Learner', 'Email', attendanceColumn];

export function downloadAttendanceCsv(learners: Learner[], values: Record<string, ExamAttendanceStatus>) {
  return '\uFEFF' + Papa.unparse({fields: columns, data: learners.map(learner => [
    learner.roll_number || learner.admission_number || '', learner.name, learner.email || '', values[learner.id]==='present'?'P':values[learner.id]==='absent'?'A':'',
  ])}, {escapeFormulae: true});
}

export function parseAttendanceCsv(source: string, learners: Learner[]): Record<string, ExamAttendanceStatus> {
  const parsed = Papa.parse<Record<string, string>>(source, {header: true, skipEmptyLines: 'greedy', transformHeader: header => {const name=header.replace(/^\uFEFF/, '').trim();return name===attendanceColumn?'Attendance':name;}});
  if (parsed.errors.length) throw new Error('The CSV could not be read. Use the downloaded template and keep its columns unchanged.');
  if (!['Roll', 'Learner', 'Email', 'Attendance'].every(column => parsed.meta.fields?.includes(column))) throw new Error('Missing CSV columns. Download the attendance CSV and edit only the Attendance column.');
  if (!parsed.data.length) throw new Error('The CSV contains no learners.');
  const byEmail = new Map<string, string>();
  for (const learner of learners) {
    const email = learner.email?.trim().toLowerCase();
    if (!email) continue;
    if (byEmail.has(email)) throw new Error('Multiple learners have the same email. Ask your administrator to correct their email addresses.');
    byEmail.set(email, learner.id);
  }
  const values: Record<string, ExamAttendanceStatus> = {};
  parsed.data.forEach((row, index) => {
    const line = index + 2, email = row.Email?.trim().toLowerCase(), rawStatus = row.Attendance?.trim().toLowerCase();
    const status = ({p:'present',a:'absent'} as Record<string,string>)[rawStatus] || rawStatus;
    const id = byEmail.get(email);
    if (!id) throw new Error(`Row ${line}: email does not match a learner assigned to this exam.`);
    if (Object.prototype.hasOwnProperty.call(values, id)) throw new Error(`Row ${line}: duplicate learner. Keep one row per learner.`);
    if (!['present', 'absent'].includes(status)) throw new Error(`Row ${line}: attendance must be P (present) or A (absent).`);
    values[id] = status as ExamAttendanceStatus;
  });
  return values;
}
