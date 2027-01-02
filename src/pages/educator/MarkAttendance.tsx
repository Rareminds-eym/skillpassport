import {useSearchParams} from 'react-router-dom';
import ExamInvigilationAttendance from '@/features/exams/ui/ExamInvigilationAttendance';
import {useAssignedTeaching} from '@/features/external-teaching/model/teachingContext';
import { markCombinedLearners, teaching } from '@/features/external-teaching/api/teachingApi';
import { combinedMarkPayload, groupSessionEvents, type GroupClassRoster } from '@/features/external-teaching/model/combinedClass';
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useAuthStore } from '@/shared/model/authStore';
import {
    AcademicCapIcon,
    ArrowLeftIcon,
    ArrowPathIcon,
    CalendarIcon,
    CheckCircleIcon,
    CheckIcon,
    ChevronRightIcon,
    ClockIcon,
    MagnifyingGlassIcon,
    MapPinIcon,
    PencilSquareIcon,
    UsersIcon,
    XCircleIcon,
    XMarkIcon,
} from "@heroicons/react/24/outline";
import React, { useEffect, useMemo, useState } from "react";
import { getLogger } from '@/shared/config/logging';
import { ApiError, apiPost } from '@/shared/api/apiClient';
import toast from 'react-hot-toast';

const logger = getLogger('MarkAttendance');

// ==================== TYPES ====================
interface TimetableSlot {
  id: string;
  day_of_week: number;
  period_number: number;
  start_time: string;
  end_time: string;
  subject_name: string;
  room_number: string;
  class_id: string;
  class_name: string;
  class_grade: string;
  class_section: string;
  total_learners: number;
  attendance_marked?: boolean;
  is_locked?: boolean;
  // Assigned-training (platform) sessions carry revisions for mark_learners.
  version?: number;
  attendanceRevision?: number;
  // Combined class session: the sibling rows (one per class) are shown as one event.
  combined_group_id?: string;
  group_session_ids?: string[];
  group_classes?: GroupClassRoster[];
}

interface Learner {
  id: string;
  name: string;
  roll_number: string;
  grade: string;
  section: string;
  profile_picture?: string;
}

interface AttendanceRecord {
  learner_id: string;
  status: "present" | "absent" | "late";
  time_in?: string;
  remarks?: string;
  // The saved record this mark came from (for a correction request) and, for a trainer, the session it belongs to.
  record_id?: string;
  session_id?: string;
}

interface AttendanceSession {
  slot: TimetableSlot;
  learners: Learner[];
  records: Map<string, AttendanceRecord>;
  isSubmitted: boolean;
  isLocked?: boolean;
  submittedAt?: string;
  // true while a saved draft exists on the server, so "Discard draft" is offered
  hasDraft?: boolean;
  // records of this submitted register that already have a correction request waiting for an admin
  pendingCorrectionIds?: string[];
  // what happened to the latest decided correction request of each record (approved or rejected), by record id
  correctionOutcomes?: Record<string, CorrectionOutcome>;
  // learners with approved leave on this date (shown only, never marks anyone); null when the check failed
  onLeaveLearnerIds?: string[] | null;
}

interface CorrectionOutcome {
  status: 'approved' | 'applied' | 'rejected';
  oldStatus: string | null;
  newStatus: string | null;
  decidedAt: string | null;
  decidedBy: string | null;
}

// ==================== UTILITIES ====================
const getDayName = (dayNumber: number): string => {
  const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  return days[dayNumber];
};

const formatTime = (time: string): string => {
  return time.slice(0, 5); // HH:MM
};

// Today's date (YYYY-MM-DD) on the user's own clock. toISOString() gives the UTC day, which is still "yesterday"
// before about 05:30 in India.
const todayLocal = (): string => {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

// Stopgap until Product decides the lock rules (decision D-05): a school or college period from an earlier day
// that was never submitted cannot be opened for marking. Submitted ones stay open for viewing.
const isPastUnmarked = (slotDate: string, marked: boolean): boolean =>
  !marked && slotDate < todayLocal();

// The server refuses a marking request with a code. Show the reason in plain English, not a generic failure.
const ATTENDANCE_MESSAGES: Record<string, string> = {
  ALREADY_SUBMITTED: "This attendance is already submitted. Ask an admin to make a correction.",
  REGISTER_LOCKED: "This register is locked. Ask an admin to make a correction.",
  INCOMPLETE_ROSTER: "The class list has changed or a learner is unmarked. Go back, open the register again and check every learner.",
  FUTURE_DATE: "This date is in the future. Attendance can only be marked on or after the day.",
  FORBIDDEN: "You are not assigned to this register.",
  INVALID_STATE: "This register cannot be marked in its current state.",
};
const attendanceErrorCode = (error: unknown): string | undefined => (error instanceof ApiError ? error.code : undefined);
const attendanceErrorMessage = (error: unknown, fallback: string): string => {
  const code = attendanceErrorCode(error);
  if (code && ATTENDANCE_MESSAGES[code]) return ATTENDANCE_MESSAGES[code];
  return error instanceof ApiError && error.message ? error.message : fallback;
};

// Only the learner, status, time and remark are sent. Who is marking, the school and the learner names come from the server.
const toMarkPayload = (records: Map<string, AttendanceRecord>) =>
  Array.from(records.values()).map((record) => ({
    learnerId: record.learner_id,
    status: record.status,
    timeIn: record.time_in || null,
    remarks: record.remarks || null,
  }));

// ==================== MAIN COMPONENT ====================
const MarkAttendance: React.FC = () => {
  const assignedTeaching=useAssignedTeaching();
  const [attendanceParams,setAttendanceParams]=useSearchParams();
  const examTab=attendanceParams.get('tab')==='exams';
  const [selectedDate, setSelectedDate] = useState<string>(todayLocal());
  const [todaySlots, setTodaySlots] = useState<TimetableSlot[]>([]);
  const [activeSession, setActiveSession] = useState<AttendanceSession | null>(null);
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [educatorId, setEducatorId] = useState<string | null>(null);
  const [educatorUserId, setEducatorUserId] = useState<string | null>(null);
  const [schoolId, setSchoolId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"schedule" | "marking">("schedule");
  const [submitting, setSubmitting] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  // The learner whose submitted mark the educator is asking to correct.
  const [correctionFor, setCorrectionFor] = useState<{ learner: Learner; record: AttendanceRecord } | null>(null);
  // In-page yes/no question (replaces the browser's confirm box). Resolves true on the confirm button, false otherwise.
  const [question, setQuestion] = useState<(ConfirmOptions & { resolve: (answer: boolean) => void }) | null>(null);
  const askConfirm = (options: ConfirmOptions) => new Promise<boolean>((resolve) => setQuestion({ ...options, resolve }));
  const answerQuestion = (answer: boolean) => {
    question?.resolve(answer);
    setQuestion(null);
  };
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage] = useState(6);
  const [selectedClass, setSelectedClass] = useState<string>("all");
  const [selectedSubject, setSelectedSubject] = useState<string>("all");
  const [educatorType, setEducatorType] = useState<'school' | 'college' | null>(null);
  const [collegeId, setCollegeId] = useState<string | null>(null);
  const [, setFacultyName] = useState<string>('');

  // Get current educator info (school or college)
  useEffect(() => {
    const fetchEducatorInfo = async () => {
      if(assignedTeaching){setLoading(false);return;}
      try {
        const { data: { user } } = { data: { user: useAuthStore.getState().user } };
        if (!user) {
          logger.info('No user found');
          return;
        }

        logger.info('Fetching educator info', { userId: user.id });

        try {
          const response = await apiPost<{
            type: 'school' | 'college' | null;
            schoolEducator?: { id: string; school_id: string; user_id: string };
            collegeLecturer?: { id: string; collegeId: string; user_id: string; metadata?: any };
          }>('/educator/actions', {
            action: 'get-educator-type-by-user-id'
          });

          // The apiPost wraps the response in { success, data, error }
          const educatorData = response?.data || response;

          if (educatorData?.type === 'school' && educatorData.schoolEducator) {
            logger.info('Found school educator', { schoolEducator: educatorData.schoolEducator });
            setEducatorId(educatorData.schoolEducator.id);
            setEducatorUserId(educatorData.schoolEducator.user_id);
            setSchoolId(educatorData.schoolEducator.school_id);
            setEducatorType('school');
            return;
          }

          if (educatorData?.type === 'college' && educatorData.collegeLecturer) {
            logger.info('Found college lecturer', { collegeLecturer: educatorData.collegeLecturer });
            logger.info('Setting state', {
              educatorId: educatorData.collegeLecturer.id,
              educatorUserId: educatorData.collegeLecturer.user_id,
              collegeId: educatorData.collegeLecturer.collegeId,
              educatorType: 'college'
            });
            setEducatorId(educatorData.collegeLecturer.id);
            setEducatorUserId(educatorData.collegeLecturer.user_id);
            setCollegeId(educatorData.collegeLecturer.collegeId);
            setEducatorType('college');
            
            // Extract faculty name from metadata
            const metadata = educatorData.collegeLecturer.metadata;
            if (metadata && typeof metadata === 'object') {
              const firstName = metadata.first_name || '';
              const lastName = metadata.last_name || '';
              setFacultyName(`${firstName} ${lastName}`.trim() || 'Faculty');
            } else {
              setFacultyName('Faculty');
            }
            return;
          }

          logger.info('No educator record found', { userId: user.id });
        } catch (error) {
          logger.error('Error fetching educator info', error);
        }
      } catch (error) {
        logger.error('Unexpected error fetching educator info', error);
      }
    };

    fetchEducatorInfo();
  }, []);

  // Load today's schedule
  useEffect(() => {
    logger.info('Schedule loading effect triggered', {
      educatorId,
      schoolId,
      collegeId,
      educatorType,
      selectedDate
    });
    
    if (educatorId && (schoolId || collegeId) && educatorType) {
      logger.info('All conditions met, loading schedule');
      loadTodaySchedule();
    } else if (assignedTeaching) {
      logger.info('Assigned teaching educator, loading assigned sessions');
      loadAssignedSchedule();
    } else {
      logger.info('Conditions not met for loading schedule', {
        hasEducatorId: !!educatorId,
        hasSchoolOrCollege: !!(schoolId || collegeId),
        hasEducatorType: !!educatorType
      });
    }
  }, [educatorId, schoolId, collegeId, selectedDate, educatorType, assignedTeaching]);

  // Assigned-training educators have no school/college record — their
  // schedule is their assigned platform sessions for the selected date,
  // rendered in the same ScheduleView as every other educator.
  const loadAssignedSchedule = async () => {
    setLoading(true);
    try {
      const rows: any[] = await teaching('sessions');
      // The sibling rows of a combined class session become one event; single-class sessions are unchanged.
      const events = groupSessionEvents((rows || []).filter((session: any) => session.date === selectedDate && session.status !== 'cancelled'));
      const slots: TimetableSlot[] = events.map((event, index: number) => {
        const session: any = event.representative;
        const grouped = Boolean(event.groupId);
        const allSubmitted = event.sessions.every((s: any) => s.status === 'completed');
        return {
          id: event.key,
          day_of_week: new Date(selectedDate).getDay(),
          period_number: index + 1,
          start_time: session.start_time,
          end_time: session.end_time,
          subject_name: session.subject_name,
          room_number: session.room_number || '',
          class_id: grouped ? `combined-${event.groupId}` : `${session.department_name}-${session.program_name}-${session.semester}-${session.section}`,
          class_name: grouped
            ? `${session.program_name} - Sem ${session.semester} · Combined (${event.sessions.length} classes)`
            : `${session.program_name} - Sem ${session.semester} ${session.section}`,
          class_grade: `Semester ${session.semester}`,
          class_section: grouped ? 'Combined' : session.section,
          total_learners: event.sessions.reduce((sum: number, s: any) => sum + (s.total_learners || 0), 0),
          attendance_marked: allSubmitted,
          // Same rule as school and college: a past day that was never submitted is locked; submitted ones stay viewable.
          // Trainers who are allowed to keep expired assignments are not locked out of past days.
          is_locked: isPastUnmarked(selectedDate, allSubmitted) && !assignedTeaching?.retainExpiredAssignments,
          version: grouped ? undefined : session.version,
          attendanceRevision: grouped ? undefined : session.attendance_revision,
          ...(grouped ? { combined_group_id: event.groupId as string, group_session_ids: event.sessions.map((s: any) => s.id) } : {}),
        };
      });
      setTodaySlots(slots);
    } catch (error) {
      logger.error('Error loading assigned schedule', error);
      setTodaySlots([]);
    } finally {
      setLoading(false);
    }
  };

  const loadTodaySchedule = async () => {
    if (!educatorId || (!schoolId && !collegeId) || !educatorType) return;

    setLoading(true);
    try {
      if (educatorType === 'school') {
        await loadSchoolSchedule();
      } else if (educatorType === 'college') {
        await loadCollegeSchedule();
      }
    } catch (error) {
      logger.error('Error loading schedule', error);
      setTodaySlots([]);
    } finally {
      setLoading(false);
    }
  };

  const loadSchoolSchedule = async () => {
    try {
      const date = new Date(selectedDate);
      const dayOfWeek = date.getDay();

      const response: any = await apiPost('/educator/actions', {
        action: 'get-school-schedule',
        educatorId,
        schoolId,
        dayOfWeek,
        selectedDate
      });

      const data = response?.data || response;
      await processSchoolSlots(data?.slots || []);
    } catch (error) {
      logger.error('Error loading school schedule', error);
      setTodaySlots([]);
    }
  };

  const loadCollegeSchedule = async () => {
    try {
      logger.info('Loading college schedule', {
        educatorId,
        selectedDate,
        collegeId
      });

      const response = await apiPost<{ sessions: any[] }>('/educator/actions', {
        action: 'get-college-schedule',
        educatorId,
        collegeId,
        selectedDate
      });

      // apiPost wraps response in { success, data, error } format
      const existingSessions = response?.data?.sessions || response?.sessions || [];

      // Convert college sessions to TimetableSlot format
      const collegeSlots: TimetableSlot[] = existingSessions.map((session: any, index: number) => ({
        id: session.id,
        day_of_week: new Date(selectedDate).getDay(),
        period_number: index + 1,
        start_time: session.start_time,
        end_time: session.end_time,
        subject_name: session.subject_name,
        room_number: session.room_number || '',
        class_id: `${session.department_name}-${session.program_name}-${session.semester}-${session.section}`,
        class_name: `${session.program_name} - Sem ${session.semester} ${session.section}`,
        class_grade: `Semester ${session.semester}`,
        class_section: session.section,
        total_learners: session.total_learners || 0,
        attendance_marked: session.status === 'completed',
        is_locked: isPastUnmarked(selectedDate, session.status === 'completed'),
      }));

      logger.info('Converted college slots', { collegeSlots });

      setTodaySlots(collegeSlots);
    } catch (error) {
      logger.error('Error loading college schedule', error);
      setTodaySlots([]);
    }
  };

  const processSchoolSlots = async (slots: any[]) => {
    try {
      // Optimize: Fetch all class IDs at once
      const classIds = slots?.map((slot: any) => slot.class_id) || [];

      const response: any = await apiPost('/educator/actions', {
        action: 'process-school-slots',
        schoolId,
        classIds,
        selectedDate,
        allLearnerIds: classIds
      });
      const data: {
        learnersByClass?: Record<string, string[]>;
        attendanceRecords?: Array<{ learner_id: string; slot_id: string }>;
      } = response?.data || response;

      const learnersByClass = new Map<string, string[]>();
      Object.entries(data?.learnersByClass || {}).forEach(([classId, learnerIds]) => {
        learnersByClass.set(classId, learnerIds);
      });

      const attendanceRecords = data?.attendanceRecords || [];

      // Create a map of slot_id -> Set of learner IDs with attendance marked
      const attendanceBySlot = new Map();
      attendanceRecords?.forEach(record => {
        if (record.slot_id) {
          if (!attendanceBySlot.has(record.slot_id)) {
            attendanceBySlot.set(record.slot_id, new Set());
          }
          attendanceBySlot.get(record.slot_id).add(record.learner_id);
        }
      });

      // Format slots with pre-fetched data
      const formattedSlots: TimetableSlot[] = (slots || []).map((slot: any) => {
        const classLearnerIds = learnersByClass.get(slot.class_id) || [];
        const slotAttendanceSet = attendanceBySlot.get(slot.id) || new Set();
        const attendanceMarked = classLearnerIds.some(id => slotAttendanceSet.has(id));

        return {
          id: slot.id,
          day_of_week: slot.day_of_week,
          period_number: slot.period_number,
          start_time: slot.start_time,
          end_time: slot.end_time,
          subject_name: slot.subject_name,
          room_number: slot.room_number,
          class_id: slot.class_id,
          class_name: slot.school_classes?.name || "Unknown",
          class_grade: slot.school_classes?.grade || "",
          class_section: slot.school_classes?.section || "",
          total_learners: slot.school_classes?.current_learners || 0,
          attendance_marked: attendanceMarked,
          is_locked: isPastUnmarked(selectedDate, attendanceMarked),
        };
      });

      setTodaySlots(formattedSlots);
    } catch (error) {
      setTodaySlots([]);
    } finally {
      setLoading(false);
    }
  };

  const startAttendanceSession = async (slot: TimetableSlot) => {
    if (!slot || !slot.id) {
      toast.error("Error: Invalid slot information. Please refresh the page and try again.");
      return;
    }

    setLoading(true);
    try {
      if (assignedTeaching) {
        await startAssignedAttendanceSession(slot);
      } else if (educatorType === 'school') {
        await startSchoolAttendanceSession(slot);
      } else if (educatorType === 'college') {
        await startCollegeAttendanceSession(slot);
      }
    } catch (error) {
      toast.error("Failed to load learners. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  // Same MarkingView as other educators, backed by the assigned session roster.
  const startAssignedAttendanceSession = async (slot: TimetableSlot) => {
    if (slot.group_session_ids) return startAssignedGroupSession(slot);
    try {
      const roster: any = await teaching('session_roster', { sessionId: slot.id });
      const session = roster?.session;
      if (!session) throw new Error('Session roster unavailable');
      const formattedlearners: Learner[] = (roster.learners || []).map((s: any) => ({
        id: s.learner_id,
        name: s.learner_name,
        roll_number: s.roll_number || "N/A",
        grade: String(s.semester ?? slot.class_grade),
        section: s.section || slot.class_section,
      }));
      // Nobody is marked unless the server already holds a mark for them (PRD ATT-FR-03, 7.1: unmarked is never present).
      const recordsMap = new Map<string, AttendanceRecord>();
      const submitted = session.status === 'completed';
      (roster.learners || []).forEach((s: any) => {
        if (s.status) recordsMap.set(s.learner_id, { learner_id: s.learner_id, status: s.status, time_in: undefined, remarks: "", record_id: s.id, session_id: session.id });
      });
      setActiveSession({
        slot: { ...slot, version: session.version, attendanceRevision: session.attendance_revision },
        learners: formattedlearners,
        records: recordsMap,
        isSubmitted: submitted,
        pendingCorrectionIds: roster.pendingCorrectionRecordIds || [],
        correctionOutcomes: roster.correctionOutcomes || {},
        onLeaveLearnerIds: roster.onLeaveLearnerIds,
        submittedAt: submitted ? undefined : undefined,
      });
      setViewMode("marking");
    } catch (error) {
      logger.error('Error starting assigned attendance session', error);
      toast.error("Failed to load learners. Please try again.");
    }
  };

  // Combined class session: one merged roster, one marking screen. Each class keeps its own session, version and students.
  const startAssignedGroupSession = async (slot: TimetableSlot) => {
    try {
      const ids = slot.group_session_ids || [];
      const rosters: any[] = await Promise.all(ids.map((sessionId) => teaching('session_roster', { sessionId })));
      if (rosters.some((roster) => !roster?.session)) throw new Error('Session roster unavailable');
      const formattedlearners: Learner[] = [];
      const recordsMap = new Map<string, AttendanceRecord>();
      const classes: GroupClassRoster[] = rosters.map((roster, index) => {
        (roster.learners || []).forEach((s: any) => {
          formattedlearners.push({
            id: s.learner_id,
            name: s.learner_name,
            roll_number: s.roll_number || "N/A",
            grade: String(s.semester ?? slot.class_grade),
            section: `Class ${index + 1}`,
          });
          if (s.status) recordsMap.set(s.learner_id, { learner_id: s.learner_id, status: s.status, time_in: undefined, remarks: "", record_id: s.id, session_id: ids[index] });
        });
        return {
          sessionId: ids[index],
          version: roster.session.version,
          attendanceRevision: roster.session.attendance_revision,
          learnerIds: (roster.learners || []).map((s: any) => s.learner_id),
        };
      });
      setActiveSession({
        slot: { ...slot, group_classes: classes },
        learners: formattedlearners,
        records: recordsMap,
        isSubmitted: rosters.every((roster) => roster.session.status === 'completed'),
        pendingCorrectionIds: rosters.flatMap((roster) => roster.pendingCorrectionRecordIds || []),
        correctionOutcomes: Object.assign({}, ...rosters.map((roster) => roster.correctionOutcomes || {})),
        onLeaveLearnerIds: rosters.some((roster) => roster.onLeaveLearnerIds === null)
          ? null
          : rosters.flatMap((roster) => roster.onLeaveLearnerIds || []),
      });
      setViewMode("marking");
    } catch (error) {
      logger.error('Error starting combined attendance session', error);
      toast.error("Failed to load learners. Please try again.");
    }
  };

  const toLearners = (rows: any[], slot: TimetableSlot): Learner[] => (rows || []).map((s: any) => ({
    id: s.id,
    name: s.name,
    roll_number: s.roll_number || "N/A",
    grade: s.grade || slot.class_grade,
    section: s.section || slot.class_section,
    profile_picture: s.profilePicture,
  }));

  // Learners start unmarked. Only a saved draft pre-fills marks; nothing is assumed.
  const showMarkingSession = (slot: TimetableSlot, learners: Learner[], draft: any, onLeaveLearnerIds?: string[] | null) => {
    const records = new Map<string, AttendanceRecord>();
    (Array.isArray(draft) ? draft : []).forEach((row: any) => {
      if (row?.learner_id && ["present", "absent", "late"].includes(row.status)) {
        records.set(row.learner_id, {
          learner_id: row.learner_id,
          status: row.status,
          time_in: row.time_in ?? undefined,
          remarks: row.remarks ?? "",
        });
      }
    });
    setActiveSession({ slot, learners, records, isSubmitted: false, hasDraft: records.size > 0, onLeaveLearnerIds });
    setViewMode("marking");
  };

  // Attendance that is already submitted or locked cannot be opened for marking. It is shown read-only.
  const showSubmittedSession = (slot: TimetableSlot, learners: Learner[], existing: any[], locked: boolean, pendingCorrectionIds: string[] = [], correctionOutcomes: Record<string, CorrectionOutcome> = {}, onLeaveLearnerIds?: string[] | null) => {
    const records = new Map<string, AttendanceRecord>();
    (existing || []).forEach((record: any) => {
      records.set(record.learner_id, {
        learner_id: record.learner_id,
        status: record.status,
        time_in: record.time_in,
        remarks: record.remarks,
        record_id: record.id,
      });
    });
    setActiveSession({
      slot,
      learners,
      records,
      isSubmitted: true,
      isLocked: locked,
      pendingCorrectionIds,
      correctionOutcomes,
      onLeaveLearnerIds,
      submittedAt: existing?.[0]?.created_at ?? existing?.[0]?.marked_at,
    });
    setViewMode("marking");
  };

  const isClosedRegister = (error: unknown) => {
    const code = attendanceErrorCode(error);
    return code === 'ALREADY_SUBMITTED' || code === 'REGISTER_LOCKED';
  };

  const startSchoolAttendanceSession = async (slot: TimetableSlot) => {
    try {
      // Opens the period register (creating it if needed) and returns the class list and any saved draft.
      const response: any = await apiPost('/educator/actions', {
        action: 'open-school-register',
        slotId: slot.id,
        selectedDate
      });
      const data = response?.data || response;
      showMarkingSession(slot, toLearners(data?.learners, slot), data?.register?.draft_marks, data?.onLeaveLearnerIds);
    } catch (error) {
      if (isClosedRegister(error)) {
        await viewSubmittedSchoolAttendance(slot, attendanceErrorCode(error) === 'REGISTER_LOCKED');
        return;
      }
      logger.error('Error opening school register', error);
      toast.error(attendanceErrorMessage(error, "Failed to load learners. Please try again."));
    }
  };

  const viewSubmittedSchoolAttendance = async (slot: TimetableSlot, locked: boolean) => {
    try {
      const response: any = await apiPost('/educator/actions', {
        action: 'start-school-attendance-session',
        schoolId,
        slotId: slot.id,
        classId: slot.class_id,
        selectedDate
      });
      const data = response?.data || response;
      showSubmittedSession(slot, toLearners(data?.learners, slot), data?.existingRecords || [], locked, data?.pendingCorrectionRecordIds || [], data?.correctionOutcomes || {}, data?.onLeaveLearnerIds);
    } catch (error) {
      logger.error('Error loading submitted school attendance', error);
      toast.error(attendanceErrorMessage(error, "Failed to load learners. Please try again."));
    }
  };

  const startCollegeAttendanceSession = async (slot: TimetableSlot) => {
    try {
      const response: any = await apiPost('/educator/actions', {
        action: 'open-college-session',
        sessionId: slot.id
      });
      const data = response?.data || response;
      showMarkingSession(slot, toLearners(data?.learners, slot), data?.register?.draft_marks, data?.onLeaveLearnerIds);
    } catch (error) {
      if (isClosedRegister(error)) {
        await viewSubmittedCollegeAttendance(slot, attendanceErrorCode(error) === 'REGISTER_LOCKED');
        return;
      }
      logger.error('Error opening college session', error);
      toast.error(attendanceErrorMessage(error, "Failed to load learners. Please try again."));
    }
  };

  const viewSubmittedCollegeAttendance = async (slot: TimetableSlot, locked: boolean) => {
    try {
      const response: any = await apiPost('/educator/actions', {
        action: 'start-college-attendance-session',
        sessionId: slot.id,
        selectedDate,
        classId: slot.class_id,
        semester: parseInt(slot.class_grade?.replace(/\D/g, '') || '1', 10)
      });
      const data = response?.data || response;
      showSubmittedSession(slot, data?.learners || [], data?.existingRecords || [], locked, data?.pendingCorrectionRecordIds || [], data?.correctionOutcomes || {}, data?.onLeaveLearnerIds);
    } catch (error) {
      logger.error('Error loading submitted college attendance', error);
      toast.error(attendanceErrorMessage(error, "Failed to load learners. Please try again."));
    }
  };

  const updateAttendanceRecord = (
    learnerId: string,
    field: keyof AttendanceRecord,
    value: any
  ) => {
    if (!activeSession) return;

    setActiveSession((prevSession) => {
      if (!prevSession) return null;

      // Create a completely new Map to ensure React detects the change
      const updatedRecords = new Map<string, AttendanceRecord>();
      
      // Copy all existing records
      prevSession.records.forEach((record, id) => {
        updatedRecords.set(id, { ...record });
      });

      // A learner has no mark until a status is chosen, so a time or remark alone creates nothing.
      const currentRecord = updatedRecords.get(learnerId);
      if (!currentRecord && field !== "status") return prevSession;

      // Update the specific field
      updatedRecords.set(learnerId, {
        ...(currentRecord || { learner_id: learnerId, status: value }),
        [field]: value,
      });

      // Return a completely new session object
      return {
        ...prevSession,
        records: updatedRecords,
      };
    });
  };

  const markAllAs = async (status: "present" | "absent") => {
    if (!activeSession) return;

    // Bulk marking needs an explicit yes (PRD ATT-FR-03). Say how many existing marks it will replace.
    const total = activeSession.learners.length;
    const alreadyMarked = activeSession.records.size;
    const replaces = alreadyMarked > 0 ? ` This replaces the ${alreadyMarked} mark${alreadyMarked > 1 ? "s" : ""} already chosen.` : "";
    const yes = await askConfirm({
      title: `Mark everyone as ${status}?`,
      message: `Mark all ${total} learner${total === 1 ? "" : "s"} as ${status}?${replaces}`,
      confirmLabel: status === "present" ? "Yes, mark all present" : "Yes, mark all absent",
      tone: status === "present" ? "good" : "danger",
    });
    if (!yes) return;

    const updatedRecords = new Map(activeSession.records);
    activeSession.learners.forEach((learner) => {
      const record = updatedRecords.get(learner.id) || {
        learner_id: learner.id,
        status: "present",
      };
      updatedRecords.set(learner.id, {
        ...record,
        status,
        // A time is recorded only when a person enters it; bulk marking never writes the clock time.
        time_in: undefined,
      });
    });

    setActiveSession({
      ...activeSession,
      records: updatedRecords,
    });
  };

  const submitAttendance = async () => {
    if (!activeSession || !educatorUserId || (!schoolId && !collegeId)) {
      // Assigned-training educators authenticate via the teaching context,
      // not a school/college record — route them to the teaching API.
      if (!activeSession || !assignedTeaching) return;
    }

    if (!activeSession.slot.id) {
      toast.error("Error: Invalid slot information. Please refresh and try again.");
      return;
    }

    // Validate that all learners have attendance marked
    const totallearners = activeSession.learners.length;
    const markedlearners = activeSession.records.size;

    if (markedlearners < totallearners) {
      const unmarkedCount = totallearners - markedlearners;
      toast.error(`Please mark attendance for all learners. ${unmarkedCount} learner${unmarkedCount > 1 ? 's' : ''} still need${unmarkedCount === 1 ? 's' : ''} attendance marked.`);
      return;
    }

    // The teacher reviews the totals and confirms before the register is submitted (PRD ATT-FR-03, section 8.1).
    const counts = { present: 0, absent: 0, late: 0 };
    activeSession.records.forEach((record) => {
      if (record.status === "present" || record.status === "absent" || record.status === "late") counts[record.status] += 1;
    });
    const confirmText = `Submit attendance for ${totallearners} learner${totallearners === 1 ? "" : "s"}? `
      + `${counts.present} present, ${counts.absent} absent, ${counts.late} late.`
      + " After you submit, only an admin can change it.";
    const yes = await askConfirm({
      title: "Submit attendance?",
      message: confirmText.replace(/^Submit attendance for /, "You are about to submit attendance for ").replace("? ", ". "),
      confirmLabel: "Yes, submit",
      tone: "good",
    });
    if (!yes) return;

    setSubmitting(true);
    try {
      if (assignedTeaching) {
        await submitAssignedAttendance();
      } else if (educatorType === 'school') {
        await submitSchoolAttendance();
      } else if (educatorType === 'college') {
        await submitCollegeAttendance();
      }
    } catch (error) {
      logger.error('Attendance submission error', error);
      toast.error(attendanceErrorMessage(error, "Failed to submit attendance. Please try again."));
      if (isClosedRegister(error)) {
        setViewMode("schedule");
        if (assignedTeaching) loadAssignedSchedule(); else loadTodaySchedule();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const submitAssignedAttendance = async () => {
    if (!activeSession) return;
    if (activeSession.slot.combined_group_id && activeSession.slot.group_classes) {
      // One all-or-nothing request for every class of the combined session.
      const statuses = Object.fromEntries(Array.from(activeSession.records.values()).filter((record) => record.status).map((record) => [record.learner_id, record.status]));
      const payload = combinedMarkPayload(activeSession.slot.combined_group_id, activeSession.slot.group_classes, statuses);
      if (!payload) {
        toast.error("Select at least one learner attendance status.");
        return;
      }
      await markCombinedLearners(payload);
      setActiveSession({
        ...activeSession,
        isSubmitted: true,
        submittedAt: new Date().toISOString(),
      });
      setViewMode("schedule");
      loadAssignedSchedule();
      return;
    }
    const version = activeSession.slot.version;
    const attendanceRevision = activeSession.slot.attendanceRevision;
    if (!version && version !== 0) {
      toast.error("Session data is stale. Please go back and reopen the class.");
      return;
    }
    const records = Array.from(activeSession.records.values())
      .filter((record) => record.status)
      .map((record) => ({ learnerId: record.learner_id, status: record.status }));
    if (records.length === 0) {
      toast.error("Select at least one learner attendance status.");
      return;
    }
    await teaching('mark_learners', {
      sessionId: activeSession.slot.id,
      version,
      attendanceRevision,
      records,
    });
    setActiveSession({
      ...activeSession,
      isSubmitted: true,
      submittedAt: new Date().toISOString(),
    });
    setViewMode("schedule");
    loadAssignedSchedule();
  };

  const submitSchoolAttendance = async () => {
    if (!activeSession || !educatorUserId || !schoolId) return;

    try {
      // Who is marking, the school and the class list come from the server. Only the slot, date and marks are sent.
      await apiPost('/educator/actions', {
        action: 'submit-school-attendance',
        selectedDate,
        slotId: activeSession.slot.id,
        records: toMarkPayload(activeSession.records),
      });

      setActiveSession({
        ...activeSession,
        isSubmitted: true,
        submittedAt: new Date().toISOString(),
      });
      setViewMode("schedule");
      loadTodaySchedule();
    } catch (error) {
      logger.error('Error submitting school attendance', error);
      throw error;
    }
  };

  const submitCollegeAttendance = async () => {
    if (!activeSession || !educatorUserId || !collegeId) return;

    try {
      // The session details, the learner names and the counts come from the server. Only the session and marks are sent.
      await apiPost('/educator/actions', {
        action: 'submit-college-attendance',
        sessionId: activeSession.slot.id,
        records: toMarkPayload(activeSession.records),
      });

      setActiveSession({
        ...activeSession,
        isSubmitted: true,
        submittedAt: new Date().toISOString(),
      });
      setViewMode("schedule");
      loadTodaySchedule();
    } catch (error) {
      logger.error('Error submitting college attendance', error);
      throw error;
    }
  };

  // Saves the marks so far. Partial marks are allowed. A draft is not counted until it is submitted.
  const saveDraft = async () => {
    if (!activeSession || assignedTeaching) return;
    if (activeSession.records.size === 0) {
      toast.error("Mark at least one learner before saving a draft.");
      return;
    }
    setSavingDraft(true);
    try {
      await apiPost('/educator/actions', {
        action: 'save-attendance-draft',
        ...(educatorType === 'college'
          ? { sessionId: activeSession.slot.id }
          : { slotId: activeSession.slot.id, selectedDate }),
        marks: toMarkPayload(activeSession.records),
      });
      setActiveSession((current) => (current ? { ...current, hasDraft: true } : current));
      toast.success("Draft saved. It is not counted in attendance until you submit.");
    } catch (error) {
      logger.error('Error saving attendance draft', error);
      toast.error(attendanceErrorMessage(error, "Failed to save the draft. Please try again."));
    } finally {
      setSavingDraft(false);
    }
  };

  // Sends a correction request for a submitted mark. The server checks the educator may ask and keeps the old value.
  const sendCorrectionRequest = async (target: { learner: Learner; record: AttendanceRecord }, newStatus: string, reason: string, evidenceRef = '') => {
    if (!activeSession || !target.record.record_id) throw new Error('This mark cannot be corrected from here.');
    if (assignedTeaching) {
      await teaching('request_correction', {
        sessionId: target.record.session_id || activeSession.slot.id, recordId: target.record.record_id, newStatus, reason,
        ...(evidenceRef ? { evidenceRef } : {}),
      });
    } else {
      await apiPost('/educator/actions', {
        action: 'request-attendance-correction', kind: educatorType, recordId: target.record.record_id, newStatus, reason,
        ...(evidenceRef ? { evidenceRef } : {}),
      });
    }
    const recordId = target.record.record_id;
    setActiveSession((current) => (current ? { ...current, pendingCorrectionIds: [...(current.pendingCorrectionIds || []), recordId] } : current));
  };

  // Throws away the saved draft and clears every mark on screen. Nothing is counted either way.
  const discardDraft = async () => {
    if (!activeSession || assignedTeaching) return;
    const yes = await askConfirm({
      title: "Discard the saved draft?",
      message: "Your saved marks will be deleted and every learner will be unmarked again.",
      confirmLabel: "Yes, discard",
      tone: "danger",
    });
    if (!yes) return;
    setSavingDraft(true);
    try {
      await apiPost('/educator/actions', {
        action: 'discard-attendance-draft',
        ...(educatorType === 'college'
          ? { sessionId: activeSession.slot.id }
          : { slotId: activeSession.slot.id, selectedDate }),
      });
      setActiveSession((current) => (current ? { ...current, records: new Map(), hasDraft: false } : current));
      toast.success("Draft discarded. All learners are unmarked.");
    } catch (error) {
      logger.error('Error discarding attendance draft', error);
      toast.error(attendanceErrorMessage(error, "Failed to discard the draft. Please try again."));
    } finally {
      setSavingDraft(false);
    }
  };

  const filteredlearners = useMemo(() => {
    if (!activeSession) return [];
    if (!searchQuery) return activeSession.learners;

    const query = searchQuery.toLowerCase();
    return activeSession.learners.filter(
      (learner) =>
        learner.name.toLowerCase().includes(query) ||
        learner.roll_number.toLowerCase().includes(query)
    );
  }, [activeSession, searchQuery]);

  const attendanceStats = useMemo(() => {
    if (!activeSession) return { present: 0, absent: 0, late: 0, total: 0, unmarked: 0 };

    const stats = { present: 0, absent: 0, late: 0, total: activeSession.learners.length, unmarked: 0 };
    activeSession.records.forEach((record) => {
      stats[record.status]++;
    });
    // Learners nobody has marked yet (PRD section 12: show missing marks). Never counted as present or absent (PRD 7.1).
    stats.unmarked = Math.max(0, stats.total - stats.present - stats.absent - stats.late);

    return stats;
  }, [activeSession]);

  const isSlotInFuture = (slot: TimetableSlot): boolean => {
    const now = new Date();
    const slotDate = new Date(selectedDate);
    const [hours, minutes] = slot.start_time.split(":").map(Number);
    slotDate.setHours(hours, minutes, 0, 0);
    return slotDate > now;
  };

  return (
    <div className="min-h-screen bg-gray-50">
      {viewMode==='schedule'&&educatorType==='school'&&!assignedTeaching&&<div className="px-4 pt-4 sm:px-6 sm:pt-6 lg:px-8 lg:pt-8">
        <h1 className="text-2xl font-semibold leading-8 tracking-tight text-gray-900">Attendance Management</h1>
        <p className="mt-1 text-sm leading-6 text-gray-600">Record learner attendance for classes and assigned exams.</p>
        <nav aria-label="Attendance type" className="mt-5 flex gap-1 border-b border-gray-200">
          {([{key:'classes',label:'Class attendance'},{key:'exams',label:'Exam attendance'}] as const).map(item=><button key={item.key} type="button" aria-current={(examTab?item.key==='exams':item.key==='classes')?'page':undefined} onClick={()=>{const next=new URLSearchParams(attendanceParams);if(item.key==='exams')next.set('tab','exams');else next.delete('tab');setAttendanceParams(next);}} className={`min-h-11 border-b-2 px-4 py-3 text-sm font-medium ${examTab?item.key==='exams'?'border-indigo-600 text-indigo-700':'border-transparent text-gray-600':item.key==='classes'?'border-indigo-600 text-indigo-700':'border-transparent text-gray-600'}`}>{item.label}</button>)}
        </nav>
      </div>}
      {viewMode==='schedule'&&educatorType==='school'&&!assignedTeaching&&examTab ? <div className="px-4 pb-6 pt-5 sm:px-6 lg:px-8"><ExamInvigilationAttendance/></div> : viewMode === "schedule" ? (
        <ScheduleView
          hideHeader={educatorType==='school'&&!assignedTeaching}
          selectedDate={selectedDate}
          setSelectedDate={setSelectedDate}
          todaySlots={todaySlots}
          loading={loading}
          onStartSession={startAttendanceSession}
          isSlotInFuture={isSlotInFuture}
          searchQuery={searchQuery}
          setSearchQuery={setSearchQuery}
          currentPage={currentPage}
          setCurrentPage={setCurrentPage}
          itemsPerPage={itemsPerPage}
          selectedClass={selectedClass}
          setSelectedClass={setSelectedClass}
          selectedSubject={selectedSubject}
          setSelectedSubject={setSelectedSubject}
        />
      ) : (
        <MarkingView
          session={activeSession}
          searchQuery={searchQuery}
          setSearchQuery={setSearchQuery}
          filteredlearners={filteredlearners}
          attendanceStats={attendanceStats}
          updateAttendanceRecord={updateAttendanceRecord}
          markAllAs={markAllAs}
          submitAttendance={submitAttendance}
          submitting={submitting}
          saveDraft={saveDraft}
          discardDraft={discardDraft}
          onRequestCorrection={(learner, record) => setCorrectionFor({ learner, record })}
          savingDraft={savingDraft}
          standardFlow={!assignedTeaching}
          onBack={() => setViewMode("schedule")}
        />
      )}
      {question && <ConfirmDialog question={question} onAnswer={answerQuestion} />}
      {correctionFor && activeSession && (
        <CorrectionRequestDialog
          learner={correctionFor.learner}
          currentStatus={correctionFor.record.status}
          onClose={() => setCorrectionFor(null)}
          onSend={async (newStatus, reason, evidenceRef) => {
            await sendCorrectionRequest(correctionFor, newStatus, reason, evidenceRef);
            setCorrectionFor(null);
          }}
        />
      )}
    </div>
  );
};

export default MarkAttendance;

// ==================== SCHEDULE VIEW COMPONENT ====================
interface ScheduleViewProps {
  hideHeader?: boolean;
  selectedDate: string;
  setSelectedDate: (date: string) => void;
  todaySlots: TimetableSlot[];
  loading: boolean;
  onStartSession: (slot: TimetableSlot) => void;
  isSlotInFuture: (slot: TimetableSlot) => boolean;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  currentPage: number;
  setCurrentPage: (page: number) => void;
  itemsPerPage: number;
  selectedClass: string;
  setSelectedClass: (classId: string) => void;
  selectedSubject: string;
  setSelectedSubject: (subject: string) => void;
}

const ScheduleView: React.FC<ScheduleViewProps> = ({
  hideHeader=false,
  selectedDate,
  setSelectedDate,
  todaySlots,
  loading,
  onStartSession,
  isSlotInFuture,
  searchQuery,
  setSearchQuery,
  currentPage,
  setCurrentPage,
  itemsPerPage,
  selectedClass,
  setSelectedClass,
  selectedSubject,
  setSelectedSubject,
}) => {
  const selectedDateObj = new Date(selectedDate);
  const dayName = getDayName(selectedDateObj.getDay());
  const formattedDate = selectedDateObj.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  });

  // Get unique classes and subjects for filters
  const uniqueClasses = Array.from(new Set(todaySlots.map(slot => slot.class_name))).sort();
  const uniqueSubjects = Array.from(new Set(todaySlots.map(slot => slot.subject_name))).sort();

  // Filter slots based on search and filters
  const filteredSlots = todaySlots.filter((slot) => {
    // Search filter
    if (searchQuery) {
      const query = searchQuery.toLowerCase();
      const matchesSearch = (
        slot.subject_name.toLowerCase().includes(query) ||
        slot.class_name.toLowerCase().includes(query) ||
        slot.room_number.toLowerCase().includes(query) ||
        `period ${slot.period_number}`.includes(query)
      );
      if (!matchesSearch) return false;
    }

    // Class filter
    if (selectedClass !== "all" && slot.class_name !== selectedClass) {
      return false;
    }

    // Subject filter
    if (selectedSubject !== "all" && slot.subject_name !== selectedSubject) {
      return false;
    }

    return true;
  });

  // Pagination
  const totalPages = Math.ceil(filteredSlots.length / itemsPerPage);
  const startIndex = (currentPage - 1) * itemsPerPage;
  const endIndex = startIndex + itemsPerPage;
  const paginatedSlots = filteredSlots.slice(startIndex, endIndex);

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Header - Matching Classes Management Style */}
      <div className="p-4 sm:p-6 lg:p-8 mb-2">
        {!hideHeader&&<div className="mb-6">
          <h1 className="text-xl md:text-3xl font-bold text-gray-900">Attendance Management</h1>
          <p className="text-base md:text-lg mt-2 text-gray-600">Mark attendance for your classes and track learner presence.</p>
        </div>}

        {/* Search and Filters Row */}
        <div className="flex flex-col lg:flex-row gap-3 mb-4">
          {/* Search Bar */}
          <div className="flex-1 relative">
            <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-gray-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setCurrentPage(1);
              }}
              placeholder="Search by subject, class, room, or period..."
              className="w-full pl-10 pr-4 py-2.5 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 bg-white"
            />
          </div>

          {/* Filters Group */}
          <div className="flex flex-wrap gap-3">
            {/* Date Picker */}
            <div className="relative">
              <CalendarIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-gray-400 pointer-events-none" />
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="pl-10 pr-4 py-2.5 border border-gray-300 rounded-lg text-sm font-medium focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 bg-white"
              />
            </div>

            {/* Class Filter */}
            <div className="relative">
              <select
                value={selectedClass}
                onChange={(e) => {
                  setSelectedClass(e.target.value);
                  setCurrentPage(1);
                }}
                className="appearance-none pl-4 pr-10 py-2.5 border border-gray-300 rounded-lg text-sm font-medium focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 bg-white cursor-pointer"
              >
                <option value="all">All Classes</option>
                {uniqueClasses.map((className) => (
                  <option key={className} value={className}>
                    {className}
                  </option>
                ))}
              </select>
              <ChevronRightIcon className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 pointer-events-none rotate-90" />
            </div>

            {/* Subject Filter */}
            <div className="relative">
              <select
                value={selectedSubject}
                onChange={(e) => {
                  setSelectedSubject(e.target.value);
                  setCurrentPage(1);
                }}
                className="appearance-none pl-4 pr-10 py-2.5 border border-gray-300 rounded-lg text-sm font-medium focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 bg-white cursor-pointer"
              >
                <option value="all">All Subjects</option>
                {uniqueSubjects.map((subject) => (
                  <option key={subject} value={subject}>
                    {subject}
                  </option>
                ))}
              </select>
              <ChevronRightIcon className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 pointer-events-none rotate-90" />
            </div>

            {/* Clear Filters Button */}
            {(selectedClass !== "all" || selectedSubject !== "all" || searchQuery) && (
              <button
                type = "button"
                onClick={() => {
                  setSelectedClass("all");
                  setSelectedSubject("all");
                  setSearchQuery("");
                  setCurrentPage(1);
                }}
                className="px-4 py-2.5 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors whitespace-nowrap"
              >
                Clear Filters
              </button>
            )}
          </div>
        </div>

        {/* Date Display and Deadline Notice */}
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-sm text-gray-600">
            <ClockIcon className="h-4 w-4" />
            <span>Showing schedule for</span>
            <span className="font-semibold text-gray-900">{dayName}, {formattedDate}</span>
          </div>
          
          {/* Deadline notice: only for dates after today */}
          {selectedDate > todayLocal() && (
            <div className="inline-flex items-center gap-2 px-3 py-1.5 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-800">
              <ClockIcon className="h-4 w-4 text-amber-600" />
              <span>
                <strong>Reminder:</strong> Attendance must be marked by end of day (11:59 PM) or slots will be locked.
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Content */}
      <div className="px-4 sm:px-6 lg:px-8 pb-8">
        {/* Active Filters Summary */}
        {(selectedClass !== "all" || selectedSubject !== "all") && (
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <span className="text-sm text-gray-600">Active filters:</span>
            {selectedClass !== "all" && (
              <span className="inline-flex items-center gap-1 px-3 py-1 bg-blue-100 text-blue-700 rounded-full text-sm font-medium">
                Class: {selectedClass}
                <button
                  type = "button"
                  onClick={() => {
                    setSelectedClass("all");
                    setCurrentPage(1);
                  }}
                  className="hover:bg-blue-200 rounded-full p-0.5"
                >
                  <XMarkIcon className="h-3 w-3" />
                </button>
              </span>
            )}
            {selectedSubject !== "all" && (
              <span className="inline-flex items-center gap-1 px-3 py-1 bg-purple-100 text-purple-700 rounded-full text-sm font-medium">
                Subject: {selectedSubject}
                <button
                  type = "button"
                  onClick={() => {
                    setSelectedSubject("all");
                    setCurrentPage(1);
                  }}
                  className="hover:bg-purple-200 rounded-full p-0.5"
                >
                  <XMarkIcon className="h-3 w-3" />
                </button>
              </span>
            )}
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-20">
            <div className="text-center">
              <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600 mx-auto mb-4"></div>
              <p className="text-sm text-gray-600">Loading your schedule...</p>
            </div>
          </div>
        ) : filteredSlots.length === 0 ? (
          <div className="bg-white rounded-xl border border-gray-200 p-12 text-center">
            <div className="w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mx-auto mb-4">
              {searchQuery ? (
                <MagnifyingGlassIcon className="h-8 w-8 text-gray-400" />
              ) : (
                <CalendarIcon className="h-8 w-8 text-gray-400" />
              )}
            </div>
            <h3 className="text-lg font-semibold text-gray-900 mb-2">
              {searchQuery ? "No Results Found" : "No Classes Today"}
            </h3>
            <p className="text-sm text-gray-600 max-w-sm mx-auto">
              {searchQuery 
                ? "Try adjusting your search terms or clear the search to see all classes."
                : `You don't have any classes scheduled for ${dayName}. Try selecting a different date.`
              }
            </p>
            {searchQuery && (
              <button
                type = "button"
                onClick={() => setSearchQuery("")}
                className="mt-4 px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700"
              >
                Clear Search
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Cards Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 mb-6">
              {paginatedSlots.map((slot) => {
                const isFuture = isSlotInFuture(slot);
                return (
                  <SlotCard
                    key={slot.id}
                    slot={slot}
                    isFuture={isFuture}
                    onStartSession={onStartSession}
                  />
                );
              })}
            </div>

            {/* Pagination */}
            {totalPages > 1 && (
              <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
                <p className="text-sm text-gray-600">
                  Showing {startIndex + 1} to {Math.min(endIndex, filteredSlots.length)} of {filteredSlots.length} classes
                </p>
                <div className="flex gap-2">
                  <button
                    type = "button"
                    onClick={() => setCurrentPage(currentPage - 1)}
                    disabled={currentPage === 1}
                    className="px-4 py-2 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    Previous
                  </button>
                  <div className="hidden sm:flex gap-1">
                    {Array.from({ length: totalPages }, (_, i) => i + 1).map((page) => (
                      <button
                        type = "button"
                        key={page}
                        onClick={() => setCurrentPage(page)}
                        className={`px-3 py-2 rounded-lg text-sm font-medium ${
                          currentPage === page
                            ? "bg-indigo-600 text-white"
                            : "border border-gray-300 text-gray-700 hover:bg-gray-50"
                        }`}
                      >
                        {page}
                      </button>
                    ))}
                  </div>
                  {/* Mobile page indicator */}
                  <div className="sm:hidden px-3 py-2 border border-gray-300 rounded-lg text-sm font-medium text-gray-700">
                    {currentPage} / {totalPages}
                  </div>
                  <button
                    type = "button"
                    onClick={() => setCurrentPage(currentPage + 1)}
                    disabled={currentPage === totalPages}
                    className="px-4 py-2 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};

// ==================== SLOT CARD COMPONENT ====================
interface SlotCardProps {
  slot: TimetableSlot;
  isFuture: boolean;
  onStartSession: (slot: TimetableSlot) => void;
}

const SlotCard: React.FC<SlotCardProps> = ({ slot, isFuture, onStartSession }) => {
  // Calculate duration
  const startTime = new Date(`2000-01-01T${slot.start_time}`);
  const endTime = new Date(`2000-01-01T${slot.end_time}`);
  const durationMinutes = Math.round((endTime.getTime() - startTime.getTime()) / 60000);

  return (
    <div className="bg-white rounded-xl border border-gray-200 hover:border-indigo-300 hover:shadow-lg transition-all overflow-hidden">
      {/* Card Header with Period Badge */}
      <div className="bg-gradient-to-r from-indigo-500 to-indigo-600 px-6 py-4">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 bg-white/20 backdrop-blur-sm rounded-lg flex items-center justify-center">
              <span className="text-white text-xl font-bold">{slot.period_number}</span>
            </div>
            <div>
              <div className="text-white/80 text-xs font-medium">Period {slot.period_number}</div>
              <div className="text-white text-sm font-semibold">
                {formatTime(slot.start_time)} - {formatTime(slot.end_time)}
              </div>
            </div>
          </div>
          <div className="text-right">
            <div className="text-white/80 text-xs font-medium">Duration</div>
            <div className="text-white text-sm font-semibold">{durationMinutes} min</div>
          </div>
        </div>

        {/* Status Badge */}
        {slot.is_locked ? (
          <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-red-500/20 backdrop-blur-sm rounded-full border border-red-300/30">
            <XCircleIcon className="h-3.5 w-3.5 text-red-200" />
            <span className="text-xs font-semibold text-white">Locked</span>
          </div>
        ) : isFuture ? (
          <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-amber-500/20 backdrop-blur-sm rounded-full border border-amber-300/30">
            <ClockIcon className="h-3.5 w-3.5 text-amber-200" />
            <span className="text-xs font-semibold text-white">Upcoming</span>
          </div>
        ) : slot.attendance_marked ? (
          <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-green-500/20 backdrop-blur-sm rounded-full border border-green-300/30">
            <CheckCircleIcon className="h-3.5 w-3.5 text-green-200" />
            <span className="text-xs font-semibold text-white">Marked</span>
          </div>
        ) : (
          <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-500/20 backdrop-blur-sm rounded-full border border-emerald-300/30">
            <CheckCircleIcon className="h-3.5 w-3.5 text-emerald-200" />
            <span className="text-xs font-semibold text-white">Ready to Mark</span>
          </div>
        )}
      </div>

      {/* Card Body */}
      <div className="p-6">
        {/* Subject Name */}
        <div className="mb-4">
          <div className="text-xs text-gray-500 font-medium mb-1">Subject</div>
          <h3 className="text-xl font-bold text-gray-900">{slot.subject_name}</h3>
        </div>

        {/* Info Grid */}
        <div className="space-y-3 mb-6">
          {/* Class Info - Full Width */}
          <div className="flex items-center gap-3 p-3 bg-blue-50 rounded-lg border border-blue-100">
            <div className="w-10 h-10 bg-blue-100 rounded-lg flex items-center justify-center flex-shrink-0">
              <AcademicCapIcon className="h-5 w-5 text-blue-600" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-xs text-blue-600 font-medium mb-0.5">Class</div>
              <div className="text-sm font-bold text-gray-900">{slot.class_name}</div>
              <div className="text-xs text-gray-600 mt-0.5">
                Grade {slot.class_grade} • Section {slot.class_section}
              </div>
            </div>
          </div>

          {/* Two Column Grid */}
          <div className="grid grid-cols-2 gap-3">
            {/* Learners Count */}
            <div className="flex items-center gap-2 p-3 bg-emerald-50 rounded-lg border border-emerald-100">
              <div className="w-8 h-8 bg-emerald-100 rounded-lg flex items-center justify-center flex-shrink-0">
                <UsersIcon className="h-4 w-4 text-emerald-600" />
              </div>
              <div className="min-w-0">
                <div className="text-xs text-emerald-600 font-medium">Learners</div>
                <div className="text-lg font-bold text-gray-900">{slot.total_learners}</div>
              </div>
            </div>

            {/* Room Number */}
            <div className="flex items-center gap-2 p-3 bg-purple-50 rounded-lg border border-purple-100">
              <div className="w-8 h-8 bg-purple-100 rounded-lg flex items-center justify-center flex-shrink-0">
                <MapPinIcon className="h-4 w-4 text-purple-600" />
              </div>
              <div className="min-w-0">
                <div className="text-xs text-purple-600 font-medium">Room</div>
                <div className="text-lg font-bold text-gray-900">{slot.room_number}</div>
              </div>
            </div>
          </div>

          {/* Additional Info Bar */}
          <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg border border-gray-100">
            <div className="flex items-center gap-2 text-xs text-gray-600">
              <CalendarIcon className="h-4 w-4" />
              <span className="font-medium">{getDayName(slot.day_of_week)}</span>
            </div>
            <div className="flex items-center gap-2 text-xs text-gray-600">
              <ClockIcon className="h-4 w-4" />
              <span className="font-medium">{durationMinutes} minutes</span>
            </div>
          </div>
        </div>

        {/* Action Button */}
        <button
          type = "button"
          onClick={() => onStartSession(slot)}
          disabled={isFuture || slot.is_locked}
          className={`w-full py-3 px-4 rounded-lg font-semibold text-sm transition-all flex items-center justify-center gap-2 ${
            slot.is_locked
              ? "bg-red-100 text-red-700 cursor-not-allowed border-2 border-red-200"
              : isFuture
              ? "bg-gray-100 text-gray-500 cursor-not-allowed"
              : slot.attendance_marked
              ? "bg-green-600 text-white hover:bg-green-700 shadow-sm hover:shadow-md"
              : "bg-indigo-600 text-white hover:bg-indigo-700 shadow-sm hover:shadow-md"
          }`}
        >
          {slot.is_locked ? (
            <>
              <XCircleIcon className="h-5 w-5" />
              Locked - Deadline Passed
            </>
          ) : isFuture ? (
            <>
              <ClockIcon className="h-5 w-5" />
              Starts at {formatTime(slot.start_time)}
            </>
          ) : slot.attendance_marked ? (
            <>
              Open Attendance
              <ChevronRightIcon className="h-5 w-5" />
            </>
          ) : (
            <>
              Mark Attendance
              <ChevronRightIcon className="h-5 w-5" />
            </>
          )}
        </button>
      </div>
    </div>
  );
};

// ==================== MARKING VIEW COMPONENT ====================
interface MarkingViewProps {
  session: AttendanceSession | null;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  filteredlearners: Learner[];
  attendanceStats: { present: number; absent: number; late: number; total: number; unmarked: number };
  updateAttendanceRecord: (learnerId: string, field: keyof AttendanceRecord, value: any) => void;
  markAllAs: (status: "present" | "absent") => void;
  submitAttendance: () => void;
  submitting: boolean;
  saveDraft: () => void;
  discardDraft: () => void;
  onRequestCorrection: (learner: Learner, record: AttendanceRecord) => void;
  savingDraft: boolean;
  // false for assigned-training sessions, which keep their own submit and update flow
  standardFlow: boolean;
  onBack: () => void;
}

const MarkingView: React.FC<MarkingViewProps> = ({
  session,
  searchQuery,
  setSearchQuery,
  filteredlearners,
  attendanceStats,
  updateAttendanceRecord,
  markAllAs,
  submitAttendance,
  submitting,
  saveDraft,
  discardDraft,
  onRequestCorrection,
  savingDraft,
  standardFlow,
  onBack,
}) => {
  if (!session) return null;

  // Submitted or locked attendance is changed only through an approved correction, for every educator.
  const readOnly = session.isSubmitted;

  // How many learners have a mark. A plain count, not a percentage: no attendance rate is assumed (PRD 7.1, 7.2).
  const markedCount = attendanceStats.total - attendanceStats.unmarked;

  return (
    <div className="min-h-screen bg-gray-50 pb-8">
      {/* Header */}
      <div className="p-4 sm:p-6 lg:p-8 mb-2">
        {/* Back Button */}
        <button
          type = "button"
          onClick={onBack}
          className="flex items-center gap-2 text-gray-600 hover:text-gray-900 font-medium transition-colors mb-4"
        >
          <ArrowLeftIcon className="h-5 w-5" />
          Back to Schedule
        </button>

        {/* Class Info Card */}
        <div className="bg-indigo-600 rounded-lg p-6 text-white mb-4">
          <div className="flex items-start justify-between">
            <div className="flex-1">
              <div className="flex items-center gap-2 mb-2">
                <span className="inline-flex items-center justify-center w-8 h-8 bg-white/20 rounded-lg text-sm font-bold">
                  {session.slot.period_number}
                </span>
                <span className="text-sm text-white/80">
                  {formatTime(session.slot.start_time)} - {formatTime(session.slot.end_time)}
                </span>
              </div>
              <h2 className="text-2xl font-bold mb-3">{session.slot.subject_name}</h2>
              <div className="flex flex-wrap items-center gap-4 text-sm text-white/90">
                <span className="flex items-center gap-1.5">
                  <AcademicCapIcon className="h-4 w-4" />
                  {session.slot.class_name}
                </span>
                <span className="flex items-center gap-1.5">
                  <MapPinIcon className="h-4 w-4" />
                  Room {session.slot.room_number}
                </span>
                <span className="flex items-center gap-1.5">
                  <UsersIcon className="h-4 w-4" />
                  {session.learners.length} Learners
                </span>
              </div>
            </div>

            {/* Attendance Badge */}
            <div className="bg-white/10 backdrop-blur-sm rounded-lg px-6 py-4 text-center border border-white/20">
              <div className="text-3xl font-bold">{markedCount} / {attendanceStats.total}</div>
              <div className="text-xs text-white/80 mt-1">Marked</div>
            </div>
          </div>

          {/* Status Badge */}
          {session.isSubmitted && (
            <div className="mt-4 inline-flex items-center gap-2 px-3 py-1.5 bg-emerald-500 rounded-lg text-sm font-semibold">
              <CheckCircleIcon className="h-4 w-4" />
              {session.isLocked ? 'Locked' : 'Submitted'}
            </div>
          )}
        </div>

        {/* Stats Row */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="bg-emerald-50 rounded-lg p-3 border border-emerald-200">
            <div className="text-2xl font-bold text-emerald-700">{attendanceStats.present}</div>
            <div className="text-xs text-emerald-600 font-medium">Present</div>
          </div>
          <div className="bg-rose-50 rounded-lg p-3 border border-rose-200">
            <div className="text-2xl font-bold text-rose-700">{attendanceStats.absent}</div>
            <div className="text-xs text-rose-600 font-medium">Absent</div>
          </div>
          <div className="bg-amber-50 rounded-lg p-3 border border-amber-200">
            <div className="text-2xl font-bold text-amber-700">{attendanceStats.late}</div>
            <div className="text-xs text-amber-600 font-medium">Late</div>
          </div>
          <div className="bg-gray-100 rounded-lg p-3 border border-gray-300" data-testid="missing-marks">
            <div className="text-2xl font-bold text-gray-700">{attendanceStats.unmarked}</div>
            <div className="text-xs text-gray-600 font-medium">Not marked</div>
          </div>
        </div>
      </div>

      {/* Controls */}
      <div className="px-4 sm:px-6 lg:px-8 mb-4">
        <div className="flex flex-col sm:flex-row gap-3">
          {/* Search */}
          <div className="flex-1 relative">
            <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-gray-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search learners..."
              className="w-full pl-10 pr-4 py-2.5 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
            />
          </div>

          {!readOnly && (
          <div className="flex gap-2">
              <button
                type = "button"
                onClick={() => markAllAs("present")}
                className="flex items-center gap-2 px-4 py-2.5 bg-emerald-600 text-white rounded-lg text-sm font-semibold hover:bg-emerald-700 transition-colors"
              >
                <CheckIcon className="h-4 w-4" />
                All Present
              </button>
              <button
                type = "button"
                onClick={() => markAllAs("absent")}
                className="flex items-center gap-2 px-4 py-2.5 bg-rose-600 text-white rounded-lg text-sm font-semibold hover:bg-rose-700 transition-colors"
              >
                <XMarkIcon className="h-4 w-4" />
                All Absent
              </button>
            </div>
          )}
        </div>
      </div>

      {session.onLeaveLearnerIds === null && (
        <p role="alert" className="px-4 sm:px-6 lg:px-8 mb-4 text-sm text-amber-800">
          Could not check approved leave. Marking still works.
        </p>
      )}

      {/* Learner List */}
      <div className="px-4 sm:px-6 lg:px-8">
        <div className="bg-white rounded-lg border border-gray-200 overflow-hidden">
          {/* Table Header - Hidden on Mobile */}
          <div className="hidden lg:block bg-gray-50 px-6 py-3 border-b border-gray-200">
            <div className="grid grid-cols-12 gap-4 text-xs font-semibold text-gray-600 uppercase">
              <div className="col-span-2">Roll</div>
              <div className="col-span-3">Learner</div>
              <div className="col-span-3">Status</div>
              <div className="col-span-2">Time In</div>
              <div className="col-span-2">Remarks</div>
            </div>
          </div>

          {/* Learner Rows */}
          <div className="divide-y divide-gray-200">
            {filteredlearners.length === 0 ? (
              <div className="px-6 py-12 text-center">
                <MagnifyingGlassIcon className="h-10 w-10 text-gray-400 mx-auto mb-3" />
                <p className="text-sm text-gray-600">No learners found</p>
              </div>
            ) : (
              filteredlearners.map((learner) => {
                const record = session.records.get(learner.id);
                const pending = !!record?.record_id && (session.pendingCorrectionIds || []).includes(record.record_id);
                const outcome = record?.record_id ? session.correctionOutcomes?.[record.record_id] : undefined;
                return (
                  <div key={learner.id}>
                    <LearnerRow
                      learner={learner}
                      record={record}
                      isDisabled={readOnly}
                      onUpdate={updateAttendanceRecord}
                      onLeave={!!session.onLeaveLearnerIds?.includes(learner.id)}
                    />
                    {/* A submitted mark is changed only by a correction an admin approves (PRD 9.1). */}
                    {readOnly && record?.record_id && (
                      <div className="px-6 pb-3 -mt-1 flex flex-wrap items-center justify-end gap-2 text-xs">
                        {pending ? (
                          <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 font-medium text-amber-700">Correction requested</span>
                        ) : (
                          <>
                            {outcome && <CorrectionOutcomeNote outcome={outcome} />}
                            <button
                              type="button"
                              onClick={() => onRequestCorrection(learner, record)}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-white px-3 py-1.5 font-medium text-indigo-700 hover:bg-indigo-50"
                              aria-label={`Request correction for ${learner.name}`}
                            >
                              <PencilSquareIcon className="h-3.5 w-3.5" aria-hidden="true" />
                              Request correction
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        {readOnly ? (
          <div className="mt-6 bg-gray-50 border border-gray-200 rounded-lg p-4 text-center text-sm text-gray-700">
            This attendance is {session.isLocked ? 'locked' : 'submitted'} and cannot be edited here. To change a mark, ask an admin to make a correction.
          </div>
        ) : (
          <div className="mt-6 flex flex-wrap justify-end gap-3">
            {standardFlow && session.hasDraft && (
              <button
                type = "button"
                onClick={discardDraft}
                disabled={submitting || savingDraft}
                title="Delete the saved draft and unmark everyone"
                className="flex items-center gap-2 px-6 py-3 bg-white text-red-700 border border-red-300 rounded-lg font-semibold hover:bg-red-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                Discard draft
              </button>
            )}
            {standardFlow && (
              <button
                type = "button"
                onClick={saveDraft}
                disabled={submitting || savingDraft || attendanceStats.present + attendanceStats.absent + attendanceStats.late === 0}
                title="A draft is not counted in attendance until you submit"
                className="flex items-center gap-2 px-6 py-3 bg-white text-indigo-700 border border-indigo-300 rounded-lg font-semibold hover:bg-indigo-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {savingDraft ? (
                  <>
                    <ArrowPathIcon className="h-5 w-5 animate-spin" />
                    Saving...
                  </>
                ) : (
                  'Save draft'
                )}
              </button>
            )}
            <button
              type = "button"
              onClick={submitAttendance}
              disabled={submitting || savingDraft}
              className="flex items-center gap-2 px-6 py-3 bg-indigo-600 text-white rounded-lg font-semibold hover:bg-indigo-700 disabled:bg-gray-400 disabled:cursor-not-allowed transition-colors"
            >
              {submitting ? (
                <>
                  <ArrowPathIcon className="h-5 w-5 animate-spin" />
                  Submitting...
                </>
              ) : (
                <>
                  <CheckCircleIcon className="h-5 w-5" />
                  Submit Attendance
                </>
              )}
            </button>
          </div>
        )}

        {session.isSubmitted && session.submittedAt && (
          <div className="mt-6 bg-emerald-50 border border-emerald-200 rounded-lg p-4 text-center">
            <p className="text-sm text-emerald-800 font-medium">
              Submitted on {new Date(session.submittedAt).toLocaleString()}
            </p>
          </div>
        )}
      </div>
    </div>
  );
};

// ==================== CORRECTION REQUEST DIALOG ====================
const STATUS_NAMES: Record<string, string> = { present: "Present", absent: "Absent", late: "Late", excused: "Excused" };

// What happened to the latest decided request for a mark: who decided and when.
const CorrectionOutcomeNote: React.FC<{ outcome: CorrectionOutcome }> = ({ outcome }) => {
  const rejected = outcome.status === 'rejected';
  const who = outcome.decidedBy ? ` by ${outcome.decidedBy}` : '';
  const when = outcome.decidedAt ? ` on ${new Date(outcome.decidedAt).toLocaleDateString()}` : '';
  return (
    <span className="inline-flex flex-wrap items-center gap-2 text-gray-500">
      <span className={`inline-flex items-center rounded-full border px-2.5 py-1 font-medium ${rejected ? "border-gray-200 bg-gray-50 text-gray-600" : "border-emerald-200 bg-emerald-50 text-emerald-700"}`}>
        {rejected ? "Correction rejected" : `Corrected to ${STATUS_NAMES[outcome.newStatus ?? ""] ?? outcome.newStatus ?? "a new value"}`}
      </span>
      <span>{rejected ? "Rejected" : "Approved"}{who}{when}</span>
    </span>
  );
};

const STATUS_CHIP: Record<string, string> = {
  present: "border-emerald-300 bg-emerald-100 text-emerald-700",
  absent: "border-rose-300 bg-rose-100 text-rose-700",
  late: "border-amber-300 bg-amber-100 text-amber-700",
  excused: "border-sky-300 bg-sky-100 text-sky-700",
};
const REASON_SUGGESTIONS = ["Marked by mistake", "On duty (OD)", "Medical leave", "Arrived late"];
const REASON_MAX = 1000;
const EVIDENCE_MAX = 500;

// Shows the original value, asks for the proposed value and a reason, and sends nothing until the educator confirms.
const CorrectionRequestDialog: React.FC<{
  learner: Learner;
  currentStatus: string;
  onClose: () => void;
  onSend: (newStatus: string, reason: string, evidenceRef: string) => Promise<void>;
}> = ({ learner, currentStatus, onClose, onSend }) => {
  const [newStatus, setNewStatus] = useState("");
  const [reason, setReason] = useState("");
  const [evidence, setEvidence] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // A suggestion fills an empty reason box, or is added after what was already written.
  const addSuggestion = (text: string) => {
    setReason((current) => (current.trim() ? `${current.trim()}. ${text}` : text).slice(0, REASON_MAX));
  };

  const send = async () => {
    if (!newStatus) return setProblem("Choose the status it should be.");
    if (!reason.trim()) return setProblem("Write the reason for the correction.");
    setBusy(true);
    setProblem(null);
    try {
      await onSend(newStatus, reason.trim(), evidence.trim());
    } catch (error) {
      setProblem(error instanceof ApiError && error.message ? error.message : "The request could not be sent. Please try again.");
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm" onClick={() => !busy && onClose()} />
      <div role="dialog" aria-modal="true" aria-labelledby="correction-title" className="relative max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl">
        <h2 id="correction-title" className="text-lg font-semibold text-gray-900">Request a correction</h2>
        <p className="mt-1 text-sm text-gray-600">{learner.name}. An admin will review this. The mark stays as it is until it is approved.</p>
        <dl className="mt-4 text-sm">
          <dt className="text-gray-500">Original status</dt>
          <dd className="font-medium text-gray-900">{STATUS_NAMES[currentStatus] ?? currentStatus}</dd>
        </dl>

        <p id="correction-status-label" className="mt-4 text-sm font-medium text-gray-700">Proposed status</p>
        <div role="radiogroup" aria-labelledby="correction-status-label" className="mt-2 flex flex-wrap gap-2">
          {Object.entries(STATUS_NAMES).filter(([value]) => value !== currentStatus).map(([value, label]) => {
            const chosen = newStatus === value;
            return (
              <button
                key={value} type="button" role="radio" aria-checked={chosen} onClick={() => setNewStatus(value)}
                className={`rounded-lg border px-3 py-1.5 text-sm font-medium transition-all ${chosen ? STATUS_CHIP[value] : "border-gray-200 bg-white text-gray-600 hover:border-gray-300 hover:bg-gray-50"}`}
              >
                {label}
              </button>
            );
          })}
        </div>

        <label htmlFor="correction-reason" className="mt-4 block text-sm font-medium text-gray-700">Reason</label>
        <div className="mt-1 flex flex-wrap gap-1.5" aria-label="Quick reasons">
          {REASON_SUGGESTIONS.map((text) => (
            <button
              key={text} type="button" onClick={() => addSuggestion(text)}
              className="rounded-full border border-gray-200 bg-gray-50 px-2.5 py-1 text-xs text-gray-600 hover:bg-gray-100"
            >
              {text}
            </button>
          ))}
        </div>
        <textarea
          id="correction-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={REASON_MAX}
          className="mt-2 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
        />
        <p className="text-right text-xs text-gray-400" aria-live="polite">{reason.length}/{REASON_MAX}</p>

        <label htmlFor="correction-evidence" className="mt-2 block text-sm font-medium text-gray-700">Evidence note (optional)</label>
        <input
          id="correction-evidence" value={evidence} onChange={(e) => setEvidence(e.target.value)} maxLength={EVIDENCE_MAX}
          placeholder="For example a leave letter number"
          className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
        />
        <p className="mt-1 text-xs text-gray-500">A note about where the proof is kept. Only admins can see it.</p>

        {problem && <div role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{problem}</div>}
        <div className="mt-5 flex justify-end gap-3">
          <button type="button" onClick={onClose} disabled={busy} className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-xl hover:bg-gray-50 disabled:opacity-50">
            Cancel
          </button>
          <button type="button" onClick={() => void send()} disabled={busy} className="px-4 py-2 text-sm font-medium text-white bg-indigo-600 rounded-xl hover:bg-indigo-700 disabled:opacity-50">
            {busy ? "Sending..." : "Send request"}
          </button>
        </div>
      </div>
    </div>
  );
};

// ==================== CONFIRM DIALOG ====================
interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel: string;
  tone: "good" | "danger";
}

const ConfirmDialog: React.FC<{ question: ConfirmOptions; onAnswer: (answer: boolean) => void }> = ({ question, onAnswer }) => (
  <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
    <div className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm" onClick={() => onAnswer(false)} />
    <div role="dialog" aria-modal="true" aria-labelledby="confirm-title" className="relative w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
      <h2 id="confirm-title" className="text-lg font-semibold text-gray-900">{question.title}</h2>
      <p className="mt-2 text-sm text-gray-600">{question.message}</p>
      <div className="mt-6 flex justify-end gap-3">
        <button type="button" onClick={() => onAnswer(false)} className="px-4 py-2.5 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-xl hover:bg-gray-50">
          Cancel
        </button>
        <button
          type="button"
          onClick={() => onAnswer(true)}
          className={`px-4 py-2.5 text-sm font-medium text-white rounded-xl ${question.tone === "danger" ? "bg-red-600 hover:bg-red-700" : "bg-indigo-600 hover:bg-indigo-700"}`}
        >
          {question.confirmLabel}
        </button>
      </div>
    </div>
  </div>
);

// ==================== LEARNER ROW COMPONENT ====================
interface LearnerRowProps {
  learner: Learner;
  record?: AttendanceRecord;
  isDisabled: boolean;
  onUpdate: (learnerId: string, field: keyof AttendanceRecord, value: any) => void;
  onLeave?: boolean;
}

const LearnerRow: React.FC<LearnerRowProps> = ({ learner, record, isDisabled, onUpdate, onLeave }) => {
  const statusButtons = [
    { value: "present", label: "Present", icon: CheckCircleIcon, color: "emerald" },
    { value: "absent", label: "Absent", icon: XCircleIcon, color: "rose" },
    { value: "late", label: "Late", icon: ClockIcon, color: "amber" },
  ];

  const getButtonClasses = (status: string) => {
    const isActive = record?.status === status;
    const baseClasses = "flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs font-medium transition-all border";
    
    if (isActive) {
      const activeColors = {
        present: "bg-emerald-100 text-emerald-700 border-emerald-300",
        absent: "bg-rose-100 text-rose-700 border-rose-300",
        late: "bg-amber-100 text-amber-700 border-amber-300",
      };
      return `${baseClasses} ${activeColors[status as keyof typeof activeColors]}`;
    }
    
    return `${baseClasses} bg-white text-gray-600 border-gray-200 hover:border-gray-300 hover:bg-gray-50`;
  };

  return (
    <>
      {/* Desktop View - Table Layout */}
      <div className="hidden lg:block px-6 py-4 hover:bg-gray-50 transition-colors">
        <div className="grid grid-cols-12 gap-4 items-center">
          {/* Roll Number */}
          <div className="col-span-2">
            <div className="flex items-left justify-left min-w-0">
              <span className="inline-flex items-center justify-center px-3 py-2 bg-indigo-100 text-indigo-700 rounded-lg font-bold text-xs whitespace-nowrap">
                {learner.roll_number}
              </span>
            </div>
          </div>

          {/* Learner Name */}
          <div className="col-span-3">
            <div className="flex items-center gap-2">
              {learner.profile_picture ? (
                <img
                  src={learner.profile_picture}
                  alt={learner.name}
                  className="w-8 h-8 rounded-full object-cover border border-gray-200 flex-shrink-0"
                />
              ) : (
                <div className="w-8 h-8 rounded-full bg-indigo-600 flex items-center justify-center text-white font-bold text-xs flex-shrink-0">
                  {learner.name.charAt(0).toUpperCase()}
                </div>
              )}
              <div className="min-w-0">
                <div className="font-semibold text-gray-900 text-sm truncate">{learner.name}</div>
                <div className="text-xs text-gray-500">
                  {learner.grade} - {learner.section}
                </div>
                {onLeave && (
                  <span className="inline-flex rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-700">
                    Approved leave
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Status Buttons */}
          <div className="col-span-3">
            <div className="flex gap-2">
              {statusButtons.map((btn) => {
                const Icon = btn.icon;
                return (
                  <button
                    type = "button"
                    key={btn.value}
                    onClick={() => {
                      if (!isDisabled) {
                        onUpdate(learner.id, "status", btn.value);
                        // No clock time is written when a status is clicked: a time is typed only where it is needed (PRD 7.1).
                        // An absent learner has no time.
                        if (btn.value === "absent") {
                          onUpdate(learner.id, "time_in", undefined);
                        }
                      }
                    }}
                    disabled={isDisabled}
                    className={getButtonClasses(btn.value)}
                    title={btn.label}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{btn.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Time In */}
          <div className="col-span-2">
            <input
              type="time"
              value={record?.time_in || ""}
              onChange={(e) => onUpdate(learner.id, "time_in", e.target.value)}
              disabled={isDisabled || record?.status === "absent"}
              className="w-full px-2 py-1.5 border border-gray-300 rounded-md text-xs focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 disabled:bg-gray-100 disabled:cursor-not-allowed"
            />
          </div>

          {/* Remarks */}
          <div className="col-span-2">
            <input
              type="text"
              value={record?.remarks || ""}
              onChange={(e) => onUpdate(learner.id, "remarks", e.target.value)}
              disabled={isDisabled}
              placeholder="Note..."
              className="w-full px-2 py-1.5 border border-gray-300 rounded-md text-xs focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 disabled:bg-gray-100 disabled:cursor-not-allowed"
            />
          </div>
        </div>
      </div>

      {/* Mobile View - Card Layout */}
      <div className="lg:hidden p-4 hover:bg-gray-50 transition-colors">
        <div className="space-y-3">
          {/* Learner Info Header */}
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center justify-center w-10 h-10 bg-indigo-100 text-indigo-700 rounded-lg font-bold text-sm flex-shrink-0">
              {learner.roll_number}
            </span>
            {learner.profile_picture ? (
              <img
                src={learner.profile_picture}
                alt={learner.name}
                className="w-10 h-10 rounded-full object-cover border border-gray-200 flex-shrink-0"
              />
            ) : (
              <div className="w-10 h-10 rounded-full bg-indigo-600 flex items-center justify-center text-white font-bold text-sm flex-shrink-0">
                {learner.name.charAt(0).toUpperCase()}
              </div>
            )}
            <div className="flex-1 min-w-0">
              <div className="font-semibold text-gray-900 text-sm truncate">{learner.name}</div>
              <div className="text-xs text-gray-500">
                Grade {learner.grade} • Section {learner.section}
              </div>
              {onLeave && (
                <span className="inline-flex rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-700">
                  Approved leave
                </span>
              )}
            </div>
          </div>

          {/* Status Buttons */}
          <div>
            <span id={`status-label-${learner.id}`} className="block text-xs font-medium text-gray-700 mb-2">Status</span>
            <div role="group" aria-labelledby={`status-label-${learner.id}`} className="grid grid-cols-3 gap-2">
              {statusButtons.map((btn) => {
                const Icon = btn.icon;
                return (
                  <button
                    type = "button"
                    key={btn.value}
                    onClick={() => {
                      if (!isDisabled) {
                        onUpdate(learner.id, "status", btn.value);
                        // No clock time is written when a status is clicked: a time is typed only where it is needed (PRD 7.1).
                        // An absent learner has no time.
                        if (btn.value === "absent") {
                          onUpdate(learner.id, "time_in", undefined);
                        }
                      }
                    }}
                    disabled={isDisabled}
                    className={`${getButtonClasses(btn.value)} justify-center`}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{btn.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Time In */}
          <div>
            <label 
            htmlFor={`time-in-${learner.id}`}
            className="block text-xs font-medium text-gray-700 mb-2">Time In</label>
            <input
              id={`time-in-${learner.id}`}
              type="time"
              value={record?.time_in || ""}
              onChange={(e) => onUpdate(learner.id, "time_in", e.target.value)}
              disabled={isDisabled || record?.status === "absent"}
              className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 disabled:bg-gray-100 disabled:cursor-not-allowed"
            />
          </div>

          {/* Remarks */}
          <div>
            <label htmlFor={`remarks-${learner.id}`} className="block text-xs font-medium text-gray-700 mb-2">Remarks</label>
            <input
              id={`remarks-${learner.id}`}
              type="text"
              value={record?.remarks || ""}
              onChange={(e) => onUpdate(learner.id, "remarks", e.target.value)}
              disabled={isDisabled}
              placeholder="Add a note..."
              className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 disabled:bg-gray-100 disabled:cursor-not-allowed"
            />
          </div>
        </div>
      </div>
    </>
  );
};
