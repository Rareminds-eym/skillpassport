import {useEffect,useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {ArrowPathIcon,ClipboardDocumentListIcon} from '@heroicons/react/24/outline';
import {teacherExamService} from '../api/teacherExamService';
import TeacherAttendanceDialog from './TeacherAttendanceDialog';
const displayDate=(date:string)=>new Intl.DateTimeFormat('en-IN',{day:'numeric',month:'short',year:'numeric',weekday:'short',timeZone:'Asia/Kolkata'}).format(new Date(`${date}T12:00:00+05:30`));
const displayTime=(time:string)=>{const [h,m]=time.split(':');return `${Number(h)%12||12}:${m} ${Number(h)>=12?'PM':'AM'}`;};
export default function ExamInvigilationAttendance(){
 const list=useQuery({queryKey:['teacher-exams'],queryFn:teacherExamService.list,refetchOnWindowFocus:true});
 const [attendanceSession,setAttendanceSession]=useState<string|null>(null);
 const [,setClock]=useState(0);
 useEffect(()=>{const timer=window.setInterval(()=>setClock(value=>value+1),30000);return ()=>window.clearInterval(timer);},[]);
 return <section aria-labelledby="exam-attendance-heading" className="overflow-hidden rounded-xl border border-gray-200 bg-white">
  <header className="flex flex-wrap items-start justify-between gap-4 border-b border-gray-200 px-5 py-4">
   <div className="min-w-0 flex-1"><h2 id="exam-attendance-heading" className="flex items-center gap-2 text-base font-semibold leading-6 text-gray-900"><ClipboardDocumentListIcon aria-hidden="true" className="h-5 w-5 text-gray-500"/>Assigned exam sessions</h2><p className="mt-1 max-w-2xl text-sm leading-6 text-gray-500">Record attendance for the exams you supervise. Saved attendance is used in marks entry.</p></div>
   <button type="button" disabled={list.isFetching} onClick={()=>void list.refetch()} className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-3 text-sm font-medium leading-5 text-gray-700 hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-50"><ArrowPathIcon aria-hidden="true" className={`h-4 w-4 ${list.isFetching?'animate-spin motion-reduce:animate-none':''}`}/>Refresh</button>
  </header>
  {list.isPending?<p role="status" className="px-5 py-10 text-sm leading-6 text-gray-500">Loading exam sessions...</p>:list.error?<p role="alert" className="m-5 rounded-lg bg-red-50 p-4 text-sm leading-6 text-red-700">{list.error.message}</p>:
        !list.data?.duties.length?<p className="px-5 py-10 text-center text-sm leading-6 text-gray-500">No exam sessions assigned. Your school administrator will assign invigilation duties here.</p>:<table className="block w-full text-left text-sm leading-5 md:table"><caption className="sr-only">Your assigned invigilation sessions. All times are in IST.</caption><thead className="hidden border-b border-gray-200 bg-gray-50 text-xs leading-5 text-gray-500 md:table-header-group"><tr><th scope="col" className="px-5 py-3 font-medium">Subject / Exam</th><th scope="col" className="px-5 py-3 font-medium">Date</th><th scope="col" className="px-5 py-3 font-medium">Time (IST)</th><th scope="col" className="px-5 py-3 font-medium">Room</th><th scope="col" className="px-5 py-3 font-medium">Session status</th><th scope="col" className="px-5 py-3 font-medium text-right">Action</th></tr></thead><tbody className="block divide-y divide-gray-100 md:table-row-group">{[...list.data.duties].sort((a,b)=>`${b.exam_timetable.exam_date}${b.exam_timetable.start_time}`.localeCompare(`${a.exam_timetable.exam_date}${a.exam_timetable.start_time}`)).map(duty=>{
          const session=duty.exam_timetable;
          const start=Date.parse(`${session.exam_date}T${session.start_time}+05:30`),end=Date.parse(`${session.exam_date}T${session.end_time}+05:30`);
          const status=Date.now()>end?'Completed':Date.now()>=start?'In progress':'Upcoming';
          return <tr key={duty.id} className="grid grid-cols-2 gap-x-4 gap-y-4 p-5 md:table-row md:p-0">
           <td className="col-span-2 min-w-0 md:px-5 md:py-5 md:align-middle"><p className="break-words text-sm font-semibold leading-5 text-gray-900">{session.course_name}</p><p className="mt-1 break-words text-xs leading-5 text-gray-500">{session.assessments.assessment_code}</p><span className="mt-1 block text-xs leading-5 text-gray-500">{duty.can_mark_attendance===false?'View-only access':'Attendance owner'}</span></td>
           <td className="md:px-5 md:py-5 md:align-middle"><span className="mb-1 block text-xs text-gray-500 md:hidden">Date</span><span className="text-sm leading-5 text-gray-700">{displayDate(session.exam_date)}</span></td>
           <td className="md:px-5 md:py-5 md:align-middle"><span className="mb-1 block text-xs text-gray-500 md:hidden">Time (IST)</span><span className="inline-block text-sm leading-5 text-gray-700">{displayTime(session.start_time)} - {displayTime(session.end_time)}</span></td>
           <td className="md:px-5 md:py-5 md:align-middle"><span className="mb-1 block text-xs text-gray-500 md:hidden">Room</span><span className="text-sm leading-5 text-gray-700">{session.room||'Not assigned'}</span></td>
           <td className="md:px-5 md:py-5 md:align-middle"><span className="mb-1 block text-xs text-gray-500 md:hidden">Session status</span><span className={`inline-flex rounded-md px-2 py-1 text-xs font-medium leading-4 ${status==='In progress'?'bg-green-50 text-green-700':status==='Upcoming'?'bg-blue-50 text-blue-700':'bg-gray-100 text-gray-600'}`}>{status}</span></td>
           <td className="col-span-2 md:px-5 md:py-5 md:text-right md:align-middle"><button type="button" onClick={()=>setAttendanceSession(session.id)} className="inline-flex min-h-11 w-full items-center justify-center rounded-lg border border-indigo-200 bg-white px-3 text-sm font-medium leading-5 text-indigo-700 hover:bg-indigo-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 md:w-auto">{duty.can_mark_attendance===false||session.assessments.status==='published'||session.assessments.is_published||session.assessments.is_locked?'View attendance':'View / Mark attendance'}</button></td>
          </tr>;
        })}</tbody></table>}
  {attendanceSession&&<TeacherAttendanceDialog sessionId={attendanceSession} onClose={()=>setAttendanceSession(null)}/>}
 </section>;
}
