import {apiPost} from '@/shared/api/apiClient';
import type {Assessment,ExamTimetable,InvigilatorAssignment} from '@/features/assessment/api/examsService';

export interface TeacherExamDuty extends InvigilatorAssignment {can_mark_attendance:boolean;exam_timetable:ExamTimetable&{assessments:Assessment}}
export interface TeacherExamList {teacher:{id:string;first_name:string;last_name:string};duties:TeacherExamDuty[]}
async function action<T>(operation:string,params:Record<string,unknown>={}) {
  const response=await apiPost<{data:T}>('/exams/actions',{action:`school-teacher-${operation}`,...params});return response.data;
}
export interface TeacherAttendanceWorkspace {
 exam:Assessment;session:ExamTimetable;canMarkAttendance?:boolean;attendanceOwnerId?:string;learners:{id:string;name:string;email?:string;roll_number?:string;admission_number?:string;grade?:string;section?:string}[];
 attendance:{learner_id:string;status:'present'|'absent'|'exempt'}[];readOnly:boolean;reason:string;
}
export const teacherExamService={
  attendance:(sessionId:string)=>action<TeacherAttendanceWorkspace>('attendance',{sessionId}),
  saveAttendance:(sessionId:string,entries:{learner_id:string;status:string}[])=>action('save-attendance',{sessionId,entries}),
  list:()=>action<TeacherExamList>('list'),
};
