import toast from 'react-hot-toast';
import {useEffect,useRef,useState} from 'react';
import {ArrowDownTrayIcon,ArrowUpTrayIcon} from '@heroicons/react/24/outline';
import {downloadAttendanceCsv,parseAttendanceCsv} from '../lib/attendanceCsv';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {teacherExamService} from '../api/teacherExamService';
import ModalWrapper from './ModalWrapper';
type Status='present'|'absent'|'exempt'|'';
export default function TeacherAttendanceDialog({sessionId,onClose}:{sessionId:string;onClose:()=>void}) {
 const queryClient=useQueryClient();
 const query=useQuery({queryKey:['teacher-exam-attendance',sessionId],queryFn:()=>teacherExamService.attendance(sessionId),refetchOnWindowFocus:true,refetchInterval:15000});
 const [values,setValues]=useState<Record<string,Status>>({});
 const [saving,setSaving]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
 useEffect(()=>{if(query.data)setValues(Object.fromEntries(query.data.learners.map(learner=>[learner.id,(['present','absent'].includes(query.data.attendance.find(row=>row.learner_id===learner.id)?.status||'')?query.data.attendance.find(row=>row.learner_id===learner.id)?.status:'')||''])));},[query.data]);
 const resultsPublished=query.data?.exam.status==='published'||query.data?.exam.is_published||query.data?.exam.is_locked;
 const readOnly=query.data?.readOnly||resultsPublished||query.data?.canMarkAttendance===false;
 const learners=[...(query.data?.learners||[])].sort((a,b)=>(a.grade||'').localeCompare(b.grade||'',undefined,{numeric:true})||(a.section||'').localeCompare(b.section||'',undefined,{numeric:true})||(a.roll_number||a.admission_number||'').localeCompare(b.roll_number||b.admission_number||'',undefined,{numeric:true})||a.name.localeCompare(b.name));
 const marked=learners.filter(learner=>!!values[learner.id]).length;
 const csvInput=useRef<HTMLInputElement>(null);
 const [importing,setImporting]=useState(false);
 const downloadCsv=()=>{
  if(!query.data)return;
  const url=URL.createObjectURL(new Blob([downloadAttendanceCsv(learners,values)],{type:'text/csv;charset=utf-8;'}));
  const link=document.createElement('a');link.href=url;link.download=`${query.data.exam.assessment_code}-${query.data.session.course_name}-attendance.csv`.replace(/[<>:"/\\|?*]/g,'-');link.click();
  window.setTimeout(()=>URL.revokeObjectURL(url),1000);
 };
 const uploadCsv=async(file?:File)=>{
  if(!file||!query.data||readOnly||saving||importing)return;
  setError('');setMessage('');
  if(!file.name.toLowerCase().endsWith('.csv')){setError('Choose a CSV file downloaded from this attendance sheet.');return;}
  if(file.size>2*1024*1024){setError('Choose a CSV smaller than 2 MB.');return;}
  setImporting(true);
  try{
   const source=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(new Error('Could not read the file. Please try again.'));reader.readAsText(file);});
   const imported=parseAttendanceCsv(source,query.data.learners);
   setValues(current=>({...current,...imported}));setMessage(`${Object.keys(imported).length} attendance rows loaded. Review them, then select Save attendance.`);
  }catch(error){setError(error instanceof Error?error.message:'Could not import attendance.');}finally{setImporting(false);}
 };
 const save=async()=>{
  if(!query.data||readOnly||saving||importing)return;
  setError('');setMessage('');
  if(!query.data.learners.length||query.data.learners.some(learner=>!values[learner.id])){setError('Mark attendance for every learner before saving.');return;}
  setSaving(true);
  try{await teacherExamService.saveAttendance(sessionId,query.data.learners.map(learner=>({learner_id:learner.id,status:values[learner.id]})));
   toast.success('Attendance saved successfully.',{id:`exam-attendance-${sessionId}`});
   await query.refetch();await queryClient.invalidateQueries({queryKey:['teacher-exam-attendance']});setMessage('Attendance saved. It will appear automatically in marks entry.');
  }catch(error){setError(error instanceof Error?error.message:'Could not save attendance. Please retry.');}finally{setSaving(false);}
 };
 return <ModalWrapper title="Exam attendance" subtitle={query.data?`${query.data.exam.assessment_code} | ${query.data.session.course_name}`:'Record attendance for this exam session.'} isOpen onClose={()=>{if(!saving)onClose();}} size="4xl">
  <div className="space-y-4 [&_p]:text-sm [&_p]:leading-normal [&_table]:text-sm [&_table]:leading-normal [&_button]:text-sm [&_button]:leading-normal [&_select]:text-sm [&_select]:leading-normal">
   {query.isPending?<p role="status">Loading learners...</p>:query.error?<p role="alert" className="text-red-700">{query.error.message}</p>:query.data&&<>
    {readOnly?<p role="status" className="rounded-lg bg-gray-50 p-3 text-sm text-gray-600">{resultsPublished?'Results are published. Attendance is view-only and cannot be changed.':query.data.reason}</p>:<div className="flex flex-wrap items-center justify-between gap-3"><p className="text-sm text-gray-600">Record who attended this exam. Absent learners cannot receive marks.</p><button type="button" disabled={saving||importing} onClick={()=>{setValues(Object.fromEntries(query.data.learners.map(learner=>[learner.id,'present'])));setMessage('');}} className="min-h-11 rounded-lg border border-gray-300 px-3 text-sm font-medium">Mark all present</button></div>}
    <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
     <div className="flex flex-wrap gap-2"><button type="button" disabled={saving||importing||!query.data.learners.length} onClick={downloadCsv} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 text-sm font-medium text-gray-700 hover:bg-gray-100 disabled:opacity-50"><ArrowDownTrayIcon aria-hidden="true" className="h-4 w-4"/>Download CSV</button>
      {!readOnly&&<><button type="button" disabled={saving||importing||readOnly||!query.data.learners.length} onClick={()=>csvInput.current?.click()} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 text-sm font-medium text-gray-700 hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-50"><ArrowUpTrayIcon aria-hidden="true" className="h-4 w-4"/>{importing?'Reading CSV...':'Upload CSV'}</button>
      <input ref={csvInput} type="file" accept=".csv,text/csv" aria-label="Upload attendance CSV" className="hidden" disabled={saving||importing||readOnly} onChange={event=>{const file=event.target.files?.[0];event.target.value='';void uploadCsv(file);}}/></>}
     </div>
     {!readOnly&&<p className="mt-2 text-sm leading-6 text-gray-500">Download the learner list, enter P for Present or A for Absent in Attendance, then upload it. Learners are matched by email. Keep emails unchanged. Review and save to confirm.</p>}
    </div>
    {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}{message&&<p role="status" className="text-sm text-green-700">{message}</p>}
    <p aria-live="polite" aria-atomic="true" className="text-sm text-gray-600">{learners.length} learners <span aria-hidden="true">&middot;</span> {marked} marked <span aria-hidden="true">&middot;</span> {learners.length-marked} remaining</p>
    <div className="overflow-x-auto rounded-lg border border-gray-200"><table className="block w-full text-left text-sm sm:table"><caption className="sr-only">Exam attendance for assigned learners</caption><thead className="hidden border-b border-gray-200 bg-gray-50 text-gray-600 sm:table-header-group"><tr><th scope="col" className="p-3 font-medium">Roll</th><th scope="col" className="p-3 font-medium">Learner</th><th scope="col" className="p-3 font-medium">Class / Section</th><th scope="col" className="p-3 font-medium">Attendance</th></tr></thead><tbody className="block divide-y divide-gray-100 sm:table-row-group">{learners.map(learner=><tr key={learner.id} className="grid grid-cols-2 gap-3 p-4 sm:table-row sm:p-0"><td className="sm:p-3"><span className="mb-1 block text-xs text-gray-500 sm:hidden">Roll</span>{learner.roll_number||learner.admission_number||'-'}</td><td className="order-first col-span-2 min-w-0 sm:p-3"><span className="block font-medium text-gray-900">{learner.name}</span>{learner.email&&<span className="mt-1 block break-all text-xs leading-5 text-gray-500">{learner.email}</span>}</td><td className="sm:p-3"><span className="mb-1 block text-xs text-gray-500 sm:hidden">Class / Section</span><span className="whitespace-nowrap">{[learner.grade,learner.section].filter(Boolean).join(' ')||'-'}</span></td><td className="col-span-2 sm:p-3"><span className="mb-1 block text-xs text-gray-500 sm:hidden">Attendance</span>{readOnly?<span className={`inline-flex rounded-md px-2 py-1 text-xs font-medium ${values[learner.id]==='absent'?'bg-red-50 text-red-700':values[learner.id]==='present'?'bg-green-50 text-green-700':'bg-gray-100 text-gray-600'}`}>{values[learner.id]==='present'?'Present':values[learner.id]==='absent'?'Absent':'Not recorded'}</span>:<select aria-label={`Attendance for ${learner.name}`} value={values[learner.id]||''} disabled={saving||importing||readOnly} onChange={event=>{setValues(current=>({...current,[learner.id]:event.target.value as Status}));setMessage('');}} className="min-h-11 w-full rounded-lg border border-gray-300 px-3 disabled:bg-gray-100 sm:w-auto"><option value="">Not marked</option><option value="present">Present</option><option value="absent">Absent</option></select>}</td></tr>)}</tbody></table></div>
    {!query.data.learners.length&&<p className="text-sm text-gray-500">No learners are assigned to this exam.</p>}
    <div className="flex justify-end gap-3 border-t border-gray-200 pt-4"><button type="button" disabled={saving||importing} onClick={onClose} className="min-h-11 rounded-lg border border-gray-300 px-4 text-sm">Close</button>{!readOnly&&<button type="button" disabled={saving||importing||!query.data.learners.length} onClick={()=>void save()} className="min-h-11 rounded-lg bg-indigo-600 px-4 text-sm font-medium text-white disabled:opacity-50">{saving?'Saving...':'Save attendance'}</button>}</div>
   </>}
  </div>
 </ModalWrapper>;
}

