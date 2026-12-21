import type {SupabaseClient} from '@supabase/supabase-js';
export type ExamAttendanceStatus='present'|'absent'|'exempt';
export interface AttendanceRow {session_id:string;learner_id:string;status:ExamAttendanceStatus}
export function subjectAttendance(sessionIds:string[],learnerIds:string[],rows:AttendanceRow[]) {
  return learnerIds.map(learnerId=>{
    const statuses=sessionIds.map(id=>rows.find(row=>row.session_id===id&&row.learner_id===learnerId)?.status);
    const status:ExamAttendanceStatus|null=!statuses.length||statuses.some(value=>!value)?null:statuses.includes('absent')?'absent':statuses.every(value=>value==='exempt')?'exempt':'present';
    return {learner_id:learnerId,status};
  });
}
export async function examAttendanceRows(db:SupabaseClient,examId:string) {
  const rows:AttendanceRow[]=[];
  for(let offset=0;;offset+=500){
    const {data,error}=await db.from('attendance_records').select('session_id,learner_id,status').eq('assessment_id',examId).order('session_id').order('learner_id').range(offset,offset+499);
    if(error)throw error;
    rows.push(...data.map(row=>({...row,status:row.status==='excused'?'exempt':row.status})));if(data.length<500)return rows;
  }
}
