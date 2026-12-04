/* eslint-disable @typescript-eslint/no-explicit-any */
import * as React from 'react';
import { useState } from 'react';
import toast from 'react-hot-toast';
import WorkflowNotice from '../WorkflowNotice';
import ModalWrapper from '../ModalWrapper';
import {
  PlusCircleIcon,
  TrashIcon,
  UserGroupIcon,
  ChevronRightIcon,
  ArrowLeftIcon,
  CheckCircleIcon,
  ExclamationCircleIcon,
  CalendarIcon,
  ExclamationTriangleIcon,
  EyeIcon,
  MapPinIcon,
  InformationCircleIcon,
  LightBulbIcon,
} from '@heroicons/react/24/outline';
import { UIExam } from '@/features/exams';

import { WorkflowStage } from '../types';
import { examReadiness } from '../../model/workflow';

interface InvigilationStepProps {
  exam: UIExam;
  updateExam: (updates: Partial<UIExam>) => Promise<void>;
  setActiveStep: (step: WorkflowStage) => void;
  createInvigilationAssignment: (examId: string, assignment: any) => Promise<any>;
  deleteInvigilationAssignment: (examId: string, assignmentId: string) => Promise<void>;
  teachers: any[];
  saveInvigilation?: (examId: string, duties: UIExam["invigilation"]) => Promise<void>;
}

const InvigilationStep: React.FC<InvigilationStepProps> = ({
  exam,
  updateExam,
  setActiveStep,

  teachers,
  saveInvigilation,
}) => {
  const [pendingOwner, setPendingOwner] = useState<UIExam['invigilation'][number] | null>(null);
  const [draft, setDraft] = useState(() => exam.invigilation);
  const [saved, setSaved] = useState(() => exam.invigilation);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const saveChanges = async () => {
    if (!saveInvigilation || !dirty || assigning) return;
    setAssigning(true); setAssignmentError('');
    try { await saveInvigilation(exam.id, draft); setSaved(draft); toast.success('Invigilation changes saved.'); }
    catch (error) { setAssignmentError(error instanceof Error ? error.message : 'Could not save invigilation changes.'); }
    finally { setAssigning(false); }
  };
  const [assignmentError, setAssignmentError] = useState('');
  const [assigning, setAssigning] = useState(false);
  const [invEntry, setInvEntry] = useState({ timetableEntryId: "", teacherId: "", room: "" });

  // Handler for exam session selection with auto room population
  const handleExamSessionChange = (timetableEntryId: string) => {
    if (timetableEntryId) {
      const selectedTimetableEntry = exam.timetable.find(t => t.id === timetableEntryId);
      setInvEntry({
        ...invEntry,
        timetableEntryId: timetableEntryId,
        room: selectedTimetableEntry?.room || ""
      });
    } else {
      setInvEntry({ ...invEntry, timetableEntryId: "", room: "" });
    }
  };

  // Check if all exam sessions have at least one invigilator assigned
  const areAllSessionsCovered = () => {
    if (exam.timetable.length === 0) return false;

    return exam.timetable.every(timetableEntry =>
      draft.some(duty => duty.timetableEntryId === timetableEntry.id)
    );
  };

  // Get uncovered sessions for display
  const getUncoveredSessions = () => {
    return exam.timetable.filter(timetableEntry =>
      !draft.some(duty => duty.timetableEntryId === timetableEntry.id)
    );
  };

  // Get count of unique sessions that have at least one invigilator
  const getCoveredSessionsCount = () => {
    return exam.timetable.filter(timetableEntry =>
      draft.some(duty => duty.timetableEntryId === timetableEntry.id)
    ).length;
  };

  // Get coverage percentage based on unique sessions covered
  const getCoveragePercentage = () => {
    if (exam.timetable.length === 0) return 0;
    return Math.round((getCoveredSessionsCount() / exam.timetable.length) * 100);
  };

  const addInvigilation = async () => {
    if (assigning) return;
    setAssignmentError('');
    if (!invEntry.timetableEntryId || !invEntry.teacherId) {
      setAssignmentError('Please select both an exam session and a teacher.');
      return;
    }

    const ttEntry = exam.timetable.find(t => t.id === invEntry.timetableEntryId);
    const teacher = teachers.find(t => t.id === invEntry.teacherId);

    if (!ttEntry || !teacher) {
      setAssignmentError('Invalid selection. Please try again.');
      return;
    }

    // Check if teacher is already assigned to another exam at the same time
    const teacherConflict = draft.some(duty =>
      duty.teacherId === invEntry.teacherId &&
      duty.date === ttEntry.date && duty.timetableEntryId !== ttEntry.id && duty.startTime.slice(0,5) < ttEntry.endTime.slice(0,5) && duty.endTime.slice(0,5) > ttEntry.startTime.slice(0,5) &&
      duty.timetableEntryId !== invEntry.timetableEntryId
    );

    if (teacherConflict) {
      setAssignmentError(`${teacher.name} is already assigned to another exam session on this date. Please choose a different teacher or time.`);
      return;
    }

    if (draft.some(duty => duty.teacherId === teacher.id && duty.timetableEntryId === ttEntry.id)) { setAssignmentError('This teacher is already assigned to this exam session.'); return; }
    setDraft(current => [...current, {id: `draft-${crypto.randomUUID()}`, timetableEntryId: ttEntry.id, teacherId: teacher.id, teacherName: teacher.name, date: ttEntry.date, startTime: ttEntry.startTime, endTime: ttEntry.endTime, room: ttEntry.room || '', isAttendanceOwner: !current.some(duty => duty.timetableEntryId === ttEntry.id)}]);
    setInvEntry({timetableEntryId: '', teacherId: '', room: ''});
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h3 className="text-lg font-semibold text-gray-900">Assign Invigilation Duties</h3>
          <p className="text-sm text-gray-500 mt-1">Assign teachers to supervise exam sessions</p>
        </div>
        <div className="shrink-0 sm:text-right">
          <span className="text-sm font-medium text-gray-600">
            {getCoveredSessionsCount()} / {exam.timetable.length} sessions covered
          </span>
          <div className="text-xs text-gray-500 mt-1">
            {exam.timetable.length === 0 && (
              <span className="text-amber-600 inline-flex items-center gap-1"><ExclamationTriangleIcon className="h-4 w-4 shrink-0" aria-hidden="true" /> No timetable entries</span>
            )}
            {exam.timetable.length > 0 && getCoveredSessionsCount() === 0 && (
              <span className="text-amber-600 inline-flex items-center gap-1"><ExclamationTriangleIcon className="h-4 w-4 shrink-0" aria-hidden="true" /> No sessions covered</span>
            )}
            {exam.timetable.length > 0 && getCoveredSessionsCount() > 0 && getCoveredSessionsCount() < exam.timetable.length && (
              <span className="text-amber-600 inline-flex items-center gap-1"><ExclamationTriangleIcon className="h-4 w-4 shrink-0" aria-hidden="true" /> {getUncoveredSessions().length} sessions need coverage</span>
            )}
            {exam.timetable.length > 0 && getCoveredSessionsCount() === exam.timetable.length && (
              <span className="text-green-600 inline-flex items-center gap-1"><CheckCircleIcon className="h-4 w-4 shrink-0" aria-hidden="true" /> All sessions covered</span>
            )}
            {draft.length > getCoveredSessionsCount() && (
              <span className="text-blue-600 inline-flex items-center gap-1"><InformationCircleIcon className="h-4 w-4 shrink-0" aria-hidden="true" /> {draft.length - getCoveredSessionsCount()} additional duties assigned</span>
            )}
          </div>
        </div>
      </div>

      {/* Status Overview */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-blue-50 rounded-lg p-4 border border-blue-100">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-blue-100 rounded-lg">
              <CalendarIcon className="h-5 w-5 text-blue-600" />
            </div>
            <div>
              <p className="text-sm font-medium text-blue-900">Exam Sessions</p>
              <p className="text-2xl font-bold text-blue-700">{exam.timetable.length}</p>
            </div>
          </div>
        </div>
        <div className="bg-purple-50 rounded-lg p-4 border border-purple-100">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-purple-100 rounded-lg">
              <UserGroupIcon className="h-5 w-5 text-purple-600" />
            </div>
            <div>
              <p className="text-sm font-medium text-purple-900">Total Duties</p>
              <p className="text-2xl font-bold text-purple-700">{draft.length}</p>
              <p className="text-xs text-purple-600 mt-1">
                {getCoveredSessionsCount()} sessions covered
              </p>
            </div>
          </div>
        </div>
        <div className={`rounded-lg p-4 border ${
          areAllSessionsCovered()
            ? 'bg-green-50 border-green-100'
            : 'bg-amber-50 border-amber-100'
        }`}>
          <div className="flex items-center gap-3">
            <div className={`p-2 rounded-lg ${
              areAllSessionsCovered()
                ? 'bg-green-100'
                : 'bg-amber-100'
            }`}>
              {areAllSessionsCovered() ? (
                <CheckCircleIcon className="h-5 w-5 text-green-600" />
              ) : (
                <ExclamationCircleIcon className="h-5 w-5 text-amber-600" />
              )}
            </div>
            <div>
              <p className={`text-sm font-medium ${
                areAllSessionsCovered()
                  ? 'text-green-900'
                  : 'text-amber-900'
              }`}>Coverage Status</p>
              <p className={`text-lg font-bold ${
                areAllSessionsCovered()
                  ? 'text-green-700'
                  : 'text-amber-700'
              }`}>
                {exam.timetable.length === 0 ? 'No Sessions' :
                 areAllSessionsCovered() ? 'Complete' :
                 `${getCoveragePercentage()}%`}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Warning for uncovered sessions */}
      {!areAllSessionsCovered() && getUncoveredSessions().length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-4">
          <div className="flex items-start gap-3">
            <ExclamationTriangleIcon className="h-5 w-5 text-amber-600 flex-shrink-0 mt-0.5" />
            <div className="flex-1">
              <h4 className="text-sm font-medium text-amber-900 mb-2">
                {getUncoveredSessions().length} exam session(s) need invigilators
              </h4>
              <div className="space-y-1">
                {getUncoveredSessions().map(session => (
                  <div key={session.id} className="text-sm text-amber-800 bg-amber-100 rounded px-2 py-1">
                    <CalendarIcon className="inline-block h-4 w-4 mr-1 align-text-bottom" aria-hidden="true" /> {session.subjectName} - {new Date(session.date).toLocaleDateString()} ({session.startTime}-{session.endTime}) - {session.room || 'No room'}
                  </div>
                ))}
              </div>
              <p className="text-xs text-amber-700 mt-2">
                <LightBulbIcon className="inline-block h-4 w-4 mr-1 align-text-bottom" aria-hidden="true" /> Assign at least one teacher to each session to proceed to marks entry
              </p>
            </div>
          </div>
        </div>
      )}

      {exam.status !== "published" && (
        <div className="bg-purple-50 rounded-lg p-4 border border-purple-100">
          <h4 className="text-sm font-medium text-purple-900 mb-3">Assign Invigilator</h4>
          {assignmentError && <div className="mb-3"><WorkflowNotice message={assignmentError}/></div>}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">
                Exam Session *
                {exam.timetable.length > 0 && (
                  <span className="text-green-600">({exam.timetable.length} sessions available)</span>
                )}
              </label>
              <select
                value={invEntry.timetableEntryId}
                onChange={(e) => handleExamSessionChange(e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                disabled={!examReadiness(exam).timetableComplete}
              >
                <option value="">
                  {exam.timetable.length === 0 ? 'No timetable sessions available' : 'Select Session'}
                </option>
                {exam.timetable.map(entry => (
                  <option key={entry.id} value={entry.id}>
                    {entry.subjectName} - {new Date(entry.date).toLocaleDateString()} ({entry.startTime}-{entry.endTime}) - {entry.room || 'No room'}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">
                Teacher *
                {teachers.length > 0 && (
                  <span className="text-green-600">({teachers.length} teachers available)</span>
                )}
              </label>
              <select
                value={invEntry.teacherId}
                onChange={(e) => setInvEntry({ ...invEntry, teacherId: e.target.value })}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                disabled={teachers.length === 0}
              >
                <option value="">
                  {teachers.length === 0 ? 'No teachers available' : 'Select Teacher'}
                </option>
                {teachers.map(teacher => (
                  <option key={teacher.id} value={teacher.id}>
                    {teacher.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="exam-invigilation-room" className="flex items-center gap-1 text-xs font-medium text-gray-600 mb-1"><MapPinIcon className="h-4 w-4" aria-hidden="true" />Room</label>
              <select
                id="exam-invigilation-room"
                value={invEntry.room}
                onChange={(e) => setInvEntry({ ...invEntry, room: e.target.value })}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              >
                {(() => {
                  const timetableRooms = [...new Set(exam.timetable.map(t => t.room).filter(room => room && room.trim()))];

                  if (timetableRooms.length > 0) {
                    return (
                      <>
                        {timetableRooms.map(roomName => (
                          <option key={roomName} value={roomName}>
                            {roomName}
                          </option>
                        ))}
                      </>
                    );
                  } else {
                    return <option value="">No rooms assigned in timetable yet</option>;
                  }
                })()}
              </select>
            </div>
          </div>
          <button
            onClick={addInvigilation}
            disabled={assigning || !invEntry.timetableEntryId || !invEntry.teacherId || exam.timetable.length === 0 || teachers.length === 0}
            className="mt-3 px-4 py-2 bg-purple-600 text-white rounded-lg hover:bg-purple-700 disabled:bg-gray-300 disabled:cursor-not-allowed text-sm font-medium inline-flex items-center gap-2"
          >
            <PlusCircleIcon className="h-4 w-4" />
            {assigning ? 'Assigning...' : exam.timetable.length === 0 ? 'No Sessions Available' :
             teachers.length === 0 ? 'No Teachers Available' :
             'Add invigilator'}
          </button>
        </div>
      )}

      {exam.status === "published" && (
        <div className="bg-gray-50 rounded-lg p-4 border border-gray-200">
          <div className="flex items-center gap-2 text-gray-600">
            <EyeIcon className="h-5 w-5" />
            <span className="text-sm font-medium">Read-Only Mode - Exam is Published</span>
          </div>
        </div>
      )}

      {draft.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="bg-gray-50">
                <th className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase">Teacher</th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase">Subject</th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase">Date & Time</th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase">Room</th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase">Attendance access</th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200">
              {draft.map(duty => {
                const timetableEntry = exam.timetable.find(t => t.id === duty.timetableEntryId);
                const sessionDuties = draft.filter(item => item.timetableEntryId === duty.timetableEntryId);
                const owner = sessionDuties.find(item => item.isAttendanceOwner) || sessionDuties[0];
                const ownsAttendance = owner?.id === duty.id;
                return (
                  <tr key={duty.id} className="hover:bg-gray-50">
                    <td className="px-4 py-3 text-sm font-medium text-gray-900">
                      {duty.teacherName}
                    </td>
                    <td className="px-4 py-3 text-sm text-gray-600">
                      {timetableEntry?.subjectName || 'Unknown Subject'}
                    </td>
                    <td className="px-4 py-3 text-sm text-gray-600">
                      {new Date(duty.date).toLocaleDateString()}
                      <br />
                      {duty.startTime} - {duty.endTime}
                    </td>
                    <td className="px-4 py-3 text-sm text-gray-600">
                      {duty.room || timetableEntry?.room || 'No room assigned'}
                    </td>
                    <td className="px-4 py-3 text-sm">
                      {exam.status === 'published' ? (ownsAttendance ? 'Records attendance' : 'View only') : (
                        <select aria-label={`${duty.teacherName}: attendance access`} value={ownsAttendance ? 'owner' : 'view'} disabled={assigning || ownsAttendance}
                          onChange={event => {if (event.target.value === 'assign') setPendingOwner(duty);}}
                          className="min-h-11 w-full min-w-48 rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-700 disabled:bg-gray-50 disabled:text-gray-600">
                          {ownsAttendance ? <option value="owner">Records attendance</option> : <>
                            <option value="view">View only</option>
                            <option value="assign">Assign to record attendance</option>
                          </>}
                        </select>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {exam.status !== "published" ? (
                        <button
                          aria-label={`Remove ${duty.teacherName}`} disabled={assigning}
                          onClick={() => setDraft(current => {
                            const remaining = current.filter(item => item.id !== duty.id);
                            const next = remaining.find(item => item.timetableEntryId === duty.timetableEntryId);
                            return ownsAttendance ? remaining.map(item => item.id === next?.id ? {...item, isAttendanceOwner: true} : item) : remaining;
                          })}
                          className="p-1.5 text-red-600 hover:bg-red-50 rounded-lg"
                        >
                          <TrashIcon className="h-4 w-4" />
                        </button>
                      ) : (
                        <span className="text-xs text-gray-400">Read-only</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="text-center py-12 bg-gray-50 rounded-lg border-2 border-dashed border-gray-300">
          <UserGroupIcon className="h-12 w-12 mx-auto mb-3 text-gray-300" />
          <p className="text-sm font-medium text-gray-700 mb-2">No invigilation duties assigned yet</p>
          <p className="text-xs text-gray-500 mb-4">
            {exam.timetable.length === 0
              ? 'Create timetable entries first, then assign teachers to supervise exam sessions'
              : `${exam.timetable.length} exam sessions are waiting for invigilator assignment`
            }
          </p>
        </div>
      )}

      {exam.status !== 'published' && (
        <div className="flex flex-col gap-3 border-t border-gray-200 pt-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-gray-600" role="status">{dirty ? 'Unsaved changes. Teachers will see these assignments only after you save.' : 'Add invigilators and select an attendance owner, then save your changes.'}</p>
          <div className="flex shrink-0 gap-3">
            {dirty && <button type="button" disabled={assigning} onClick={() => {setDraft(saved); setAssignmentError('');}} className="min-h-11 rounded-lg border border-gray-300 px-4 text-sm font-medium text-gray-700">Discard changes</button>}
            <button type="button" onClick={saveChanges} disabled={!dirty || assigning || !saveInvigilation} className="min-h-11 rounded-lg bg-indigo-600 px-5 text-sm font-medium text-white disabled:cursor-not-allowed disabled:bg-gray-300">{assigning ? 'Saving...' : 'Save changes'}</button>
          </div>
        </div>
      )}
      <ModalWrapper title="Assign attendance responsibility?" isOpen={!!pendingOwner} onClose={() => setPendingOwner(null)} size="lg"
        footer={<div className="flex justify-end gap-3">
          <button type="button" onClick={() => setPendingOwner(null)} className="min-h-11 rounded-lg border border-gray-300 px-4 text-sm font-medium text-gray-700">Cancel</button>
          <button type="button" onClick={() => {
            if (!pendingOwner) return;
            setDraft(current => current.map(item => item.timetableEntryId === pendingOwner.timetableEntryId ? {...item, isAttendanceOwner: item.id === pendingOwner.id} : item));
            setPendingOwner(null);
          }} className="min-h-11 rounded-lg bg-indigo-600 px-4 text-sm font-medium text-white hover:bg-indigo-700">Confirm assignment</button>
        </div>}>
        <div className="space-y-3">
          <p className="text-sm leading-6 text-gray-700"><strong>{pendingOwner?.teacherName}</strong> will record attendance for <strong>{exam.timetable.find(session => session.id === pendingOwner?.timetableEntryId)?.subjectName}</strong>.</p>
          <p className="text-sm leading-6 text-gray-600">Only this teacher can mark or upload attendance. Other invigilators will have view-only access.</p>
          <p className="text-sm leading-6 text-gray-600">Click Save changes after confirming to apply this assignment.</p>
        </div>
      </ModalWrapper>

      <div className="flex justify-between gap-3 pt-4 border-t border-gray-200">
        <button onClick={() => setActiveStep("timetable")} className="px-5 py-2.5 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 inline-flex items-center gap-2">
          <ArrowLeftIcon className="h-4 w-4" />
          Back
        </button>
        <button
          onClick={async () => {
            if (examReadiness(exam).assignmentsComplete) {
              try {
                if (exam.status !== 'published' && examReadiness(exam).marksEntryOpen) await updateExam({ status: 'marks_pending' });
                setActiveStep('marks');
              } catch (error) { toast.error(error instanceof Error && error.message.trim() ? error.message : 'Could not save the exam status.'); }
            } else {
              const uncoveredSessions = getUncoveredSessions();
              const sessionsList = uncoveredSessions.map(session =>
                `• ${session.subjectName} - ${new Date(session.date).toLocaleDateString()} (${session.startTime}-${session.endTime})`
              ).join('\n');

              toast.error(`Cannot proceed to marks entry!\n\nThe following exam sessions need at least one invigilator:\n\n${sessionsList}\n\nPlease assign invigilators to all sessions before proceeding.`);
            }
          }}
          disabled={dirty || assigning || !examReadiness(exam).assignmentsComplete}
          className={`px-5 py-2.5 rounded-lg inline-flex items-center gap-2 ${
            examReadiness(exam).assignmentsComplete
              ? 'bg-indigo-600 text-white hover:bg-indigo-700'
              : 'bg-gray-300 text-gray-500 cursor-not-allowed'
          }`}
        >
          Next: Enter Marks
          <ChevronRightIcon className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
};

export default InvigilationStep;
