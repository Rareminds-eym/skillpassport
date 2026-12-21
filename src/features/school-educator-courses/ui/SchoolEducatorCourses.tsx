import { SchoolSubjectContent } from './SchoolSubjectContent';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import * as Dialog from '@radix-ui/react-dialog';
import { BookOpenIcon, MagnifyingGlassIcon, ArrowRightIcon, XMarkIcon, AcademicCapIcon } from '@heroicons/react/24/outline';
import { useUser } from '@/shared/model/authStore';
import { getAssignedSchoolSubjects, type AssignedSchoolSubject } from '../api/schoolEducatorCourses';

const selectStyle = 'mt-1.5 block min-h-11 w-full min-w-0 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-700 focus:ring-2 focus:ring-indigo-500';
const options = (values: string[]) => [...new Set(values)].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

export function SchoolEducatorCourses({ embedded = false }: { embedded?: boolean }) {
  const actor = useUser();
  const query = useQuery({ queryKey: ['school-educator-subjects', 'with-lesson-details-v2', actor?.id], queryFn: getAssignedSchoolSubjects, enabled: Boolean(actor?.id) });
  const [search, setSearch] = useState('');
  const [year, setYear] = useState('');
  const [grade, setGrade] = useState('');
  const [section, setSection] = useState('');
  const [subject, setSubject] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const courseButton = useRef<HTMLButtonElement | null>(null);
  const courses = query.data || [];
  const years = options(courses.map(course => course.academic_year)).reverse();
  const inYear = courses.filter(course => !year || course.academic_year === year);
  const inGrade = inYear.filter(course => !grade || course.grade === grade);
  const inSection = inGrade.filter(course => !section || course.section === section);
  const subjects = [...new Map(inSection.map(course => [course.subject_id, course.subject])).entries()].sort((a,b) => a[1].localeCompare(b[1]));
  const visible = inSection.filter(course => (!subject || course.subject_id === subject)
    && `${course.subject} ${course.subject_code} ${course.class_name} ${course.academic_year}`.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a,b) => b.academic_year.localeCompare(a.academic_year) || a.class_name.localeCompare(b.class_name, undefined, { numeric: true }) || a.subject.localeCompare(b.subject));
  const selected = courses.find(course => course.id === selectedId);
  useEffect(() => { if (!selected) setSelectedId(null); }, [selected]);
  const clear = () => { setSearch(''); setYear(''); setGrade(''); setSection(''); setSubject(''); };
  const hasFilters = Boolean(search || year || grade || section || subject);
  const openCourse = (course: AssignedSchoolSubject) => { setSelectedId(course.id); };

  return <section className="space-y-5" aria-label="Assigned school subjects">
    {!embedded && <div><h1 className="!text-2xl font-semibold text-gray-900">My subjects</h1><p className="mt-1 text-sm text-gray-600">Subjects assigned to you by class, section and academic year.</p></div>}
    <div className="flex flex-wrap items-center justify-between gap-3">
      <label className="relative block w-full sm:max-w-lg"><span className="sr-only">Search assigned subjects</span><MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-3 h-5 w-5 text-gray-400" aria-hidden="true" /><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search subject, code or class" className="min-h-11 w-full rounded-lg border border-gray-300 bg-white py-2 pl-10 pr-3 text-sm focus:ring-2 focus:ring-indigo-500" /></label>
      {query.data && <p role="status" className="text-sm text-gray-500">{visible.length} of {courses.length} assignments</p>}
    </div>
    <div className="grid gap-3 rounded-xl border border-gray-200 bg-white p-4 sm:grid-cols-2 xl:grid-cols-4">
      <label className="min-w-0 text-xs font-medium text-gray-600">Academic year<select className={selectStyle} value={year} onChange={event => { setYear(event.target.value); setGrade(''); setSection(''); setSubject(''); }}><option value="">All academic years</option>{years.map(value => <option key={value}>{value}</option>)}</select></label>
      <label className="min-w-0 text-xs font-medium text-gray-600">Class<select className={selectStyle} value={grade} onChange={event => { setGrade(event.target.value); setSection(''); setSubject(''); }}><option value="">All classes</option>{options(inYear.map(course => course.grade)).map(value => <option key={value} value={value}>Grade {value}</option>)}</select></label>
      <label className="min-w-0 text-xs font-medium text-gray-600">Section<select className={selectStyle} value={section} onChange={event => { setSection(event.target.value); setSubject(''); }}><option value="">All sections</option>{options(inGrade.map(course => course.section)).map(value => <option key={value} value={value}>Section {value}</option>)}</select></label>
      <label className="min-w-0 text-xs font-medium text-gray-600">Subject<select className={selectStyle} value={subject} onChange={event => setSubject(event.target.value)}><option value="">All subjects</option>{subjects.map(([id,name]) => <option key={id} value={id}>{name}</option>)}</select></label>
      {hasFilters && <button type="button" onClick={clear} className="min-h-10 justify-self-start text-sm font-medium text-indigo-600 hover:underline">Clear filters</button>}
    </div>
    {query.isPending ? <div role="status" aria-label="Loading assigned subjects" className="grid gap-5 md:grid-cols-2">{[0,1,2,3].map(item => <div key={item} className="h-56 rounded-xl border border-gray-200 bg-gray-100 motion-safe:animate-pulse" />)}</div>
      : query.isError ? <div role="alert" className="rounded-xl border border-red-200 bg-white p-6"><p className="text-sm text-red-700">Unable to load your assigned subjects.</p><button type="button" onClick={() => query.refetch()} className="mt-3 min-h-10 text-sm font-medium text-indigo-600">Try again</button></div>
      : !visible.length ? <div className="rounded-xl border border-gray-200 bg-white p-8 text-center"><BookOpenIcon className="mx-auto h-8 w-8 text-gray-400" /><h2 className="mt-3 !text-base font-semibold">{courses.length ? 'No matching subjects' : 'No subjects assigned yet'}</h2><p className="mt-2 text-sm text-gray-500">{courses.length ? 'Adjust your search or filters.' : 'Your school administrator needs to assign a subject and class to you.'}</p></div>
      : <div className="grid gap-5 md:grid-cols-2">{visible.map(course => <article key={course.id} className="flex min-w-0 flex-col rounded-xl border border-gray-200 bg-white p-5">
        <div className="flex items-center justify-between gap-3 text-xs"><span className="font-medium text-indigo-600">{course.subject_code}</span><span className="text-gray-500">{course.academic_year}</span></div>
        <h2 className="mt-4 break-words !text-lg font-semibold text-gray-900">{course.subject}</h2>
        <p className="mt-2 flex items-center gap-2 text-sm text-gray-600"><AcademicCapIcon className="h-4 w-4 shrink-0" />{course.class_name}</p>
        <p className="mt-3 text-sm text-gray-500">{course.curriculum_id ? `${course.chapters.length} chapters · ${course.chapters.reduce((count,item) => count + (item.outcomes?.length || 0),0)} learning outcomes · ${course.chapters.reduce((count,item) => count + (item.lessons?.length || 0),0)} lesson plans` : 'Approved curriculum not available yet'}</p>
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 pt-4"><span className="text-xs text-gray-500">Read only{course.is_primary ? ' · Class teacher' : ''}</span><button type="button" onClick={event => { courseButton.current = event.currentTarget; openCourse(course); }} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700">View subject<ArrowRightIcon className="h-4 w-4" /></button></div>
      </article>)}</div>}
    <Dialog.Root open={Boolean(selected)} onOpenChange={open => { if (!open) setSelectedId(null); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-gray-900/50" />
        <Dialog.Content onCloseAutoFocus={event => { event.preventDefault(); courseButton.current?.focus(); }} className="fixed inset-y-0 right-0 z-50 flex h-dvh w-full max-w-2xl flex-col bg-white shadow-2xl !outline-none">
          {selected && <>
            <div className="shrink-0 border-b border-gray-200 px-4 py-3 sm:px-6 sm:py-4">
              <div className="mb-2 flex items-center justify-between gap-3">
                <span className="rounded-md bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-600">{selected.subject_code}</span>
                <Dialog.Close aria-label="Close subject" className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600"><XMarkIcon className="h-5 w-5" /></Dialog.Close>
              </div>
              <Dialog.Title className="!text-xl !leading-7 font-semibold text-gray-900">{selected.subject}</Dialog.Title>
              <Dialog.Description className="mt-2 !text-sm !leading-6 text-gray-500">{selected.class_name} · {selected.academic_year}</Dialog.Description>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
                <p className="!m-0 text-xs text-gray-500">{selected.chapters.length} chapters {String.fromCharCode(183)} {selected.chapters.reduce((count, chapter) => count + (chapter.outcomes?.length || 0), 0)} learning outcomes</p>
                {selected.curriculum_id && <span className="rounded-md border border-gray-200 bg-gray-50 px-2.5 py-1 text-xs font-medium text-gray-600">Published · Read only</span>}
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 sm:px-6 sm:pb-6"><SchoolSubjectContent key={selected.id} course={selected} /></div>
          </>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </section>;
}
