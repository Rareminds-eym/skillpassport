import { useEffect, useState } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import { ArrowLeft, ArrowRight, BookOpen, Clock, FileText, Search, Layers, Paperclip, ExternalLink } from 'lucide-react';
import SchoolCoursesSkeleton from './SchoolCoursesSkeleton';
import { apiGet } from '@/shared/api/apiClient';
import { LessonResourceFiles } from '@/features/college-lesson-plans/ui/LessonResourceFiles';
import type { LessonPlanContent } from '@/features/college-lesson-plans/model/types';

type Lesson = { id: string; title: string; duration: number; learning_objectives: string; required_materials: string | null;
  homework: string | null; resource_files: LessonPlanContent['resource_files']; resource_links: LessonPlanContent['resource_links'] };
type Chapter = { id: string; name: string; code: string | null; description: string; estimated_duration: number | null;
  duration_unit: string | null; outcomes: { id: string; outcome: string; bloom_level: string | null }[]; lessons: Lesson[] };
type Course = { id: string; subject: string; subject_code?: string | null; academic_year: string; chapters: Chapter[] };
const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600';
function safeLink(url: string) { try { return ['https:', 'http:'].includes(new URL(url).protocol); } catch { return false; } }

export default function SchoolCoursesTab() {
  const [courses, setCourses] = useState<Course[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [courseId, setCourseId] = useState('');
  const [chapterId, setChapterId] = useState('');
  const [lessonId, setLessonId] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [sort, setSort] = useState('az');
  useEffect(() => {
    if (!courseId) return;
    // Keep the support widget collapsed when entering the lesson reader.
    window.$zoho?.salesiq?.chatwindow?.minimize?.();
    window.$zoho?.salesiq?.chatwindow?.visible?.('hide');
  }, [courseId]);
  useEffect(() => {
    let active = true;
    setLoading(true); setError('');
    apiGet<{ data: { courses: Course[]; message?: string } }>('/school-courses/learner').then(result => {
      if (active) { setCourses(result.data.courses); setMessage(result.data.message || ''); }
    }).catch(e => { if (active) setError(e.message || 'Could not load courses.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [attempt]);
  const course = courses.find(c => c.id === courseId);
  const chapter = course?.chapters.find(c => c.id === chapterId) || course?.chapters[0];
  const lesson = chapter?.lessons.find(l => l.id === lessonId);
  const lessonOrder = course?.chapters.flatMap(ch => ch.lessons.map(item => ({ chapterId: ch.id, ...item }))) || [];
  const lessonIndex = lessonOrder.findIndex(item => item.id === lesson?.id);
  const nextLesson = lessonIndex >= 0 ? lessonOrder[lessonIndex + 1] : undefined;

  if (loading) return <SchoolCoursesSkeleton />;
  if (error) return <div role="alert" className="p-6"><p className="text-red-700">{error}</p><button type="button" className={button+' mt-3 text-blue-600'} onClick={() => setAttempt(a => a+1)}>Try again</button></div>;
  if (!course) {
    const visible = courses.filter(c => {
      const lessons = c.chapters.flatMap(ch => ch.lessons);
      return `${c.subject} ${c.subject_code || ''}`.toLowerCase().includes(search.trim().toLowerCase())
        && (filter !== 'lessons' || lessons.length > 0)
        && (filter !== 'materials' || lessons.some(l => l.resource_files.length > 0));
    }).sort((a,b) => sort === 'za' ? b.subject.localeCompare(a.subject) : a.subject.localeCompare(b.subject));
    const reset = () => { setSearch(''); setFilter('all'); setSort('az'); };
    return <section aria-label="Your school courses" className="space-y-6 p-4 sm:p-6">
      <div><h2 className="!m-0 !text-xl !font-semibold !leading-7 text-gray-900">Your courses</h2>
        <p className="mt-1 !text-sm !leading-6 text-gray-500">Approved subjects and lessons for your class and academic year.</p>
      </div>
      {courses.length > 0 && <>
        <div className="flex flex-col gap-3 lg:flex-row">
          <label className="relative block min-w-0 flex-1"><span className="sr-only">Search by subject name or code</span>
            <Search aria-hidden="true" className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-gray-400" />
            <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by subject name or code" className="min-h-11 w-full rounded-lg border border-gray-200 bg-white py-2.5 pl-10 pr-3 text-sm text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100" />
          </label>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:flex">
            <label><span className="sr-only">Filter courses</span><select value={filter} onChange={e => setFilter(e.target.value)} className="min-h-11 w-full rounded-lg border border-gray-200 bg-white px-3 py-2.5 text-sm text-gray-700 lg:w-48"><option value="all">All courses</option><option value="lessons">Lessons available</option><option value="materials">Materials available</option></select></label>
            <label><span className="sr-only">Sort courses</span><select value={sort} onChange={e => setSort(e.target.value)} className="min-h-11 w-full rounded-lg border border-gray-200 bg-white px-3 py-2.5 text-sm text-gray-700 lg:w-40"><option value="az">Name: A to Z</option><option value="za">Name: Z to A</option></select></label>
          </div>
        </div>
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 text-sm text-gray-500">
          <span>{visible.length} of {courses.length} {courses.length === 1 ? 'course' : 'courses'}</span>
          {(search || filter !== 'all' || sort !== 'az') && <button type="button" onClick={reset} className="min-h-9 px-2 font-medium text-blue-700 hover:underline">Clear filters</button>}
        </div>
      </>}
      {!courses.length ? <div className="rounded-xl border border-dashed border-gray-300 px-5 py-12 text-center"><BookOpen aria-hidden="true" className="mx-auto mb-3 h-8 w-8 text-gray-400" /><h3 className="!m-0 !text-base !font-semibold !leading-6 text-gray-900">No approved courses yet</h3><p className="mx-auto mt-2 max-w-md !text-sm !leading-6 text-gray-600">{message || 'Your approved subjects will appear here for your class and academic year.'}</p></div> : !visible.length ?
        <div className="py-10 text-center"><Search aria-hidden="true" className="mx-auto mb-3 h-7 w-7 text-gray-400" /><p className="!text-sm !leading-6 text-gray-600">No courses match your search and filters.</p><button type="button" onClick={reset} className={button+' mt-3 text-blue-700'}>Clear filters</button></div> :
        <div className="grid gap-5 md:grid-cols-2">{visible.map(c => {
          const lessons = c.chapters.flatMap(ch => ch.lessons);
          const fileCount = lessons.reduce((n,l) => n+l.resource_files.length,0);
          return <article key={c.id} className="min-w-0 rounded-xl border border-gray-200 bg-white transition-colors hover:border-blue-300">
            <button type="button" aria-label={`Open course: ${c.subject}`} onClick={() => { const first = c.chapters.find(ch => ch.lessons.length > 0) || c.chapters[0]; setCourseId(c.id); setChapterId(first?.id || ''); setLessonId(first?.lessons[0]?.id || ''); }} className="group flex h-full w-full flex-col rounded-xl p-5 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 sm:p-6">
              <div className="mb-5 flex w-full flex-wrap items-center justify-between gap-3"><span className="text-xs font-semibold text-blue-700">{c.subject_code || 'Approved curriculum'}</span><span className="text-xs font-medium text-gray-500">{c.academic_year}</span></div>
              <h3 className="!m-0 break-words !text-xl !font-semibold !leading-7 text-gray-900 group-hover:text-blue-800">{c.subject}</h3>
              {!!c.chapters.length && <p className="mt-2 break-words !text-sm !font-normal !leading-6 text-gray-500">{c.chapters.map(ch => ch.name).join(', ')}</p>}
              <div className="mt-auto w-full pt-6">
                <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs font-normal leading-5 text-gray-500">
                  <span className="inline-flex items-center gap-1.5"><Layers aria-hidden="true" className="h-3.5 w-3.5" />{c.chapters.length} {c.chapters.length === 1 ? 'chapter' : 'chapters'}</span>
                  <span className="inline-flex items-center gap-1.5"><FileText aria-hidden="true" className="h-3.5 w-3.5" />{lessons.length} {lessons.length === 1 ? 'lesson' : 'lessons'}</span>
                  {fileCount > 0 && <span className="inline-flex items-center gap-1.5"><Paperclip aria-hidden="true" className="h-3.5 w-3.5" />{fileCount} {fileCount === 1 ? 'file' : 'files'}</span>}
                </div>
                <div className="mt-4 flex min-h-11 items-center justify-between gap-3 border-t border-gray-100 pt-4 text-sm font-semibold text-blue-700">View lessons<ArrowRight aria-hidden="true" className="h-4 w-4" /></div>
              </div>
            </button>
          </article>;
        })}</div>}
    </section>;
  }
  return <section className="min-w-0">
    <header className="flex flex-wrap items-center gap-x-5 gap-y-3 border-b border-gray-200 px-4 py-4 sm:px-6">
      <button type="button" onClick={() => { setCourseId(''); setLessonId(''); }} className={button+' shrink-0 !px-0 text-gray-500 hover:text-blue-700'}><ArrowLeft className="h-4 w-4" />All courses</button>
      <div className="min-w-0 flex-1 border-l border-gray-200 pl-5"><h2 className="!m-0 break-words !text-base !font-semibold !leading-6 text-gray-900">{course.subject}</h2>{course.subject_code && <p className="mt-1 !text-xs !leading-4 text-gray-500">{course.subject_code}</p>}</div>
      <span className="rounded-md bg-gray-50 px-3 py-1.5 text-xs font-medium text-gray-500">{course.academic_year}</span>
    </header>
    <label className="block border-b border-gray-200 p-4 text-sm font-medium text-gray-700 lg:hidden">Course content
      <select className="mt-2 min-h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm" value={lesson ? `lesson:${lesson.id}` : `chapter:${chapter?.id || ''}`} onChange={e => {
        const [kind,id] = e.target.value.split(':');
        if (kind === 'chapter') { setChapterId(id); setLessonId(''); }
        else { const parent = course.chapters.find(ch => ch.lessons.some(l => l.id === id)); if (parent) { setChapterId(parent.id); setLessonId(id); } }
      }}>{course.chapters.map(ch => <optgroup key={ch.id} label={ch.name}><option value={`chapter:${ch.id}`}>Chapter overview</option>{ch.lessons.map(l => <option key={l.id} value={`lesson:${l.id}`}>{l.title}</option>)}</optgroup>)}</select>
    </label>
    <div className={"mx-auto grid max-w-[1800px] min-w-0 items-start lg:grid-cols-[240px_minmax(0,1fr)] " + (lesson ? "xl:grid-cols-[230px_minmax(0,1fr)_270px] 2xl:grid-cols-[260px_minmax(0,1fr)_300px]" : "")}>
      <aside className="hidden self-stretch border-r border-gray-200 bg-gray-50/40 lg:block">
        <div className="px-5 py-5"><h3 className="!m-0 !text-sm !font-semibold !leading-5 text-gray-900">Course content</h3><p className="mt-1 !text-xs !leading-5 text-gray-500">{course.chapters.length} chapters <span className="px-1" aria-hidden="true">/</span> {lessonOrder.length} lessons</p></div>
        <nav aria-label="Chapters and lessons" className="max-h-80 overflow-y-auto lg:max-h-[75vh]">
          {course.chapters.map(ch => <div key={ch.id} className="border-t border-gray-100">
            <button type="button" onClick={() => { setChapterId(ch.id); setLessonId(ch.lessons[0]?.id || ''); }} aria-current={chapter?.id === ch.id && !lesson ? 'page' : undefined}
              className={'w-full border-l-2 px-5 py-3 text-left text-sm leading-5 '+(chapter?.id === ch.id ? 'border-transparent bg-gray-100/70 text-gray-900' : 'border-transparent text-gray-700 hover:bg-gray-100/50')}>
              {ch.code && <span className="mb-1 block text-xs text-gray-500">{ch.code}</span>}<span className="break-words !text-sm font-medium !leading-5">{ch.name}</span>
            </button>
            {chapter?.id === ch.id && ch.lessons.map(l => <button key={l.id} type="button" onClick={() => { setChapterId(ch.id); setLessonId(l.id); }} aria-current={lesson?.id === l.id ? 'page' : undefined}
              className={'flex w-full items-start gap-2 border-l-2 px-5 py-3 text-left text-sm leading-5 '+(lesson?.id === l.id ? 'border-blue-600 bg-blue-50 font-medium text-blue-800' : 'border-transparent text-gray-600 hover:bg-gray-100/50')}><FileText className="mt-0.5 h-4 w-4 shrink-0" /><span className="break-words !text-sm !leading-5">{l.title}</span></button>)}
          </div>)}
        </nav>
      </aside>
      <div className="min-w-0 px-4 py-5 sm:px-6 lg:px-6 2xl:px-8">
        {!chapter ? <p className="text-gray-600">No chapters are available yet.</p> : lesson ? <>
          <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-gray-500">
            <span className="font-medium">Lesson {lessonIndex + 1} of {lessonOrder.length}</span>
            {lesson.duration > 0 && <span className="inline-flex items-center gap-1.5"><Clock className="h-3.5 w-3.5" />{lesson.duration} minutes</span>}
            <button type="button" onClick={() => setLessonId('')} className="ml-auto min-h-8 text-xs font-medium text-gray-500 hover:text-blue-700">Chapter overview<ArrowRight className="ml-1 inline h-3 w-3" /></button>
          </div>
          <h3 className="!m-0 max-w-3xl break-words !text-xl !font-semibold !leading-8 text-gray-900 sm:!text-2xl">{lesson.title}</h3>
          <Tabs.Root key={lesson.id} defaultValue={lesson.resource_files.length || lesson.resource_links.some(l => safeLink(l.url)) ? 'materials' : 'guide'} className="mt-4 min-w-0">
            <Tabs.List aria-label="Lesson content" className="flex gap-6 border-b border-gray-200">
              <Tabs.Trigger value="materials" className="college-course-tab min-h-12 border-b-2 border-transparent px-1 text-sm font-medium text-gray-500 data-[state=active]:border-blue-600 data-[state=active]:text-gray-900">Materials</Tabs.Trigger>
              <Tabs.Trigger value="guide" className="college-course-tab min-h-12 border-b-2 border-transparent px-1 text-sm font-medium text-gray-500 data-[state=active]:border-blue-600 data-[state=active]:text-gray-900">Lesson guide</Tabs.Trigger>
            </Tabs.List>
            <Tabs.Content value="materials" className="min-w-0 pt-5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600">
              {lesson.resource_files.length > 0 && <LessonResourceFiles planId={lesson.id} files={lesson.resource_files} resourceEndpoint="/api/school-courses/resource" player />}
              {lesson.resource_links.some(l => safeLink(l.url)) && <section className="mt-6"><h4 className="!text-sm !font-semibold !leading-6 text-gray-900">Related links</h4>
                <ul className="mt-3 divide-y divide-gray-100">{lesson.resource_links.filter(l => safeLink(l.url)).map((l,i) => <li key={l.id || i}><a href={l.url} target="_blank" rel="noopener noreferrer" className="flex min-h-14 items-center justify-between gap-3 py-3 text-sm text-blue-700 hover:underline"><span className="min-w-0"><span className="block break-words font-medium">{l.title || l.url}</span><span className="mt-1 block break-all text-xs text-gray-500">{new URL(l.url).hostname}</span></span><ExternalLink className="h-4 w-4 shrink-0" aria-hidden="true" /></a></li>)}</ul>
              </section>}
              {!lesson.resource_files.length && !lesson.resource_links.some(l => safeLink(l.url)) && <p className="py-6 !text-sm !leading-7 text-gray-500">No files or links have been added to this lesson. Read the lesson guide for the available content.</p>}
            </Tabs.Content>
            <Tabs.Content value="guide" className="space-y-6 py-5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600">
              {lesson.learning_objectives && <section><h4 className="!text-sm !font-semibold !leading-6 text-gray-900">Lesson objectives</h4><p className="mt-3 whitespace-pre-line break-words !text-sm !leading-7 text-gray-700">{lesson.learning_objectives}</p></section>}
              {lesson.required_materials && <section><h4 className="!text-sm !font-semibold !leading-6 text-gray-900">Before you begin</h4><p className="mt-3 whitespace-pre-line break-words !text-sm !leading-7 text-gray-700">{lesson.required_materials}</p></section>}
              {lesson.homework && <section><h4 className="!text-sm !font-semibold !leading-6 text-gray-900">After this lesson</h4><p className="mt-3 whitespace-pre-line break-words !text-sm !leading-7 text-gray-700">{lesson.homework}</p></section>}
            </Tabs.Content>
          </Tabs.Root>
        </> : <>
          {chapter.code && <p className="text-sm text-blue-600">{chapter.code}</p>}<h3 className="mt-2 break-words !text-xl !font-semibold !leading-8 text-gray-900 sm:!text-2xl">{chapter.name}</h3>
          {chapter.estimated_duration && <p className="mt-3 flex items-center gap-2 text-sm text-gray-500"><Clock className="h-4 w-4" />{chapter.estimated_duration} {chapter.duration_unit}</p>}
          {chapter.description && <p className="mt-6 whitespace-pre-line break-words !text-sm !leading-7 text-gray-700">{chapter.description}</p>}
          {chapter.outcomes.length > 0 && <div className="mt-8"><h4 className="!text-sm !font-semibold !leading-6 text-gray-900">What you will learn</h4><ol className="mt-4 list-decimal space-y-4 pl-5">{chapter.outcomes.map(o => <li key={o.id} className="pl-1 text-gray-700"><p className="break-words !text-sm !leading-7">{o.outcome}</p>{o.bloom_level && <p className="mt-1 text-xs text-gray-500">{o.bloom_level}</p>}</li>)}</ol></div>}
          <div className="mt-8 border-t border-gray-200 pt-6"><h4 className="!text-sm !font-semibold !leading-6 text-gray-900">Lessons</h4>
            {!chapter.lessons.length ? <p className="mt-3 text-sm text-gray-500">No lessons have been approved for this chapter yet.</p> : <div className="mt-4 divide-y divide-gray-100">{chapter.lessons.map(l => <button key={l.id} type="button" onClick={() => setLessonId(l.id)} className="flex min-h-16 w-full items-center justify-between gap-3 py-4 text-left text-sm text-gray-800 hover:text-blue-600"><span className="min-w-0 break-words font-medium">{l.title}{l.duration > 0 && <span className="mt-1 block font-normal text-gray-500">{l.duration} minutes</span>}</span><ArrowRight className="h-4 w-4 shrink-0" /></button>)}</div>}
          </div>
        </>}
        {lesson && <footer className="mt-8 flex flex-wrap items-center justify-between gap-4 border-t border-gray-200 pt-6">
          <button type="button" className={button+' text-gray-600'} onClick={() => { setCourseId(''); setLessonId(''); }}>All courses</button>
          {nextLesson && <div className="min-w-0 max-w-md text-right"><button type="button" className={button+' bg-blue-600 text-white hover:bg-blue-700'} onClick={() => { setChapterId(nextLesson.chapterId); setLessonId(nextLesson.id); }}>Next lesson<ArrowRight className="h-4 w-4 shrink-0" /></button><p className="mt-2 break-words !text-xs !leading-5 text-gray-500">Up next: {nextLesson.title}</p></div>}
        </footer>}
      </div>
      {chapter && lesson && <aside aria-label="Chapter overview" className="border-t border-gray-200 px-5 py-6 lg:col-span-2 xl:col-span-1 xl:border-l xl:border-t-0">
        <h3 className="!m-0 !text-xs !font-semibold !uppercase !tracking-wide !leading-5 text-gray-500">About this chapter</h3>
        
        {chapter.description && <p className="mt-3 whitespace-pre-line break-words !text-sm !leading-7 text-gray-600">{chapter.description}</p>}
        {!!chapter.outcomes.length && <section className="mt-6 border-t border-gray-200 pt-5"><h4 className="!text-sm !font-semibold !leading-6 text-gray-900">Learning outcomes</h4><ul className="mt-3 list-disc space-y-3 pl-4">{chapter.outcomes.map(o => <li key={o.id} className="break-words !text-sm !leading-7 text-gray-600">{o.outcome}</li>)}</ul></section>}
      </aside>}
    </div>
  </section>;
}
