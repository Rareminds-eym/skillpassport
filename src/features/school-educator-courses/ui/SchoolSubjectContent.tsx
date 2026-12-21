import { ChevronDownIcon } from '@heroicons/react/24/outline';
import { useState } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import type { AssignedSchoolSubject } from '../api/schoolEducatorCourses';
import { AssignedLessonPlans } from './AssignedLessonPlans';

const tab = 'min-h-11 flex-1 border-b-2 border-transparent px-3 py-3 text-sm font-medium text-gray-500 data-[state=active]:border-indigo-600 data-[state=active]:text-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600';

export function SchoolSubjectContent({ course }: { course: AssignedSchoolSubject }) {
  const [search, setSearch] = useState('');
  const [chapterId, setChapterId] = useState('');
  const lessonChapters = course.chapters.filter(chapter => chapter.lessons?.length);
  const filteredChapters = lessonChapters.filter(chapter => !chapterId || chapter.id === chapterId).map(chapter => ({ ...chapter,
    lessons: chapter.lessons.filter(lesson => `${lesson.title} ${chapter.name} ${chapter.code}`.toLowerCase().includes(search.trim().toLowerCase())),
  })).filter(chapter => chapter.lessons.length);
  const lessonCount = course.chapters.reduce((count, chapter) => count + (chapter.lessons?.length || 0), 0);
  return <Tabs.Root defaultValue="curriculum" className="space-y-5">
    <Tabs.List aria-label="Subject curriculum and lesson plans" className="sticky top-0 z-10 flex border-b border-gray-200 bg-white">
      <Tabs.Trigger value="curriculum" className={tab}>Curriculum</Tabs.Trigger>
      <Tabs.Trigger value="lesson-plans" className={tab}>Lesson plans{lessonCount > 0 ? ` (${lessonCount})` : ''}</Tabs.Trigger>
    </Tabs.List>
    <Tabs.Content value="curriculum" className="space-y-5">
      {!course.chapters.length && <p className="rounded-lg border border-dashed border-gray-200 p-6 text-sm leading-6 text-gray-500">{course.curriculum_id ? 'No chapters are available in this curriculum.' : 'Your administrator has not published a curriculum for this subject, class and academic year yet.'}</p>}
      {course.chapters.map(chapter => <details key={chapter.id} className="group rounded-xl border border-gray-200">
        <summary className="scroll-mt-16 flex min-h-16 cursor-pointer list-none items-center justify-between gap-3 p-4 focus-visible:ring-2 focus-visible:ring-indigo-500 [&::-webkit-details-marker]:hidden"><span className="min-w-0">
        <span className="block text-xs font-medium text-indigo-600">{chapter.code}</span>
        <span className="mt-1 block break-words text-sm font-semibold text-gray-900">{chapter.name}</span><span className="mt-1 block text-xs text-gray-500">{chapter.outcomes?.length || 0} learning outcomes</span></span><ChevronDownIcon aria-hidden="true" className="h-4 w-4 shrink-0 text-gray-400 group-open:rotate-180" /></summary>
        <div className="border-t border-gray-100 p-4">
        {chapter.estimated_duration != null && <p className="mt-2 text-xs text-gray-500">{chapter.estimated_duration} {chapter.duration_unit}</p>}
        {chapter.description && <p className="mt-3 whitespace-pre-line text-sm leading-6 text-gray-600">{chapter.description}</p>}
        <div className="mt-4 border-t border-gray-100 pt-4"><h4 className="!text-sm font-semibold text-gray-900">Learning outcomes</h4>
          {chapter.outcomes?.length ? <ol className="mt-3 list-decimal space-y-3 pl-5">{chapter.outcomes.map(outcome => <li key={outcome.id} className="text-sm leading-6 text-gray-700">{outcome.outcome}{outcome.bloom_level && <span className="mt-1 block text-xs text-gray-500">Bloom’s level: {outcome.bloom_level}</span>}</li>)}</ol> : <p className="mt-2 text-sm text-gray-500">No learning outcomes available.</p>}
        </div>
        </div>
      </details>)}
    </Tabs.Content>
    <Tabs.Content value="lesson-plans" className="space-y-5">
      {lessonCount > 0 && <div className="grid gap-3 sm:grid-cols-2">
        <label className="min-w-0 text-xs font-medium text-gray-500">Find a lesson<input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search lesson or chapter" className="mt-1.5 min-h-11 w-full rounded-lg border border-gray-300 px-3 text-sm focus:ring-2 focus:ring-indigo-500" /></label>
        <label className="min-w-0 text-xs font-medium text-gray-500">Chapter<select value={chapterId} onChange={event => setChapterId(event.target.value)} className="mt-1.5 min-h-11 w-full min-w-0 rounded-lg border border-gray-300 bg-white px-3 text-sm focus:ring-2 focus:ring-indigo-500"><option value="">All chapters</option>{lessonChapters.map(chapter => <option key={chapter.id} value={chapter.id}>{chapter.name}</option>)}</select></label>
      </div>}
      {!!lessonCount && <div className="flex flex-wrap items-center justify-between gap-2"><p role="status" className="text-xs text-gray-500">{filteredChapters.reduce((count, chapter) => count + chapter.lessons.length, 0)} of {lessonCount} lesson plans</p>{(search || chapterId) && <button type="button" onClick={() => { setSearch(''); setChapterId(''); }} className="min-h-11 text-sm font-medium text-indigo-600 hover:underline">Clear filters</button>}</div>}
      {!!lessonCount && !filteredChapters.length && <p className="text-sm text-gray-500">No lesson plans match your search.</p>}
      {!lessonCount ? <p className="rounded-lg border border-dashed border-gray-200 p-6 text-sm text-gray-500">No approved lesson plans available for this subject and class yet.</p>
        : filteredChapters.map(chapter => <section key={chapter.id}>
          <p className="text-xs font-medium text-indigo-600">{chapter.code}</p><h3 className="mt-1 !text-base font-semibold text-gray-900">{chapter.name}</h3>
          <AssignedLessonPlans lessons={chapter.lessons} outcomes={chapter.outcomes} />
        </section>)}
    </Tabs.Content>
  </Tabs.Root>;
}
