import {useEffect, useMemo, useRef, useState, type KeyboardEvent} from 'react';
import {CalendarDays, ChevronLeft, ChevronRight, List, RefreshCw, Search} from 'lucide-react';
import {
  calendarDateLabel, calendarTimeLabel, examEnds, examTypeLabel, filterCalendarExams,
  flattenExamCalendar, monthDates, schoolDateKey, shiftMonth, type CalendarExam, type SchoolGroupedExam,
} from '../../model/examCalendar';
import ExamDetailsPanel from './ExamDetailsPanel';

export type {SchoolGroupedExam, SchoollearnerExam} from '../../model/examCalendar';
interface SchoolExamsTabProps {
  groupedExams: SchoolGroupedExam[];
  loading?: boolean;
  error?: string;
  onRefresh?: () => void;
}
const fieldClass = 'min-h-11 w-full min-w-0 rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-700 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100';
const actionClass = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-3 text-sm font-medium text-gray-700 hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600 disabled:opacity-50';
const defaultFilters = {search: '', type: '', subject: '', status: 'all'};

export default function ExamsTab({groupedExams, loading = false, error, onRefresh}: SchoolExamsTabProps) {
  const exams = useMemo(() => flattenExamCalendar(groupedExams), [groupedExams]);
  const [now, setNow] = useState(Date.now);
  const initial = exams.find(exam => examEnds(exam) >= now);
  const today = schoolDateKey(new Date(now));
  const [month, setMonth] = useState(() => initial?.exam_date.slice(0,7) || today.slice(0,7));
  const [selectedDay, setSelectedDay] = useState(() => initial?.exam_date || today);
  const [selectedKey, setSelectedKey] = useState<string | null>(() => initial?.key || null);
  const [filters, setFilters] = useState(defaultFilters);
  const [view, setView] = useState<'calendar' | 'list'>('calendar');
  const details = useRef<HTMLElement>(null);
  const calendar = useRef<HTMLDivElement>(null);
  const initialized = useRef(exams.length > 0);
  useEffect(() => {const timer = window.setInterval(() => setNow(Date.now()), 30000); return () => window.clearInterval(timer);}, []);
  useEffect(() => {
    if (!initialized.current && exams.length) {
      initialized.current = true;
      const next = exams.find(exam => examEnds(exam) >= Date.now());
      if (next) {setMonth(next.exam_date.slice(0,7)); setSelectedDay(next.exam_date); setSelectedKey(next.key);}
    }
  }, [exams]);
  const filtered = filterCalendarExams(exams, filters, now);
  const visible = filtered.filter(exam => exam.exam_date.startsWith(month));
  const selected = visible.find(exam => exam.key === selectedKey) || null;
  const dates = monthDates(month);
  const dayExams = filtered.filter(exam => exam.exam_date === selectedDay);
  const types = [...new Set(exams.map(exam => exam.type))].sort();
  const subjects = [...new Set(exams.map(exam => exam.subject_name))].sort();
  const monthLabel = new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-IN', {month:'long', year:'numeric', timeZone:'UTC'});
  const setFilter = (key: keyof typeof filters, value: string) => setFilters(current => ({...current, [key]: value}));
  const changeMonth = (value: string) => {setMonth(value); setSelectedDay(`${value}-01`); setSelectedKey(null);};
  const chooseExam = (exam: CalendarExam) => {
    setSelectedKey(exam.key); setSelectedDay(exam.exam_date);
    window.setTimeout(() => {
      details.current?.focus({preventScroll: true});
      if (window.innerWidth < 1280) details.current?.scrollIntoView({block:'nearest'});
    }, 0);
  };
  const chooseDay = (date: string) => {
    setSelectedDay(date);
    if (!date.startsWith(month)) setMonth(date.slice(0,7));
    setSelectedKey(filtered.find(exam => exam.exam_date === date)?.key || null);
  };
  const dateKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const delta: Record<string, number> = {ArrowLeft:-1, ArrowRight:1, ArrowUp:-7, ArrowDown:7, Home:-(index%7), End:6-index%7};
    if (!(event.key in delta)) return;
    const next = dates[index + delta[event.key]];
    if (next) {event.preventDefault(); calendar.current?.querySelector<HTMLButtonElement>(`[data-exam-date="${next}"]`)?.focus();}
  };
  const reset = () => {setFilters(defaultFilters); setSelectedKey(null);};
  return <div className="min-w-0 space-y-5">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div><h2 className="text-xl font-semibold tracking-tight text-gray-900 sm:text-2xl">Exams</h2><span className="mt-1 block text-sm leading-6 text-gray-500">Plan ahead with your school's published exam schedule.</span></div>
      {onRefresh && <button type="button" aria-label="Refresh exams and results" onClick={onRefresh} disabled={loading} className={actionClass}><RefreshCw aria-hidden="true" className={`h-4 w-4 ${loading?'animate-spin motion-reduce:animate-none':''}`}/>{loading?'Refreshing...':'Refresh'}</button>}
    </header>
    {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error} Use Refresh to try again.</div>}
    <div className="grid grid-cols-2 gap-3 rounded-xl border border-gray-200 bg-white p-3 sm:grid-cols-2 lg:grid-cols-[minmax(180px,1.6fr)_1fr_1fr_1.15fr_auto]">
      <label className="relative col-span-2 min-w-0 lg:col-span-1"><span className="sr-only">Search exams or subjects</span><Search aria-hidden="true" className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-gray-400"/><input type="search" value={filters.search} onChange={event=>setFilter('search',event.target.value)} placeholder="Search exams or subjects" className={`${fieldClass} pl-9`}/></label>
      <label className="min-w-0"><span className="sr-only">Exam type</span><select aria-label="Exam type" value={filters.type} onChange={event=>setFilter('type',event.target.value)} className={fieldClass}><option value="">Exam type: All</option>{types.map(type=><option key={type} value={type}>{examTypeLabel(type)}</option>)}</select></label>
      <label className="min-w-0"><span className="sr-only">Subject</span><select aria-label="Subject" value={filters.subject} onChange={event=>setFilter('subject',event.target.value)} className={fieldClass}><option value="">Subject: All</option>{subjects.map(subject=><option key={subject} value={subject}>{subject}</option>)}</select></label>
      <label className="col-span-2 min-w-0 lg:col-span-1"><span className="sr-only">Exam status</span><select aria-label="Exam status" value={filters.status} onChange={event=>setFilter('status',event.target.value)} className={fieldClass}><option value="upcoming">Upcoming / in progress</option><option value="ongoing">In progress</option><option value="all">All published</option></select></label>
      <button type="button" onClick={reset} className="col-span-2 min-h-11 rounded-lg px-2 text-sm font-medium text-indigo-700 lg:col-span-1 hover:bg-indigo-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600">Reset filters</button>
    </div>
    {loading && !exams.length ? <div role="status" aria-label="Loading exam calendar" className="h-96 rounded-xl border border-gray-200 bg-gray-100 motion-safe:animate-pulse"><span className="sr-only">Loading exam calendar...</span></div> :
    <div className="grid min-w-0 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
      <section aria-label="Exam calendar" className="min-w-0 overflow-hidden rounded-xl border border-gray-200 bg-white">
        <header className="space-y-3 p-3 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <button type="button" aria-label="Previous month" onClick={()=>changeMonth(shiftMonth(month,-1))} className={`${actionClass} w-11 px-0`}><ChevronLeft aria-hidden="true" className="h-4 w-4"/></button>
              <h3 aria-live="polite" className="min-w-[145px] text-base font-semibold text-gray-900 sm:text-lg">{monthLabel}</h3>
              <button type="button" aria-label="Next month" onClick={()=>changeMonth(shiftMonth(month,1))} className={`${actionClass} w-11 px-0`}><ChevronRight aria-hidden="true" className="h-4 w-4"/></button>
              <button type="button" onClick={()=>{changeMonth(today.slice(0,7)); chooseDay(today);}} className={actionClass}>Today</button>
            </div>
            <div className="flex rounded-lg border border-gray-200 p-1" aria-label="Exam view">{([{id:'calendar',label:'Calendar',icon:CalendarDays},{id:'list',label:'List',icon:List}] as const).map(option=><button key={option.id} type="button" aria-pressed={view===option.id} onClick={()=>setView(option.id)} className={`inline-flex min-h-10 items-center gap-1.5 rounded-md px-3 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600 ${view===option.id?'bg-indigo-600 text-white':'text-gray-600 hover:bg-gray-50'}`}><option.icon aria-hidden="true" className="h-4 w-4"/>{option.label}</button>)}</div>
          </div>
          <span aria-live="polite" className="block text-xs leading-5 text-gray-500">{visible.length} exam {visible.length===1?'session':'sessions'} this month &middot; All times in IST</span>
        </header>
        {!visible.length && <div className="mx-3 mb-4 rounded-lg bg-gray-50 p-4 text-sm sm:mx-5"><span className="block font-medium text-gray-700">{exams.length?'No exams match this month and these filters.':'No timetable published yet.'}</span><span className="mt-1 block text-xs leading-5 text-gray-500">{exams.length?'Change the month or reset filters to see other exams.':'Your school will publish your exam dates here when they are ready.'}</span>{filtered.length>0 && <button type="button" onClick={()=>{const next=filtered.find(exam=>exam.exam_date>=`${month}-01`)||filtered[0]; changeMonth(next.exam_date.slice(0,7)); setSelectedDay(next.exam_date); setSelectedKey(next.key);}} className="mt-2 min-h-11 rounded-md px-2 text-sm font-medium text-indigo-700 hover:bg-indigo-50">Go to next available exam</button>}</div>}
        {view==='calendar' ? <>
          <div className="grid grid-cols-7 border-y border-gray-200 bg-gray-50 text-center text-xs font-medium text-gray-500">{['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(day=><span key={day} className="py-2.5">{day}</span>)}</div>
          <div ref={calendar} role="group" aria-label={`${monthLabel} calendar dates`} className="grid grid-cols-7">{dates.map((date,index)=>{
            const events=filtered.filter(exam=>exam.exam_date===date);const currentMonth=date.startsWith(month);const chosen=date===selectedDay;
            return <div key={date} className={`min-w-0 border-b border-r border-gray-100 last:border-r-0 ${chosen?'bg-indigo-50/70':index%7>=5?'bg-gray-50/70':'bg-white'} ${!currentMonth?'text-gray-400':'text-gray-700'} min-h-[88px] sm:min-h-[118px]`}>
              <button type="button" data-exam-date={date} aria-label={`${calendarDateLabel(date,true)}, ${events.length} exam ${events.length===1?'session':'sessions'}`} aria-pressed={chosen} aria-current={date===today?'date':undefined} onKeyDown={event=>dateKeyDown(event,index)} onClick={()=>chooseDay(date)} className="flex min-h-11 w-full items-center justify-center rounded-sm text-xs focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-600 sm:justify-start sm:px-2"><span className={`flex h-7 w-7 items-center justify-center rounded-full ${chosen?'bg-indigo-600 font-semibold text-white':date===today?'border border-indigo-600 font-semibold text-indigo-700':''}`}>{Number(date.slice(-2))}</span></button>
              <div className="hidden space-y-1 px-1 pb-2 md:block">{events.slice(0,3).map(exam=><button key={exam.key} type="button" aria-label={`${exam.subject_name}, ${calendarTimeLabel(exam.start_time)}, ${calendarDateLabel(date)}`} aria-pressed={selectedKey===exam.key} onClick={()=>chooseExam(exam)} className={`block min-h-11 w-full min-w-0 rounded-md border px-1.5 py-1 text-left text-xs leading-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600 ${selectedKey===exam.key?'border-indigo-400 bg-indigo-100 text-indigo-900':'border-indigo-100 bg-indigo-50 text-indigo-800 hover:border-indigo-300'}`}><span className="block font-semibold tabular-nums">{calendarTimeLabel(exam.start_time)}</span><span className="block truncate">{exam.subject_name}</span></button>)}{events.length>3&&<button type="button" onClick={()=>chooseDay(date)} className="min-h-11 w-full rounded-md text-xs font-medium text-indigo-700 hover:bg-indigo-50">+{events.length-3} more</button>}</div>
              {events.length>0 && <button type="button" aria-label={`Show ${events.length} exam sessions on ${calendarDateLabel(date)}`} onClick={()=>chooseDay(date)} className="flex min-h-11 w-full items-center justify-center gap-1 text-xs font-medium text-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600 md:hidden"><span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-indigo-600"/>{events.length}</button>}
            </div>;
          })}</div>
          <div className="flex flex-wrap gap-x-5 gap-y-1 px-4 py-3 text-xs leading-5 text-gray-500"><span className="inline-flex items-center gap-2"><span aria-hidden="true" className="h-2 w-2 rounded-full bg-indigo-600"/>Exam scheduled</span><span>Select an exam to view details</span></div>
          <div className="border-t border-gray-200 px-4 py-3"><h4 className="text-sm font-medium text-gray-800">{calendarDateLabel(selectedDay,true)}</h4>{!dayExams.length?<span className="mt-2 block text-xs text-gray-500">No matching exams on this date.</span>:<div className="mt-2 divide-y divide-gray-100">{dayExams.map(exam=><button key={exam.key} type="button" onClick={()=>chooseExam(exam)} aria-pressed={selectedKey===exam.key} className="flex min-h-11 w-full items-start justify-between gap-3 rounded-md py-3 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600"><span className="min-w-0"><span className="block break-words text-sm font-medium text-gray-900">{exam.subject_name}</span><span className="mt-0.5 block break-words text-xs text-gray-500">{exam.examName}</span></span><span className="shrink-0 text-right text-xs leading-5 tabular-nums text-gray-600">{calendarTimeLabel(exam.start_time)}<span className="block">{exam.room||'Room TBA'}</span></span></button>)}</div>}</div>
        </> : <ul className="divide-y divide-gray-200 border-t border-gray-200">{visible.map(exam=><li key={exam.key}><button type="button" aria-pressed={selectedKey===exam.key} onClick={()=>chooseExam(exam)} className={`flex min-h-11 w-full flex-wrap items-start gap-3 p-4 text-left focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-600 sm:gap-5 sm:p-5 ${selectedKey===exam.key?'bg-indigo-50/60':'hover:bg-gray-50'}`}><span className="w-full text-xs font-medium text-gray-500 sm:w-28">{calendarDateLabel(exam.exam_date)}</span><span className="min-w-0 flex-1"><span className="block break-words text-sm font-semibold text-gray-900">{exam.subject_name}</span><span className="mt-1 block break-words text-xs text-gray-500">{exam.examName}</span><span className="mt-1 block text-xs text-gray-500 sm:hidden">{exam.room||'Room to be announced'}</span></span><span className="shrink-0 text-right text-xs leading-5 tabular-nums text-gray-700">{calendarTimeLabel(exam.start_time)} &ndash; {calendarTimeLabel(exam.end_time)}<span className="hidden text-gray-500 sm:block">{exam.room||'Room to be announced'}</span></span></button></li>)}</ul>}
      </section>
      <ExamDetailsPanel ref={details} exam={selected} onClose={()=>setSelectedKey(null)}/>
    </div>}
  </div>;
}
