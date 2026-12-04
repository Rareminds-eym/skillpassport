import {forwardRef} from 'react';
import {CalendarDays, Clock3, Hourglass, Hash, MapPin, CheckCircle2, X} from 'lucide-react';
import {calendarDateLabel, calendarTimeLabel, type CalendarExam} from '../../model/examCalendar';

const ExamDetailsPanel = forwardRef<HTMLElement, {exam: CalendarExam | null; onClose: () => void}>(function ExamDetailsPanel({exam, onClose}, ref) {
  return <aside ref={ref} tabIndex={-1} aria-labelledby="selected-exam-heading" className="min-w-0 self-start rounded-xl border border-gray-200 bg-white p-4 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 sm:p-5">
    <div className="flex items-center justify-between gap-3">
      <h3 id="selected-exam-heading" className="text-xs font-semibold uppercase tracking-wide text-gray-500">Selected exam</h3>
      {exam && <button type="button" onClick={onClose} aria-label="Close exam details" className="-mr-2 flex h-11 w-11 items-center justify-center rounded-lg text-gray-400 hover:bg-gray-50 hover:text-gray-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600"><X aria-hidden="true" className="h-5 w-5"/></button>}
    </div>
    {!exam ? <div className="py-10 text-center"><CalendarDays aria-hidden="true" className="mx-auto mb-3 h-8 w-8 text-gray-300"/><span className="block text-sm font-medium text-gray-700">Select an exam</span><span className="mt-1 block text-sm leading-6 text-gray-500">Choose an exam in the calendar or list to see its room, time and instructions.</span></div> : <>
      <span className="mt-3 inline-block max-w-full break-words rounded-md bg-indigo-50 px-2 py-1 text-xs font-medium text-indigo-700">{exam.examName}</span>
      <h4 className="mt-2 break-words text-xl font-semibold tracking-tight text-gray-900">{exam.subject_name}</h4>
      <dl className="mt-5 space-y-5 border-y border-gray-200 py-5">
        <div className="flex items-start gap-3"><CalendarDays aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-gray-400"/><div><dt className="text-xs font-medium text-gray-500">Date</dt><dd className="mt-1 text-sm font-semibold text-gray-800">{calendarDateLabel(exam.exam_date,true)}</dd></div></div>
        <div className="flex items-start gap-3"><Clock3 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-gray-400"/><div><dt className="text-xs font-medium text-gray-500">Time (IST)</dt><dd className="mt-1 text-sm font-semibold tabular-nums text-gray-800">{calendarTimeLabel(exam.start_time)} &ndash; {calendarTimeLabel(exam.end_time)}<span className="mt-1 block text-xs font-normal text-gray-500">{exam.start_time.slice(0,5)} &ndash; {exam.end_time.slice(0,5)} (24h)</span></dd></div></div>
        <div className="grid grid-cols-2 gap-3">
          <div className="flex items-start gap-3"><Hourglass aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-gray-400"/><div><dt className="text-xs font-medium text-gray-500">Duration</dt><dd className="mt-1 text-sm font-semibold text-gray-800">{exam.duration_minutes} min</dd></div></div>
          <div className="flex items-start gap-3"><Hash aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-gray-400"/><div><dt className="text-xs font-medium text-gray-500">Total marks</dt><dd className="mt-1 text-sm font-semibold text-gray-800">{exam.total_marks}</dd></div></div>
        </div>
        <div className="flex items-start gap-3"><MapPin aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-gray-400"/><div className="min-w-0"><dt className="text-xs font-medium text-gray-500">Room</dt><dd className="mt-1 break-words text-sm font-semibold text-gray-800">{exam.room || 'To be announced'}</dd></div></div>
      </dl>
      <div className="py-5"><h5 className="text-sm font-semibold text-gray-900">Instructions</h5><span className="mt-2 block whitespace-pre-wrap break-words text-sm leading-6 text-gray-500">{exam.instructions || 'No additional instructions from your school.'}</span></div>
      <span className="flex items-center gap-2 border-t border-gray-200 pt-4 text-xs font-medium text-green-700"><CheckCircle2 aria-hidden="true" className="h-4 w-4 shrink-0"/>Published by your school</span>
    </>}
  </aside>;
});

export default ExamDetailsPanel;
