import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { XMarkIcon, TrashIcon, UserPlusIcon, PencilSquareIcon } from '@heroicons/react/24/outline';
import toast from 'react-hot-toast';
import {
  addAssignmentSubject, linkAssignmentSubject, loadTeacherAssignments, removeTeacherAssignment, saveTeacherAssignment,
  type AssignmentConfiguration, type AssignmentSubject, type TeacherAssignment,
} from '../../api/teacherAssignments';

const field = 'block min-w-0 max-w-full w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:bg-gray-100 disabled:text-gray-500';
const normalize = (value: string) => value.trim().toLowerCase();
const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong. Please try again.';

export function AssignEducatorModal({ classItem, onClose, onUpdate }: {
  classItem: { id: string; name: string; academic_year: string };
  educators?: unknown; // Kept compatible with the existing class page; options come from verified school scope.
  onClose: () => void;
  onUpdate: () => void;
}) {
  const [config, setConfig] = useState<AssignmentConfiguration | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [subjectId, setSubjectId] = useState('');
  const [teacherId, setTeacherId] = useState('');
  const [isPrimary, setIsPrimary] = useState(false);
  const [addingSubject, setAddingSubject] = useState(false);
  const [existingId, setExistingId] = useState('');
  const [draft, setDraft] = useState({ name: '', code: '', type: 'core' });
  const [subjectError, setSubjectError] = useState('');
  const [removing, setRemoving] = useState<TeacherAssignment | null>(null);
  const subjectSelect = useRef<HTMLSelectElement>(null);
  const load = async () => {
    setLoading(true); setError(''); setSubjectId(''); setTeacherId(''); setIsPrimary(false); setRemoving(null);
    try { setConfig(await loadTeacherAssignments(classItem.id)); }
    catch (failure) { setError(errorMessage(failure)); }
    finally { setLoading(false); }
  };
  useEffect(() => {
    let active = true;
    loadTeacherAssignments(classItem.id).then(data => { if (active) setConfig(data); })
      .catch(failure => { if (active) setError(errorMessage(failure)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [classItem.id]);

  const linked = config?.subjects.filter(subject => subject.class_ids.includes(classItem.id)) || [];
  const unlinked = config?.subjects.filter(subject => !subject.class_ids.includes(classItem.id)) || [];
  const selected = linked.find(subject => subject.id === subjectId);
  const current = config?.assignments.filter(assignment => assignment.academic_year === config.schoolClass.academic_year
    && normalize(assignment.subject) === normalize(selected?.name || '')) || [];
  const chooseSubject = (id: string) => {
    setSubjectId(id); setError(''); setRemoving(null);
    const subject = linked.find(item => item.id === id);
    const assignment = config?.assignments.find(item => item.academic_year === config.schoolClass.academic_year
      && normalize(item.subject) === normalize(subject?.name || ''));
    setTeacherId(assignment?.educator_id || ''); setIsPrimary(assignment?.is_primary || false);
  };
  const save = async () => {
    if (!selected || !teacherId || busy) return;
    setBusy(true); setError('');
    try {
      const saved = await saveTeacherAssignment({ classId: classItem.id, subjectId, educatorId: teacherId,
        assignmentId: current[0]?.id, isPrimary });
      const teacher = config?.educators.find(item => item.id === saved.educator_id) || null;
      setConfig(previous => previous ? { ...previous, assignments: [
        ...previous.assignments.filter(item => item.id !== saved.id), { ...saved, school_educators: teacher },
      ] } : previous);
      setSubjectId(''); setTeacherId(''); setIsPrimary(false);
      toast.success(current.length ? 'Teacher assignment updated' : 'Teacher assigned'); onUpdate();
    } catch (failure) { setError(errorMessage(failure)); }
    finally { setBusy(false); }
  };
  const saveSubject = async () => {
    setBusy(true); setSubjectError('');
    try {
      const existing = unlinked.find(item => item.id === existingId);
      const saved: AssignmentSubject = existing
        ? await linkAssignmentSubject(classItem.id, existing)
        : await addAssignmentSubject(classItem.id, draft);
      setConfig(previous => previous ? { ...previous, subjects: [
        ...previous.subjects.filter(item => item.id !== saved.id), saved,
      ].sort((a, b) => a.name.localeCompare(b.name)) } : previous);
      setSubjectId(saved.id); setTeacherId(''); setIsPrimary(false); setAddingSubject(false);
      setDraft({ name: '', code: '', type: 'core' }); setExistingId('');
      toast.success(existing ? 'Subject linked to this class' : 'Subject created and linked to this class');
      requestAnimationFrame(() => subjectSelect.current?.focus());
    } catch (failure) { setSubjectError(errorMessage(failure)); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    if (!removing || busy) return;
    setBusy(true); setError('');
    try {
      await removeTeacherAssignment(removing.id);
      setConfig(previous => previous ? { ...previous, assignments: previous.assignments.filter(item => item.id !== removing.id) } : previous);
      setRemoving(null); setSubjectId(''); setTeacherId(''); setIsPrimary(false);
      toast.success('Teacher assignment removed'); onUpdate();
    } catch (failure) { setError(errorMessage(failure)); }
    finally { setBusy(false); }
  };
  const active = config?.schoolClass.account_status === 'active';

  return <Dialog.Root open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-50 bg-gray-900/50" />
      <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-4">
      <Dialog.Content className="pointer-events-auto box-border max-h-[calc(100dvh_-_2rem)] w-full min-w-0 max-w-4xl overflow-x-hidden overflow-y-auto rounded-xl bg-white p-5 shadow-xl !outline-none sm:p-6">
        <div className="flex items-start justify-between gap-4 border-b border-gray-200 pb-4">
          <div><div className="flex items-center gap-3"><Dialog.Title className="!text-lg font-semibold text-gray-900">Assign Educators</Dialog.Title><span className="inline-flex items-center rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-semibold text-green-700">{config?.assignments.length || 0}</span></div>
            <Dialog.Description className="mt-1 text-sm text-gray-600">{config?.schoolClass.name || classItem.name} · {config?.schoolClass.academic_year || classItem.academic_year}</Dialog.Description>
          </div>
          <Dialog.Close disabled={busy} aria-label="Close teacher assignments" className="rounded-lg p-2 text-gray-500 hover:bg-gray-100 focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-50"><XMarkIcon className="h-5 w-5" /></Dialog.Close>
        </div>
        {error && <div role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}
          <button type="button" disabled={busy || loading} onClick={load} className="ml-3 underline disabled:opacity-50">{config ? 'Reload assignments' : 'Try again'}</button></div>}
        {loading ? <div role="status" className="py-12 text-center text-sm text-gray-500">Loading subjects and teacher assignments…</div> : config && <div className="mt-5 grid min-w-0 grid-cols-1 items-start gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,300px)]">
          <section className="min-w-0" aria-label="Current teacher assignments">
            
            {config.assignments.length === 0 ? <p className="rounded-lg border border-gray-200 px-6 py-10 text-center text-sm text-gray-500">No educators assigned yet. Select a subject and educator for this class.</p> : <ul className="!m-0 !list-none divide-y divide-gray-200 rounded-lg border border-gray-200 !p-0">
              {config.assignments.map(assignment => <li key={assignment.id} className="flex min-w-0 items-start justify-between gap-3 p-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="!m-0 break-words !text-sm font-semibold leading-6 text-gray-900">{assignment.school_educators ? `${assignment.school_educators.first_name} ${assignment.school_educators.last_name}` : 'Teacher unavailable'}</p>
                    {assignment.is_primary && <span className="inline-flex rounded-md bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700">Class teacher</span>}
                  </div>
                  <p className="!mb-0 !mt-1 break-all text-sm leading-5 text-gray-500"><span className="sr-only">Email: </span>{assignment.school_educators?.email || 'Email not available'}</p>
                  <dl className="!mb-0 !mt-3 flex flex-wrap items-baseline gap-x-2 gap-y-1 border-t border-gray-100 pt-3">
                    <dt className="text-xs text-gray-500">Subject</dt>
                    <dd className="!m-0 break-words text-sm font-medium text-gray-800">{assignment.subject}</dd>
                    {assignment.academic_year !== config.schoolClass.academic_year && <><dt className="text-xs text-gray-500">Academic year</dt><dd className="!m-0 text-sm text-gray-700">{assignment.academic_year}</dd></>}
                  </dl>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button type="button" aria-label={`Change teacher for ${assignment.subject}`} title="Change teacher" disabled={busy || addingSubject || !active} onClick={() => {
                    const subject = linked.find(item => normalize(item.name) === normalize(assignment.subject));
                    if (subject) { chooseSubject(subject.id); subjectSelect.current?.focus(); }
                    else setError('Link this subject to the class before changing its teacher.');
                  }} className="inline-flex h-10 w-10 items-center justify-center rounded-md text-gray-500 transition-colors hover:bg-indigo-50 hover:text-indigo-600 focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"><PencilSquareIcon aria-hidden="true" className="h-5 w-5" /></button>
                  <button type="button" disabled={busy || addingSubject} onClick={() => setRemoving(assignment)} aria-label={`Remove teacher assignment for ${assignment.subject}`} title="Remove assignment" className="inline-flex h-10 w-10 items-center justify-center rounded-md text-gray-500 transition-colors hover:bg-red-50 hover:text-red-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"><TrashIcon aria-hidden="true" className="h-5 w-5" /></button>
                </div>
              </li>)}
            </ul>}
            {removing && <div className="mt-4 rounded-lg border border-red-200 p-4" role="group" aria-label="Confirm removal">
              <p className="text-sm text-gray-700">Remove the teacher assignment for <strong>{removing.subject}</strong>? The subject will stay linked to this class.</p>
              <div className="mt-3 flex gap-3"><button autoFocus type="button" disabled={busy} onClick={remove} className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">{busy ? 'Removing…' : 'Remove assignment'}</button><button type="button" disabled={busy} onClick={() => setRemoving(null)} className="px-3 py-2 text-sm text-gray-600">Cancel</button></div>
            </div>}
          </section>
          <section className="min-w-0 rounded-lg border border-gray-200 bg-gray-50 p-4" aria-label="Assign subject teacher">
            <h3 className="!text-sm font-medium text-gray-900">{current.length ? 'Change Educator' : 'Assign Educator'}</h3>
            {!active && <p className="mt-2 text-sm text-amber-700">Activate this class before assigning teachers.</p>}
            <fieldset disabled={busy || !active} className="mt-4 min-w-0 space-y-4">
              <div><label htmlFor="assignment-subject" className="mb-1 block text-xs font-medium text-gray-700">Subject</label>
                <select ref={subjectSelect} id="assignment-subject" className={field} value={subjectId} disabled={addingSubject} onChange={event => {
                  if (event.target.value === '__add__') { setAddingSubject(true); setSubjectError(''); } else chooseSubject(event.target.value);
                }}><option value="">Select subject</option>{linked.map(subject => <option key={subject.id} value={subject.id}>{subject.name} ({subject.subject_code})</option>)}<option value="__add__">+ Add subject…</option></select>
                {!linked.length && <p className="mt-2 text-xs text-gray-500">No subjects linked to this class yet.</p>}
              </div>
              {addingSubject ? <form onSubmit={event => { event.preventDefault(); void saveSubject(); }} className="min-w-0 space-y-3 border-t border-gray-200 pt-4">
                <h4 className="!text-sm font-semibold text-gray-900">Add subject to this class</h4>
                {unlinked.length > 0 && <div><label htmlFor="existing-subject" className="mb-1 block text-sm text-gray-700">Use existing subject or create new</label><select id="existing-subject" autoFocus className={field} value={existingId} onChange={event => { setExistingId(event.target.value); setSubjectError(''); }}><option value="">Create a new subject</option>{unlinked.map(subject => <option key={subject.id} value={subject.id}>{subject.name} ({subject.subject_code})</option>)}</select></div>}
                {!existingId && <>
                  <div><label htmlFor="new-subject-name" className="mb-1 block text-sm text-gray-700">Subject name</label><input id="new-subject-name" autoFocus={!unlinked.length} required minLength={2} maxLength={100} className={field} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></div>
                  <div><label htmlFor="new-subject-code" className="mb-1 block text-sm text-gray-700">Subject code</label><input id="new-subject-code" required maxLength={30} pattern="[A-Za-z0-9_-]+" title="Use letters, numbers, hyphens or underscores" className={field} value={draft.code} onChange={event => setDraft({ ...draft, code: event.target.value.toUpperCase() })} /></div>
                  <div><label htmlFor="new-subject-type" className="mb-1 block text-sm text-gray-700">Subject type</label><select id="new-subject-type" className={field} value={draft.type} onChange={event => setDraft({ ...draft, type: event.target.value })}><option value="core">Core</option><option value="elective">Elective</option><option value="skill">Skill</option></select></div>
                </>}
                <p className="text-xs text-gray-500">Will be linked to {config.schoolClass.name} · {config.schoolClass.academic_year}.</p>
                {subjectError && <p role="alert" className="text-sm text-red-600">{subjectError}</p>}
                <div className="flex flex-wrap gap-2"><button type="submit" className="rounded-lg bg-indigo-600 px-3 py-2.5 text-sm font-medium text-white disabled:opacity-50">{busy ? 'Saving…' : existingId ? 'Link subject' : 'Create subject'}</button><button type="button" onClick={() => { setAddingSubject(false); setSubjectError(''); subjectSelect.current?.focus(); }} className="px-3 py-2.5 text-sm text-gray-600">Cancel</button></div>
              </form> : <>
                {current.length > 0 && <p className="text-sm text-gray-600">Currently assigned to {current[0].school_educators ? `${current[0].school_educators.first_name} ${current[0].school_educators.last_name}` : 'an unavailable teacher'}. Saving will replace this assignment.</p>}
                {current.length > 1 && <p role="alert" className="text-sm text-red-600">This subject has duplicate assignments. Remove the extra assignment before changing the teacher.</p>}
                <div><label htmlFor="assignment-teacher" className="mb-1 block text-xs font-medium text-gray-700">Select Educator</label><select id="assignment-teacher" className={field} value={teacherId} disabled={!subjectId} onChange={event => setTeacherId(event.target.value)}><option value="">Choose an educator...</option>{config.educators.map(teacher => <option key={teacher.id} value={teacher.id}>{teacher.first_name} {teacher.last_name}{teacher.email ? ` (${teacher.email})` : ''}</option>)}</select>{!config.educators.length && <p className="mt-2 text-xs text-gray-500">No active educators are available in this school.</p>}</div>
                <label className="flex min-w-0 items-start gap-2 text-xs leading-5 text-gray-700"><input type="checkbox" checked={isPrimary} onChange={event => setIsPrimary(event.target.checked)} className="mt-1 h-4 w-4 shrink-0 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500" />Set as primary class teacher</label>
                <button type="button" onClick={save} disabled={!subjectId || !teacherId || current.length > 1} className="inline-flex w-full items-center justify-center rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-gray-300"><UserPlusIcon className="mr-2 h-4 w-4 shrink-0" />{busy ? 'Saving…' : current.length ? 'Save change' : 'Assign Educator'}</button>
              </>}
            </fieldset>
          </section>
        </div>}
      </Dialog.Content>
      </div>
    </Dialog.Portal>
  </Dialog.Root>;
}
