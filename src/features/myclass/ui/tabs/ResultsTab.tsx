import {useEffect, useMemo, useRef, useState} from 'react';
import {Award, Check, ChevronLeft, ChevronRight, RefreshCw} from 'lucide-react';
import {
  formatMarks, groupResultReports, reportAverage, reportMonth,
  resultGrade, resultOutcome, resultPercentage, type ResultOutcome, type SchoolLearnerResult, type SchoolResultStats,
} from '../../model/learnerResults';

export type {SchoolLearnerResult, SchoolResultStats} from '../../model/learnerResults';
interface SchoolResultsTabProps {
  results: SchoolLearnerResult[];
  resultStats?: SchoolResultStats;
  loading?: boolean;
  error?: string;
  onRefresh?: () => void;
}
const outcomes: Record<ResultOutcome, {label: string; className: string}> = {
  pass: {label: 'Pass', className: 'bg-green-50 text-green-700'},
  fail: {label: 'Fail', className: 'bg-red-50 text-red-700'},
  absent: {label: 'Absent', className: 'bg-amber-50 text-amber-800'},
  exempt: {label: 'Exempt', className: 'bg-gray-100 text-gray-600'},
  pending: {label: 'Pending', className: 'bg-gray-100 text-gray-600'},
};

export default function ResultsTab({results, loading = false, error, onRefresh}: SchoolResultsTabProps) {
  const reports = useMemo(() => groupResultReports(results), [results]);
  const [examId, setExamId] = useState('');
  const examCards = useRef<HTMLDivElement>(null);
  const report = reports.find(value => value.id === examId) || reports[0];
  const visible = report?.subjects || [];
  const average = report ? reportAverage(report.subjects) : null;
  const hasModerated = visible.some(result => result.is_moderated && resultPercentage(result) !== null);
  useEffect(() => {
    const keepSelectedVisible = () => {
      const rail = examCards.current;
      const selected = rail?.querySelector<HTMLElement>('[aria-pressed="true"]');
      if (!rail || !selected) return;
      if (selected.offsetLeft < rail.scrollLeft) rail.scrollLeft = selected.offsetLeft;
      else if (selected.offsetLeft + selected.offsetWidth > rail.scrollLeft + rail.clientWidth)
        rail.scrollLeft = selected.offsetLeft + selected.offsetWidth - rail.clientWidth;
    };
    keepSelectedVisible();
    window.addEventListener('resize', keepSelectedVisible);
    return () => window.removeEventListener('resize', keepSelectedVisible);
  }, [report?.id, reports.length]);
  const scrollExams = (direction: number) => examCards.current?.scrollBy({
    left: direction * Math.max(280, examCards.current.clientWidth * 0.75),
    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
  });

  return <div className="w-full min-w-0 space-y-4 font-sans">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div><h2 className="text-xl font-semibold tracking-tight text-gray-900">Results</h2><span className="mt-1 block text-sm leading-6 text-gray-500">Published examination results</span></div>
      {onRefresh && <button type="button" aria-label="Refresh exams and results" onClick={onRefresh} disabled={loading} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-gray-300 bg-white px-4 text-sm font-medium text-gray-700 hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50"><RefreshCw aria-hidden="true" className={`h-4 w-4 ${loading?'animate-spin motion-reduce:animate-none':''}`}/>{loading?'Refreshing...':'Refresh'}</button>}
    </header>
    {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error} Use Refresh to try again.</div>}
    {loading && !results.length ? <div role="status" aria-label="Loading results" className="h-64 rounded-xl border border-gray-200 bg-gray-100 motion-safe:animate-pulse"><span className="sr-only">Loading results...</span></div> : !report ?
      <div className="rounded-xl border border-gray-200 bg-white px-5 py-12 text-center"><Award aria-hidden="true" className="mx-auto mb-3 h-8 w-8 text-gray-300"/><h3 className="text-base font-semibold text-gray-900">No results published yet</h3><span className="mx-auto mt-2 block max-w-sm text-sm leading-6 text-gray-500">Your examination results will appear here once your school publishes them.</span></div> : <>
      <div className="min-w-0">
        <div className="mb-2 flex items-center justify-between gap-3">
          <span className="text-sm font-medium text-gray-700">Select exam</span>
          {reports.length > 1 && <div className="flex gap-1"><button type="button" aria-label="Scroll exams left" onClick={()=>scrollExams(-1)} className="flex h-11 w-11 items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-500 hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600"><ChevronLeft aria-hidden="true" className="h-4 w-4"/></button><button type="button" aria-label="Scroll exams right" onClick={()=>scrollExams(1)} className="flex h-11 w-11 items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-500 hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600"><ChevronRight aria-hidden="true" className="h-4 w-4"/></button></div>}
        </div>
        <div ref={examCards} role="group" aria-label="Select exam" className="scrollbar-hide relative flex min-w-0 snap-x snap-proximity gap-3 overflow-x-auto px-0.5 pb-2 pt-0.5">
          {reports.map(value=><button key={value.id} type="button" aria-pressed={report.id===value.id} aria-label={`${value.name}, ${reportMonth(value.date) || 'Published results'}`} title={value.name} onClick={()=>setExamId(value.id)} className={`flex min-h-24 w-64 shrink-0 snap-start flex-col justify-between rounded-xl border p-4 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 sm:w-72 ${report.id===value.id?'border-blue-500 bg-blue-50/70 ring-1 ring-blue-500':'border-gray-200 bg-white hover:border-gray-300 hover:bg-gray-50'}`}>
            <span className="flex w-full items-start justify-between gap-2"><span className="line-clamp-2 min-w-0 break-words text-sm font-semibold leading-5 text-gray-900">{value.name}</span>{report.id===value.id&&<Check aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-blue-600"/>}</span>
            <span className="mt-3 block text-xs text-gray-500">{reportMonth(value.date) || 'Published results'} &middot; {value.subjects.length} {value.subjects.length===1?'subject':'subjects'}</span>
          </button>)}
        </div>
      </div>
      <section aria-labelledby="result-report-heading" className="min-w-0 overflow-hidden rounded-xl border border-gray-200 bg-white">
        <header className="flex flex-wrap items-start justify-between gap-3 px-4 py-4 sm:px-5">
          <div className="min-w-0 flex-1"><h3 id="result-report-heading" className="break-words text-base font-semibold leading-6 text-gray-900">{report.name}</h3>{reportMonth(report.date) && <span className="mt-1 block text-sm text-gray-500">{reportMonth(report.date)}</span>}</div>
          <span className="inline-flex shrink-0 items-center gap-2 pt-1 text-xs text-gray-500"><span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-green-600"/>Published</span>
        </header>
        <span aria-live="polite" className="sr-only">Showing {visible.length} of {report.subjects.length} subjects</span>
        <span className="block border-t border-gray-100 px-4 py-2 text-xs text-gray-500 sm:hidden">Scroll across to view the full results table.</span>
        <div role="region" aria-label="Subject results table" tabIndex={0} className="overflow-x-auto focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-600">
          <table className="w-full min-w-[600px] table-auto text-left text-sm">
            <caption className="sr-only">{report.name}: final published subject scores, grades and outcomes. A star indicates moderated marks.</caption>
            <thead className="border-y border-gray-200 bg-gray-50 text-xs text-gray-500"><tr><th scope="col" className="px-4 py-3 text-left font-medium sm:px-5">Subject</th><th scope="col" className="px-3 py-3 text-right font-medium sm:px-5">Marks</th><th scope="col" className="px-3 py-3 text-right font-medium sm:px-5">Percentage</th><th scope="col" className="px-3 py-3 text-center font-medium sm:px-5">Grade</th><th scope="col" className="px-4 py-3 text-left font-medium sm:px-5">Result</th></tr></thead>
            <tbody className="divide-y divide-gray-200">{visible.map(result=>{
              const percentage = resultPercentage(result);
              const status = outcomes[resultOutcome(result)];
              return <tr key={result.id} className="hover:bg-gray-50/60">
                <th scope="row" className="break-words px-4 py-2 text-left font-medium text-gray-900 sm:px-5">{result.subject_name}</th>
                <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums sm:px-5"><span className="inline-flex min-h-11 items-center justify-end">{percentage === null ? <span className="font-medium text-gray-500">&mdash;</span> : result.is_moderated ? <span className="font-semibold text-gray-900">{formatMarks(result.marks_obtained!)}<sup className="ml-0.5 text-xs text-blue-700" aria-label="Moderated marks">*</sup></span> : <span className="font-semibold text-gray-900">{formatMarks(result.marks_obtained!)}</span>}<span className="ml-1 font-normal text-gray-500">/ {formatMarks(result.total_marks)}</span></span></td>
                <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-gray-700 sm:px-5">{percentage === null ? <>&mdash;</> : `${percentage.toFixed(1)}%`}</td>
                <td className="px-3 py-2 text-center text-gray-700 sm:px-5">{resultGrade(result) || <>&mdash;</>}</td>
                <td className="px-4 py-2 text-left sm:px-5"><span className={`inline-flex rounded-md px-2 py-1 text-xs font-medium ${status.className}`}>{status.label}</span></td>
              </tr>;
            })}</tbody>
          </table>
        </div>
        {hasModerated && <div className="flex items-start gap-2 border-t border-gray-200 px-4 py-3 text-xs leading-5 text-gray-500 sm:px-5"><span aria-hidden="true" className="font-semibold text-blue-700">*</span><span>Moderated marks.</span></div>}
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-200 bg-gray-50 px-4 py-4 sm:px-5">
          <span className="text-sm text-gray-500">Average <strong className="ml-3 font-semibold tabular-nums text-gray-900">{average === null ? <>&mdash;</> : `${average.toFixed(1)}%`}</strong></span>
          <span className="text-xs leading-5 text-gray-500">Excludes absent and exempt subjects</span>
        </footer>
      </section>
    </>}
  </div>;
}
