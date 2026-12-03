import { useState } from 'react';
import { ChevronDownIcon, ArrowTopRightOnSquareIcon, CalendarDaysIcon, ClockIcon, PaperClipIcon } from '@heroicons/react/24/outline';
import { LessonResourceFiles } from '@/features/college-lesson-plans/ui/LessonResourceFiles';
import type { AssignedSchoolLesson } from '../api/schoolEducatorCourses';

function safeLink(url: string) {
  try { const parsed = new URL(url); return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : null; }
  catch { return null; }
}
function displayDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Calcutta' }).format(date);
}
export function AssignedLessonPlans({ lessons, outcomes }: { lessons: AssignedSchoolLesson[]; outcomes: { id: string; outcome: string }[] }) {
  const [materials, setMaterials] = useState<string | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  return <section className="mt-3" aria-label="Approved lesson plans">
    {!lessons.length ? <p className="mt-2 text-sm text-gray-500">No approved lesson plans for this chapter and class yet.</p> : <div className="space-y-3">
      {lessons.map(lesson => <div key={lesson.id} className="overflow-hidden rounded-lg border border-gray-200">
        <button type="button" aria-expanded={opened === lesson.id} aria-controls={`lesson-${lesson.id}`} onClick={() => setOpened(opened === lesson.id ? null : lesson.id)} className="scroll-mt-16 flex w-full items-start justify-between gap-3 p-4 text-left hover:bg-gray-50">
          <span className="min-w-0"><span className="block break-words text-sm font-semibold text-gray-900">{lesson.title}</span><span className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-gray-500">
            {lesson.date && <span className="inline-flex items-center gap-1.5"><CalendarDaysIcon className="h-3.5 w-3.5" />{displayDate(lesson.date)}</span>}
            {lesson.duration != null && <span className="inline-flex items-center gap-1.5"><ClockIcon className="h-3.5 w-3.5" />{lesson.duration} min</span>}
            {lesson.resource_files.length > 0 && <span className="inline-flex items-center gap-1.5"><PaperClipIcon className="h-3.5 w-3.5" />{lesson.resource_files.length} files</span>}
          </span></span>
          <ChevronDownIcon className={`mt-1 h-4 w-4 shrink-0 text-gray-500 ${opened === lesson.id ? 'rotate-180' : ''}`} />
        </button>
        {opened === lesson.id && <div id={`lesson-${lesson.id}`} className="border-t border-gray-200 p-4">
          <div className="space-y-5">
            {outcomes.some(outcome => lesson.selected_learning_outcomes?.includes(outcome.id)) && <div><h4 className="!text-sm font-semibold text-gray-900">Linked learning outcomes</h4><ul className="mt-2 list-disc space-y-2 pl-5">{outcomes.filter(outcome => lesson.selected_learning_outcomes.includes(outcome.id)).map(outcome => <li key={outcome.id} className="text-sm leading-6 text-gray-600">{outcome.outcome}</li>)}</ul></div>}
          {([['Session objectives', lesson.learning_objectives], ['Teaching methodology', lesson.teaching_methodology], ['Required materials', lesson.required_materials], ['Evaluation criteria', lesson.evaluation_criteria], ['Follow-up activities', lesson.homework]] as const)
            .filter(([,value]) => value?.trim()).map(([label,value]) => <div key={label}><h4 className="!text-sm font-semibold text-gray-900">{label}</h4><p className="mt-1 whitespace-pre-line break-words text-sm leading-6 text-gray-600">{value}</p></div>)}
            {lesson.evaluation_items?.length > 0 && <div><h4 className="!text-sm font-semibold text-gray-900">Evaluation weightages</h4><dl className="mt-2 divide-y divide-gray-100">{lesson.evaluation_items.map(item => <div key={item.id} className="flex items-start justify-between gap-4 py-2 text-sm"><dt className="min-w-0 break-words text-gray-600">{item.criterion}</dt><dd className="shrink-0 font-medium text-gray-900">{item.percentage}%</dd></div>)}</dl></div>}
          </div>
          <div className="mt-5 border-t border-gray-200 pt-3">
            <button type="button" aria-expanded={materials === lesson.id} aria-controls={`materials-${lesson.id}`} onClick={() => setMaterials(materials === lesson.id ? null : lesson.id)} className="flex min-h-11 w-full items-center justify-between gap-3 text-left text-sm font-medium text-gray-800"><span>Learning materials ({lesson.resource_files.length + lesson.resource_links.filter(item => safeLink(item.url)).length})</span><ChevronDownIcon className={`h-4 w-4 shrink-0 text-gray-500 ${materials === lesson.id ? 'rotate-180' : ''}`} /></button>
            {materials === lesson.id && <div id={`materials-${lesson.id}`} className="mt-3 space-y-4">
              {!lesson.resource_files.length && !lesson.resource_links.some(item => safeLink(item.url)) && <p className="text-sm text-gray-500">No files or links attached to this lesson plan.</p>}
          {lesson.resource_files.length > 0 && <div><LessonResourceFiles planId={lesson.id} files={lesson.resource_files} resourceEndpoint="/api/school-courses/resource" /></div>}
          {lesson.resource_links.some(item => safeLink(item.url)) && <div><h4 className="mb-2 !text-sm font-semibold">Related links</h4><ul className="space-y-2">{lesson.resource_links.map(item => { const href = safeLink(item.url); return href ? <li key={item.id}><a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-2 break-all text-sm text-indigo-600 hover:underline">{item.title || item.url}<ArrowTopRightOnSquareIcon className="h-4 w-4 shrink-0" /></a></li> : null; })}</ul></div>}
            </div>}
          </div>
        </div>}
      </div>)}
    </div>}
  </section>;
}
