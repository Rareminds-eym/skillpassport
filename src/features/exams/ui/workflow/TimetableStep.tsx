/* eslint-disable @typescript-eslint/no-explicit-any */
import React, { useState, useEffect } from 'react';
import toast from 'react-hot-toast';
import WorkflowNotice from '../WorkflowNotice';
import { apiPost } from '@/shared/api/apiClient';
import { getLogger } from '@/shared/config/logging';
import {
  PlusCircleIcon,
  TrashIcon,
  CalendarIcon,
  ChevronRightIcon,
  ExclamationTriangleIcon,
  EyeIcon,
  MapPinIcon,
  CheckCircleIcon,
  ClockIcon,
} from '@heroicons/react/24/outline';
import ModalWrapper from '../ModalWrapper';
import { examsService } from '@/features/assessment/api/examsService';
import { UIExam } from '@/features/exams';
import { WorkflowStage } from '../types';
import { examReadiness, timetableHasUnpublishedChanges } from '../../model/workflow';

const logger = getLogger('TimetableStep');

const formatAmPm = (time: string) => {
  const [hour, minute] = time.split(':');
  const hours = Number(hour);
  return `${hours % 12 || 12}:${minute} ${hours >= 12 ? 'PM' : 'AM'}`;
};

interface TimetableStepProps {
  exam: UIExam;
  loadData: () => Promise<void>;
  updateExam: (updates: Partial<UIExam>) => Promise<void>;
  setActiveStep: (step: WorkflowStage) => void;
  createTimetableEntry: (examId: string, entry: any) => Promise<any>;
  deleteTimetableEntry: (examId: string, entryId: string) => Promise<void>;
  allSchoolRooms: any[];
  rooms: any[];
  getClassRoom: (grade: string, section?: string) => Promise<string | null>;
}

const TimetableStep: React.FC<TimetableStepProps> = ({
  exam,
  loadData,
  setActiveStep,
  createTimetableEntry,
  deleteTimetableEntry,
  allSchoolRooms,
  getClassRoom,
}) => {
  const [entryError, setEntryError] = useState('');
  const [addingEntry, setAddingEntry] = useState(false);
  const [ttEntry, setTtEntry] = useState({ subjectId: "", date: "", startTime: "", endTime: "", room: "" });
  const [publishPreview, setPublishPreview] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState('');
  const [notificationStatus, setNotificationStatus] = useState<'loading' | 'enabled' | 'disabled' | 'error'>('loading');
  const [notificationRetry, setNotificationRetry] = useState(0);
  useEffect(() => {
    if (!publishPreview) return;
    let cancelled = false;
    setNotificationStatus('loading');
    apiPost<{ data: { id: string; enabled: boolean }[] | null }>('/school-admin/settings', { action: 'fetchNotificationSettings' })
      .then(response => {
        if (!cancelled) setNotificationStatus(response.data?.some(setting => setting.id === '3' && setting.enabled === false) ? 'disabled' : 'enabled');
      })
      .catch(() => { if (!cancelled) setNotificationStatus('error'); });
    return () => { cancelled = true; };
  }, [publishPreview, notificationRetry]);
  const published = !!exam.timetablePublishedAt;
  const hasChanges = timetableHasUnpublishedChanges(exam);
  const publish = async () => {
    if(publishing || notificationStatus === 'loading' || notificationStatus === 'error')return;setPublishing(true);setPublishError('');
    try {await examsService.publishTimetable(exam.id);await loadData();setPublishPreview(false);}
    catch(error){setPublishError(error instanceof Error?error.message:'Could not publish timetable. Please retry.');}
    finally{setPublishing(false);}
  };
  const [manualRoom, setManualRoom] = useState("");
  const [classRoom, setClassRoom] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<string[]>([]);

  // Load class room when component loads
  useEffect(() => {
    const loadClassRoom = async () => {
      if (exam.grade) {
        try {
          const room = await getClassRoom(exam.grade, exam.section);
          setClassRoom(room);
        } catch (error) {
          logger.error('Failed to load class room', error as Error);
        }
      }
    };

    loadClassRoom();
  }, [exam.grade, exam.section, getClassRoom]);

  // Helper function to get available subjects (not yet scheduled)
  const getAvailableSubjects = () => {
    return exam.subjects.filter(subject => 
      !exam.timetable.some(tt => tt.subjectName === subject.name)
    );
  };

  // Check for conflicts
  const checkConflicts = (entry: typeof ttEntry) => {
    const conflictList: string[] = [];
    
    exam.timetable.forEach(existing => {
      // Check if same date and overlapping time
      if (existing.date === entry.date) {
        const existingStart = existing.startTime;
        const existingEnd = existing.endTime;
        const newStart = entry.startTime;
        const newEnd = entry.endTime;
        
        // Check time overlap
        if ((newStart >= existingStart && newStart < existingEnd) ||
            (newEnd > existingStart && newEnd <= existingEnd) ||
            (newStart <= existingStart && newEnd >= existingEnd)) {
          
          // Room conflict
          if (entry.room && existing.room === entry.room) {
            conflictList.push(`Room conflict: ${entry.room} is already booked for ${existing.subjectName} at ${existingStart}-${existingEnd}`);
          }
          
          // Class conflict (same exam, same time)
          conflictList.push(`Class conflict: Learners already have ${existing.subjectName} exam at ${existingStart}-${existingEnd}`);
        }
      }
    });

    return conflictList;
  };

  const addTimetable = async () => {
    if (addingEntry) return;
    setEntryError('');
    const missingFields = [
      !ttEntry.subjectId && 'Subject',
      !ttEntry.date && 'Date',
      !ttEntry.startTime && 'Start time',
      !ttEntry.endTime && 'End time',
      (!ttEntry.room || (ttEntry.room === '__MANUAL__' && !manualRoom.trim())) && 'Room',
    ].filter(Boolean);
    if (missingFields.length) {
      setEntryError(`Please complete: ${missingFields.join(', ')}.`);
      return;
    }

    // Validate date range - ensure exam date is within the assessment period
    if (ttEntry.date < exam.startDate || ttEntry.date > exam.endDate) {
      setEntryError(`Exam date must be between ${new Date(exam.startDate).toLocaleDateString()} and ${new Date(exam.endDate).toLocaleDateString()}.`);
      return;
    }

    // Validate time range
    const startTime = ttEntry.startTime;
    const endTime = ttEntry.endTime;
    
    if (startTime >= endTime) {
      setEntryError('End time must be after start time. Please check your time entries.');
      return;
    }

    // Handle manual room entry
    let finalRoom = ttEntry.room;
    if (ttEntry.room === "__MANUAL__") {
      if (!manualRoom.trim()) {
        setEntryError('Please enter a room name or select a room from the dropdown.');
        return;
      }
      finalRoom = manualRoom.trim();
    }

    if (!finalRoom.trim()) {setEntryError('Choose a room or enter a room name manually.'); return;}

    // Create entry with final room value for conflict checking
    const entryForConflictCheck = { ...ttEntry, room: finalRoom };
    
    // Check for conflicts
    const detectedConflicts = checkConflicts(entryForConflictCheck);
    if (detectedConflicts.length > 0) {
      setConflicts(detectedConflicts);
      // Still allow adding but show warning
    } else {
      setConflicts([]);
    }

    try {
      setAddingEntry(true);
      const subject = exam.subjects.find(s => s.id === ttEntry.subjectId);
      const newEntry = {
        subjectId: ttEntry.subjectId,
        subjectName: subject?.name || "",
        date: ttEntry.date,
        startTime: startTime,
        endTime: endTime,
        room: finalRoom,
      };
      
      await createTimetableEntry(exam.id, newEntry);
      
      // Reset form
      setTtEntry({ subjectId: "", date: "", startTime: "", endTime: "", room: "" });
      setManualRoom("");
    } catch (error: any) {
      logger.error('Failed to add timetable entry', error as Error);
      setEntryError(`Failed to add timetable entry: ${error?.message || 'Unknown error'}. Please try again.`);
    } finally {
      setAddingEntry(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-semibold text-gray-900">Create Exam Timetable</h3>
          <p className="text-sm text-gray-500 mt-1">Schedule exam sessions for each subject</p>
        </div>
        <span className="text-sm font-medium text-gray-600">{exam.timetable.length} / {exam.subjects.length} scheduled</span>
      </div>

      <div className={`flex flex-wrap items-start justify-between gap-4 rounded-lg border p-4 sm:items-center ${hasChanges ? 'border-amber-200 bg-amber-50' : 'border-green-200 bg-green-50'}`}>
        <div role="status" className="flex min-w-0 flex-1 items-start gap-3">
          {hasChanges
            ? <ExclamationTriangleIcon aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
            : <CheckCircleIcon aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-green-700" />}
          <div>
            <p className={`text-sm font-semibold ${hasChanges ? 'text-amber-900' : 'text-green-900'}`}>{hasChanges ? published ? 'Action required: publish timetable changes' : 'Action required: publish timetable' : 'Timetable published'}</p>
            <p className={`mt-1 text-sm ${hasChanges ? 'text-amber-800' : 'text-green-800'}`}>{published ? hasChanges ? 'Learners still see the last published schedule. Publish changes to update it.' : 'Learners can view this schedule in My Class > Exams.' : 'Publish this timetable so learners can see the schedule and educators can record exam attendance.'}</p>
            {hasChanges && !examReadiness(exam).timetableComplete && <p className="mt-1 text-sm font-medium text-amber-900">Schedule every subject to enable publishing.</p>}
            <p className={`mt-1 text-xs ${hasChanges ? 'text-amber-800' : 'text-green-800'}`}>Marks entry opens after the last published session ends (IST).</p>
          </div>
        </div>
        {exam.status !== 'published' && hasChanges && <button type="button" disabled={!examReadiness(exam).timetableComplete || publishing} onClick={()=>{setPublishError('');setNotificationStatus('loading');setPublishPreview(true);}} className="min-h-11 w-full shrink-0 rounded-lg bg-indigo-600 px-4 text-sm font-medium text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2 disabled:bg-gray-300 sm:w-auto">{published?'Publish Changes':'Publish Timetable'}</button>}
      </div>
      <ModalWrapper title={published?'Publish timetable changes':'Publish exam timetable'} subtitle="Review the dates, times and rooms before publishing." isOpen={publishPreview} onClose={()=>{if(!publishing)setPublishPreview(false);}} size="4xl">
        <div className="flex flex-wrap items-start justify-between gap-2 border-b border-gray-200 pb-4">
          <div className="min-w-0"><p className="break-words text-sm font-semibold text-gray-900">{exam.name}</p><p className="mt-1 text-sm text-gray-500">Class {exam.grade}{exam.section ? ` ${exam.section}` : ''}</p></div>
          <span className="shrink-0 text-xs text-gray-500">{exam.timetable.length} {exam.timetable.length === 1 ? 'session' : 'sessions'}</span>
        </div>
        <p className="mt-4 text-xs text-gray-500 sm:hidden">Scroll across to view the full timetable.</p>
        <div role="region" aria-label="Exam timetable preview" tabIndex={0} className="my-4 max-h-[45vh] overflow-auto overscroll-contain rounded-lg border border-gray-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
          <table className="w-full min-w-[720px] table-fixed text-left text-sm">
            <caption className="sr-only">{exam.name}, Class {exam.grade}. All times are in IST.</caption>
            <thead className="sticky top-0 z-10 bg-gray-50 text-xs font-semibold text-gray-600">
              <tr>
                <th scope="col" className="w-[26%] border-b border-gray-200 px-4 py-3">Subject</th>
                <th scope="col" className="w-[22%] border-b border-gray-200 px-4 py-3"><span className="inline-flex items-center gap-1.5"><CalendarIcon className="h-4 w-4" aria-hidden="true" />Date</span></th>
                <th scope="col" className="w-[30%] border-b border-gray-200 px-4 py-3"><span className="inline-flex items-center gap-1.5"><ClockIcon className="h-4 w-4" aria-hidden="true" />Time (IST)</span></th>
                <th scope="col" className="w-[22%] border-b border-gray-200 px-4 py-3"><span className="inline-flex items-center gap-1.5"><MapPinIcon className="h-4 w-4" aria-hidden="true" />Room</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200">{[...exam.timetable].sort((left,right)=>`${left.date}T${left.startTime}`.localeCompare(`${right.date}T${right.startTime}`)).map(entry=>{
              const date=new Date(`${entry.date}T00:00:00+05:30`);
              return <tr key={entry.id} className="even:bg-gray-50/50">
                <th scope="row" className="break-words px-4 py-4 align-top font-medium text-gray-900">{entry.subjectName}</th>
                <td className="px-4 py-4 align-top text-gray-700"><span className="block whitespace-nowrap text-sm font-medium leading-5 tabular-nums">{date.toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric',timeZone:'Asia/Kolkata'})}</span><span className="mt-0.5 block text-xs leading-4 text-gray-500">{date.toLocaleDateString('en-IN',{weekday:'short',timeZone:'Asia/Kolkata'})}</span></td>
                <td className="whitespace-nowrap px-4 py-4 align-top tabular-nums text-gray-700"><span className="block text-sm font-medium leading-5">{formatAmPm(entry.startTime)} &ndash; {formatAmPm(entry.endTime)}</span><span className="mt-0.5 block text-xs leading-4 text-gray-500">{entry.startTime.slice(0,5)} &ndash; {entry.endTime.slice(0,5)} (24h)</span></td>
                <td className="break-words px-4 py-4 align-top text-gray-700">{entry.room || 'Not assigned'}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>
        <div role="status" className={`mt-3 rounded-lg border px-3 py-3 text-sm leading-5 ${notificationStatus === 'disabled' || notificationStatus === 'error' ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-gray-200 bg-gray-50 text-gray-700'}`}>
          {notificationStatus === 'loading' && 'Checking notification settings...'}
          {notificationStatus === 'enabled' && 'Exam Notifications is enabled. Learners in the selected classes will receive a notification when you publish.'}
          {notificationStatus === 'disabled' && 'Exam Notifications is turned off. The timetable will be visible to learners, but no notifications will be sent. To send notifications, enable and save Exam Notifications in Settings > System Config before publishing.'}
          {notificationStatus === 'error' && <>Could not check notification settings. <button type="button" className="underline underline-offset-2" onClick={() => setNotificationRetry(value => value + 1)}>Try again</button></>}
        </div>
        {publishError&&<p role="alert" className="mt-3 text-sm text-red-700">{publishError}</p>}
        <div className="border-t border-gray-200 pt-4">
          <p className="text-xs leading-5 text-gray-500">{published?'This replaces the schedule currently visible to learners.':'Learners will see this schedule in My Class > Exams.'}</p>
          <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end sm:gap-3"><button type="button" disabled={publishing} onClick={()=>setPublishPreview(false)} className="min-h-11 rounded-lg border border-gray-300 px-4 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">Cancel</button><button type="button" disabled={publishing || notificationStatus === 'loading' || notificationStatus === 'error'} onClick={()=>void publish()} className="min-h-11 rounded-lg bg-indigo-600 px-4 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">{publishing?'Publishing...':'Confirm Publish'}</button></div>
        </div>
      </ModalWrapper>
      {/* Conflict Warnings */}
      {conflicts.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-4">
          <div className="flex items-start gap-3">
            <ExclamationTriangleIcon className="h-5 w-5 text-amber-600 flex-shrink-0 mt-0.5" />
            <div className="flex-1">
              <h4 className="text-sm font-medium text-amber-900 mb-2">Scheduling Conflicts Detected</h4>
              <ul className="space-y-1">
                {conflicts.map((conflict, idx) => (
                  <li key={idx} className="text-sm text-amber-800">{conflict}</li>
                ))}
              </ul>
              <p className="text-xs text-amber-700 mt-2">Entry was added but please review and resolve conflicts.</p>
            </div>
          </div>
        </div>
      )}

      {exam.status !== "published" && (
        <div className="bg-blue-50 rounded-lg p-4 border border-blue-100">
          <h4 className="text-sm font-medium text-blue-900 mb-3">Add Timetable Entry</h4>
          {entryError && <div className="mb-3"><WorkflowNotice id="timetable-entry-error" message={entryError}/></div>}
          <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
            <div>
              <label htmlFor="timetable-subject" className="block text-xs font-medium text-gray-600 mb-1">Subject *</label>
              <select id="timetable-subject" aria-invalid={!!entryError && !ttEntry.subjectId} aria-describedby={entryError ? "timetable-entry-error" : undefined} value={ttEntry.subjectId} onChange={(e) => setTtEntry({ ...ttEntry, subjectId: e.target.value })} className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm">
                <option value="">Select Subject</option>
                {getAvailableSubjects().map(s => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
              {getAvailableSubjects().length === 0 && (
                <p className="flex items-start gap-1 text-xs text-green-700 mt-1">
                  <CheckCircleIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  All subjects have been scheduled
                </p>
              )}
            </div>
            <div>
              <label htmlFor="timetable-date" className="block text-xs font-medium text-gray-600 mb-1">Date *</label>
              <input 
                type="date" id="timetable-date" aria-invalid={!!entryError && (!ttEntry.date || ttEntry.date < exam.startDate || ttEntry.date > exam.endDate)} aria-describedby={entryError ? "timetable-entry-error" : undefined}
                value={ttEntry.date} 
                onChange={(e) => setTtEntry({ ...ttEntry, date: e.target.value })} 
                min={exam.startDate}
                max={exam.endDate}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="timetable-start-time" className="block text-xs font-medium text-gray-600 mb-1">Start Time *</label>
              <input 
                type="time" id="timetable-start-time" aria-invalid={!!entryError && !ttEntry.startTime} aria-describedby={entryError ? "timetable-entry-error" : undefined}
                value={ttEntry.startTime} 
                onChange={(e) => setTtEntry({ ...ttEntry, startTime: e.target.value })} 
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                step="300"
              />
            </div>
            <div>
              <label htmlFor="timetable-end-time" className="block text-xs font-medium text-gray-600 mb-1">End Time *</label>
              <input 
                type="time" id="timetable-end-time" aria-invalid={!!entryError && (!ttEntry.endTime || ttEntry.startTime >= ttEntry.endTime)} aria-describedby={entryError ? "timetable-entry-error" : undefined}
                value={ttEntry.endTime} 
                onChange={(e) => setTtEntry({ ...ttEntry, endTime: e.target.value })} 
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                step="300"
              />
            </div>
            <div>
              <label htmlFor="exam-timetable-room" className="flex items-center gap-1 text-xs font-medium text-gray-600 mb-1">
                <MapPinIcon className="h-4 w-4" aria-hidden="true" />
                Room *
              </label>
              <select 
                id="exam-timetable-room" aria-describedby={entryError ? "timetable-entry-error" : undefined} aria-invalid={!!entryError && (!ttEntry.room || (ttEntry.room === "__MANUAL__" && !manualRoom.trim()))}
                value={ttEntry.room === "__MANUAL__" ? "__MANUAL__" : ttEntry.room} 
                onChange={(e) => {
                  if (e.target.value === "__MANUAL__") {
                    setTtEntry({ ...ttEntry, room: "__MANUAL__" });
                    setManualRoom("");
                  } else {
                    setTtEntry({ ...ttEntry, room: e.target.value });
                    setManualRoom("");
                  }
                }} 
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              >
                <option value="">Select Room</option>
                
                {/* Class default room option */}
                {classRoom && (
                  <option value={classRoom}>
                    {classRoom} (Class Default)
                  </option>
                )}
                
                {/* All school rooms */}
                {allSchoolRooms && allSchoolRooms.length > 0 && (
                  <>
                    {allSchoolRooms.filter(room => room.type === 'class_room').map(room => (
                      <option key={room.id} value={room.name}>
                        {room.name}
                      </option>
                    ))}
                    {allSchoolRooms.filter(room => room.type === 'exam_room').map(room => (
                      <option key={room.id} value={room.name}>
                        {room.name}
                      </option>
                    ))}
                  </>
                )}
                
                <option value="__MANUAL__">Enter Room Manually</option>
              </select>
              
              {ttEntry.room === "__MANUAL__" && (
                <input
                  type="text"
                  value={manualRoom}
                  placeholder="Enter room name..."
                  className="w-full mt-2 rounded-lg border border-gray-300 px-3 py-2 text-sm"
                  onChange={(e) => setManualRoom(e.target.value)}
                />
              )}
            </div>
          </div>
          <button 
            onClick={addTimetable} 
            disabled={addingEntry || getAvailableSubjects().length === 0}
            className="mt-3 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-300 disabled:cursor-not-allowed text-sm font-medium inline-flex items-center gap-2"
          >
            {getAvailableSubjects().length === 0 ? (
              <CheckCircleIcon className="h-4 w-4" aria-hidden="true" />
            ) : (
              <PlusCircleIcon className="h-4 w-4" aria-hidden="true" />
            )}
            {addingEntry ? 'Adding...' : getAvailableSubjects().length === 0 ? 'All Subjects Scheduled' : 'Add Entry'}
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

      {exam.timetable.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="bg-gray-50">
                <th className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase">Subject</th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase">Date</th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase">Time</th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase">Room</th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200">
              {exam.timetable.map(entry => (
                <tr key={entry.id} className="hover:bg-gray-50">
                  <td className="px-4 py-3 text-sm font-medium text-gray-900">{entry.subjectName}</td>
                  <td className="px-4 py-3 text-sm text-gray-600">{new Date(entry.date).toLocaleDateString()}</td>
                  <td className="px-4 py-3 text-sm text-gray-600">{entry.startTime} - {entry.endTime}</td>
                  <td className="px-4 py-3 text-sm text-gray-600">{entry.room || "-"}</td>
                  <td className="px-4 py-3">
                    {exam.status !== "published" ? (
                      <button 
                        onClick={async () => {
                          try {
                            await deleteTimetableEntry(exam.id, entry.id);


                          } catch (error: any) {
                            logger.error('Failed to delete timetable entry', error as Error);
                            toast.error(`Failed to delete timetable entry: ${error?.message || 'Unknown error'}`);
                          }
                        }} 
                        className="p-1.5 text-red-600 hover:bg-red-50 rounded-lg"
                      >
                        <TrashIcon className="h-4 w-4" />
                      </button>
                    ) : (
                      <span className="text-xs text-gray-400">Read-only</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="text-center py-12 bg-gray-50 rounded-lg border-2 border-dashed border-gray-300">
          <CalendarIcon className="h-12 w-12 mx-auto mb-3 text-gray-300" />
          <p className="text-sm text-gray-500">No timetable entries yet. Add entries above.</p>
        </div>
      )}

      <div className="flex justify-end gap-3 pt-4 border-t border-gray-200">
        <button onClick={async () => {
          try {

            setActiveStep('invigilation');
          } catch (error) { toast.error(error instanceof Error && error.message.trim() ? error.message : 'Could not save the timetable.'); }
        }} disabled={!examReadiness(exam).timetableComplete} className="px-5 py-2.5 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 disabled:bg-gray-300 disabled:cursor-not-allowed inline-flex items-center gap-2">
          Next: Assign Invigilation
          <ChevronRightIcon className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
};

export default TimetableStep;
