import { teaching } from '@/features/external-teaching/api/teachingApi';
import CombinedClassSessionForm from '@/features/external-teaching/ui/CombinedClassSessionForm';
import { combinedStudentTotal } from '@/features/external-teaching/model/combinedClass';
/* eslint-disable @typescript-eslint/no-explicit-any */
import toast from "react-hot-toast";
import { Learner as ProfileLearner } from "@/entities/learner";
import {
  AddAttendanceSessionModal,
  AttendanceBulkImportModal,
  AttendanceDetailsModal,
  LearnerHistoryModal,
} from '@/features/admin';
import {
  AttendanceRecord,
  AttendanceSession,
  curriculumService,
  Learner as AttendanceLearner,
  SubjectGroup,
  getFaculty,
} from '@/features/college-admin';
import { apiPost } from '@/shared/api/apiClient';
import { SHOW_ATTENDANCE_THRESHOLD } from '@/shared/config/attendanceThreshold';
import { formatProgramLabel } from '@/shared/lib';
import { getLogger } from "@/shared/config/logging";

const logger = getLogger('college-admin-attendance-tracking');
import { ArrowDownTrayIcon, ArrowUpTrayIcon, BellAlertIcon, BookOpenIcon, CalendarIcon, ChartBarIcon, ChartPieIcon, CheckCircleIcon, ChevronDownIcon, ClipboardDocumentCheckIcon, ClipboardDocumentListIcon, ClockIcon, ExclamationCircleIcon, FunnelIcon, PlusCircleIcon, ShieldCheckIcon, SparklesIcon, Squares2X2Icon, TableCellsIcon, UserGroupIcon, XCircleIcon, XMarkIcon } from "@heroicons/react/24/outline";
import React, { useEffect, useMemo, useState, useRef } from "react";
import RawReactApexChart from "react-apexcharts";
const ReactApexChart = (typeof RawReactApexChart === 'function'
  ? RawReactApexChart
  : (RawReactApexChart as any)?.default || RawReactApexChart) as typeof RawReactApexChart;
import { KPICard } from '@/features/analytics';
import { Pagination, PaginationContent, PaginationItem, PaginationLink, PaginationNext, PaginationPrevious, PaginationEllipsis } from '@/shared/ui';
import { SearchBar } from '@/shared/ui';




// ==================== UTILITIES ====================
const formatDate = (date: string) => {
  return new Date(date).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
};

const getStatusConfig = (status: string) => {
  const configs = {
    present: {
      color: "from-emerald-500 to-green-500",
      bg: "bg-emerald-50",
      text: "text-emerald-700",
      border: "border-emerald-200",
      icon: CheckCircleIcon,
      label: "Present",
    },
    absent: {
      color: "from-rose-500 to-red-500",
      bg: "bg-rose-50",
      text: "text-rose-700",
      border: "border-rose-200",
      icon: XCircleIcon,
      label: "Absent",
    },
    late: {
      color: "from-amber-500 to-orange-500",
      bg: "bg-amber-50",
      text: "text-amber-700",
      border: "border-amber-200",
      icon: ClockIcon,
      label: "Late",
    },
    excused: {
      color: "from-blue-500 to-indigo-500",
      bg: "bg-blue-50",
      text: "text-blue-700",
      border: "border-blue-200",
      icon: ShieldCheckIcon,
      label: "Excused",
    },
    "not-marked": {
      color: "from-gray-400 to-gray-500",
      bg: "bg-gray-50",
      text: "text-gray-700",
      border: "border-gray-200",
      icon: ExclamationCircleIcon,
      label: "Not Marked",
    },
    completed: {
      color: "from-emerald-500 to-green-500",
      bg: "bg-emerald-50",
      text: "text-emerald-700",
      border: "border-emerald-200",
      icon: CheckCircleIcon,
      label: "Completed",
    },
    ongoing: {
      color: "from-blue-500 to-indigo-500",
      bg: "bg-blue-50",
      text: "text-blue-700",
      border: "border-blue-200",
      icon: SparklesIcon,
      label: "Ongoing",
    },
    scheduled: {
      color: "from-gray-400 to-gray-500",
      bg: "bg-gray-50",
      text: "text-gray-700",
      border: "border-gray-200",
      icon: CalendarIcon,
      label: "Scheduled",
    },
  };
  return configs[status as keyof typeof configs] || configs.scheduled;
};

// ==================== SUB-COMPONENTS ====================

const FilterSection = ({ title, children, defaultOpen = false }: any) => {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  return (
    <div className="border-b border-gray-200 py-4">
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center justify-between w-full text-left"
      >
        <span className="text-sm font-medium text-gray-900">{title}</span>
        <ChevronDownIcon
          className={`h-4 w-4 transition-transform ${isOpen ? "rotate-180" : ""
            }`}
        />
      </button>
      {isOpen && <div className="mt-3 space-y-2">{children}</div>}
    </div>
  );
};

const CheckboxGroup = ({ options, selectedValues, onChange }: any) => (
  <>
    {options.map((opt: any) => (
      <label
        key={opt.value}
        className="flex items-center text-sm text-gray-700"
      >
        <input
          type="checkbox"
          checked={selectedValues.some((v: any) => String(v) === String(opt.value))}
          onChange={(e) => {
            if (e.target.checked) onChange([...selectedValues, opt.value]);
            else onChange(selectedValues.filter((v: any) => String(v) !== String(opt.value)));
          }}
          className="h-4 w-4 text-indigo-600 border-gray-300 rounded focus:ring-indigo-500"
        />
        <span className="ml-2">{opt.label}</span>
        {opt.count !== undefined && (
          <span className="ml-auto text-xs text-gray-500">({opt.count})</span>
        )}
      </label>
    ))}
  </>
);

const StatusBadge = ({ status }: { status: string }) => {
  const config = getStatusConfig(status);
  const Icon = config.icon;

  return (
    <span className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full ${config.bg} ${config.text} border ${config.border} font-medium text-xs shadow-sm`}>
      <Icon className="h-3.5 w-3.5" />
      {config.label}
    </span>
  );
};

const EnhancedSubjectCard = ({ subjectGroup, onView, onDelete }: any) => {
  const [menuOpen, setMenuOpen] = React.useState(false);
  const menuRef = React.useRef<HTMLDivElement>(null);

  // Close menu when clicking outside
  React.useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    if (menuOpen) document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [menuOpen]);

  const attendanceColor = !SHOW_ATTENDANCE_THRESHOLD ? 'from-indigo-500 to-purple-500' :
    subjectGroup.avgAttendancePercentage >= 75 ? 'from-emerald-500 to-green-500' :
      subjectGroup.avgAttendancePercentage >= 50 ? 'from-amber-500 to-orange-500' :
        'from-rose-500 to-red-500';

  return (
    <div
      className="group relative bg-white rounded-2xl border border-gray-100 overflow-hidden hover:shadow-2xl hover:border-indigo-200 transition-all duration-300"
    >
      <div className={`h-1.5 bg-gradient-to-r ${attendanceColor}`} />

      <div className="p-6">
        <div className="flex items-start justify-between mb-4">
          <div
            role="button"
            tabIndex={0}
            onClick={() => onView(subjectGroup)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onView(subjectGroup); }
            }}
            className="flex-1 min-w-0 cursor-pointer"
          >
            <div className="flex items-center gap-2 mb-2">
              <div className={`p-2 rounded-lg bg-gradient-to-br ${attendanceColor} shadow-md`}>
                <BookOpenIcon className="h-5 w-5 text-white" />
              </div>
              <div className="flex-1 min-w-0">
                <h3 className="font-bold text-gray-900 truncate text-lg">
                  {subjectGroup.subject}
                </h3>
                <p className="text-sm text-gray-600 truncate">{subjectGroup.faculty}</p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 ml-2 flex-shrink-0">
            <StatusBadge status={subjectGroup.latestStatus} />

            {/* Three-dots menu (Delete commented out) */}
            {/* <div className="relative" ref={menuRef}>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); setMenuOpen(prev => !prev); }}
                className="p-1.5 rounded-full hover:bg-gray-100 transition-colors text-gray-500"
                aria-label="More options"
              >
                <EllipsisVerticalIcon className="h-5 w-5" />
              </button>

              {menuOpen && (
                <div className="absolute right-0 mt-1 w-44 bg-white rounded-xl shadow-lg border border-gray-200 z-20 py-1">
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); setMenuOpen(false); onDelete(subjectGroup); }}
                    className="w-full flex items-center gap-2 px-4 py-2 text-sm text-red-600 hover:bg-red-50 rounded-b-xl"
                  >
                    <TrashIcon className="h-4 w-4" />
                    Delete Sessions
                  </button>
                </div>
              )}
            </div> */}
          </div>
        </div>

        <div
          role="button"
          tabIndex={-1}
          onClick={() => onView(subjectGroup)}
          className="cursor-pointer"
        >
          <div className="flex flex-wrap gap-3 mb-4 text-sm">
            <div className="flex items-center gap-1.5 text-gray-600">
              <CalendarIcon className="h-4 w-4" />
              <span className="text-xs">
                {subjectGroup.totalSessions === 1
                  ? formatDate(subjectGroup.dateRange.first)
                  : `${formatDate(subjectGroup.dateRange.first)} - ${formatDate(subjectGroup.dateRange.last)}`
                }
              </span>
            </div>
            <div className="flex items-center gap-1.5 text-indigo-600 font-medium">
              <ClipboardDocumentListIcon className="h-4 w-4" />
              <span>{subjectGroup.totalSessions} Session{subjectGroup.totalSessions !== 1 ? 's' : ''}</span>
            </div>
          </div>

          <div className="relative mb-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-sm font-medium text-gray-700">Average Attendance</span>
              <span className={`text-2xl font-bold bg-gradient-to-r ${attendanceColor} bg-clip-text text-transparent`}>
                {subjectGroup.avgAttendancePercentage.toFixed(1)}%
              </span>
            </div>

            <div className="relative h-3 bg-gray-100 rounded-full overflow-hidden">
              <div
                className={`h-full bg-gradient-to-r ${attendanceColor} rounded-full transition-all duration-500 shadow-lg`}
                style={{ width: `${subjectGroup.avgAttendancePercentage}%` }}
              />
            </div>
          </div>

          <div className="grid grid-cols-4 gap-2 mb-4">
            <div className="text-center p-3 bg-gradient-to-br from-emerald-50 to-green-50 rounded-xl border border-emerald-100">
              <p className="text-lg font-bold text-emerald-700">{subjectGroup.totalPresentCount}</p>
              <p className="text-xs text-emerald-600 font-medium">Present</p>
            </div>
            <div className="text-center p-3 bg-gradient-to-br from-rose-50 to-red-50 rounded-xl border border-rose-100">
              <p className="text-lg font-bold text-rose-700">{subjectGroup.totalAbsentCount}</p>
              <p className="text-xs text-rose-600 font-medium">Absent</p>
            </div>
            <div className="text-center p-3 bg-gradient-to-br from-amber-50 to-orange-50 rounded-xl border border-amber-100">
              <p className="text-lg font-bold text-amber-700">{subjectGroup.totalLateCount}</p>
              <p className="text-xs text-amber-600 font-medium">Late</p>
            </div>
            <div className="text-center p-3 bg-gradient-to-br from-blue-50 to-indigo-50 rounded-xl border border-blue-100">
              <p className="text-lg font-bold text-blue-700">{subjectGroup.totalExcusedCount}</p>
              <p className="text-xs text-blue-600 font-medium">Excused</p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 pt-4 border-t border-gray-100">
            <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-gray-100 text-xs font-medium text-gray-700">
              {subjectGroup.department}
            </span>
            <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-indigo-50 text-xs font-medium text-indigo-700">
              {subjectGroup.course}
            </span>
            <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-purple-50 text-xs font-medium text-purple-700">
              Sem {subjectGroup.semester} - {subjectGroup.section}
            </span>
          </div>

        </div>{/* end clickable area */}

        <div className="absolute inset-0 border-2 border-indigo-500 rounded-2xl opacity-0 group-hover:opacity-100 transition-opacity duration-300 pointer-events-none" />
      </div>
    </div>
  );
};

// ==================== MAIN COMPONENT ====================
const AttendanceTracking: React.FC = () => {
  const [collegeId, setCollegeId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"grid" | "table">("grid");
  const [showFilters, setShowFilters] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage] = useState(12);
  const [selectedSubjectGroup, setSelectedSubjectGroup] =
    useState<SubjectGroup | null>(null);
  const [showDetailsModal, setShowDetailsModal] = useState(false);
  const [selectedLearner, setSelectedLearner] = useState<AttendanceLearner | null>(null);
  const [showlearnerHistoryModal, setShowlearnerHistoryModal] = useState(false);
  const [dateRange, setDateRange] = useState({
    from: "",
    to: "",
  });
  const [showAddSessionModal, setShowAddSessionModal] = useState(false);
  const [sessionType, setSessionType] = useState<'single' | 'combined'>('single');
  const [showBulkImportModal, setShowBulkImportModal] = useState(false);

  const handleBulkImportSuccess = () => {
    fetchSubjectGroups();
    fetchAnalytics();
    fetchDepartmentStats();
    fetchWeeklyTrend();
  };
  const [sessionFormData, setSessionFormData] = useState({
    department: "",
    course: "",
    semester: "",
    section: "",
    subject: "",
    faculty: "",
    date: "",
    startTime: "",
    endTime: "",
    roomNumber: "",
    remarks: "",
    totallearners: 0,
  });

  const [trainingSections, setTrainingSections] = useState<any[]>([]);
  const [trainingSectionId, setTrainingSectionId] = useState('');
  const [trainingCourses, setTrainingCourses] = useState<any[]>([]);
  const [trainingError, setTrainingError] = useState('');
  const [trainingSectionsLoading, setTrainingSectionsLoading] = useState(false);
  const [trainingCoursesLoading, setTrainingCoursesLoading] = useState(false);
  const [academicSubjectsLoading, setAcademicSubjectsLoading] = useState(false);
  const sessionRequestId = useRef(crypto.randomUUID());
  const [savingSession, setSavingSession] = useState(false);
  const [sessionCreationError, setSessionCreationError] = useState('');

  // College lecturers for the faculty dropdown (academic subjects only)
  const [collegeLecturers, setCollegeLecturers] = useState<{ value: string; label: string }[]>([]);
  useEffect(() => {
    if (!collegeId) return;
    getFaculty(collegeId).then((list: any[]) => {
      setCollegeLecturers(
        (list || [])
          .filter((f: any) => f.accountStatus === 'active')
          .map((f: any) => {
            const name =
              [f.first_name, f.last_name].filter(Boolean).join(' ').trim() ||
              (f.metadata && [f.metadata.first_name, f.metadata.last_name].filter(Boolean).join(' ').trim()) ||
              f.email || 'Unknown';
            return { value: f.id, label: name };
          })
      );
    }).catch(() => { /* non-critical */ });
  }, [collegeId]);
  useEffect(() => {
    let alive = true; setTrainingSections([]); setTrainingSectionId(''); setTrainingCourses([]); setTrainingError(''); setTrainingSectionsLoading(false);
    if (collegeId && sessionFormData.course && sessionFormData.semester) {
      setTrainingSectionsLoading(true);
      teaching('class_sections', { collegeId, programId: sessionFormData.course, semester: Number(sessionFormData.semester) }).then(rows => { if (alive) setTrainingSections(rows); }).catch(e => { if (alive) setTrainingError(e.message); }).finally(() => { if (alive) setTrainingSectionsLoading(false); });
    }
    return () => { alive = false; };
  }, [collegeId, sessionFormData.course, sessionFormData.semester]);
  useEffect(() => { const matching = trainingSections.filter(x => x.section === sessionFormData.section); setTrainingSectionId(matching.length === 1 ? matching[0].id : ''); }, [trainingSections, sessionFormData.section]);
  useEffect(() => {
    let alive = true; setTrainingCourses([]); setTrainingCoursesLoading(false);
    if (collegeId && trainingSectionId && sessionFormData.date) { setTrainingError(''); setTrainingCoursesLoading(true); teaching('mapped_courses', { collegeId, sectionId: trainingSectionId, date: sessionFormData.date }).then(rows => { if (alive) setTrainingCourses(rows); }).catch(e => { if (alive) setTrainingError(e.message); }).finally(() => { if (alive) setTrainingCoursesLoading(false); }); }
    return () => { alive = false; };
  }, [collegeId, trainingSectionId, sessionFormData.date]);
  const trainingCandidates = trainingCourses.filter(x => `training:${x.course_id}` === sessionFormData.subject);
  useEffect(() => { if (sessionFormData.subject.startsWith('training:')) setSessionFormData(prev => ({ ...prev, faculty: trainingCandidates.length === 1 ? trainingCandidates[0].mapping_id : '' })); }, [trainingCourses, sessionFormData.subject]);

  const selectedTrainingMapping = trainingCandidates.find(x => x.mapping_id === sessionFormData.faculty);
  const mappedTimeSlots = selectedTrainingMapping?.time_slots ?? [];
  const fixedTrainingDate = selectedTrainingMapping?.start_date && selectedTrainingMapping.start_date === selectedTrainingMapping.end_date
    ? selectedTrainingMapping.start_date : '';
  useEffect(() => {
    if (!selectedTrainingMapping) return;
    setSessionFormData(prev => ({
      ...prev,
      ...(fixedTrainingDate ? { date: fixedTrainingDate } : selectedTrainingMapping.start_date && prev.date < selectedTrainingMapping.start_date
        ? { date: selectedTrainingMapping.start_date } : selectedTrainingMapping.end_date && prev.date > selectedTrainingMapping.end_date
          ? { date: selectedTrainingMapping.end_date } : {}),
      ...(mappedTimeSlots.length === 1 ? {
        startTime: mappedTimeSlots[0].start_time.slice(0, 5),
        endTime: mappedTimeSlots[0].end_time.slice(0, 5),
      } : {}),
    }));
  }, [selectedTrainingMapping]);

  // Dynamic data states
  const [subjectGroups, setSubjectGroups] = useState<SubjectGroup[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [attendanceRecords, setAttendanceRecords] = useState<AttendanceRecord[]>([]);
  const [learners, setLearners] = useState<AttendanceLearner[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [analytics, setAnalytics] = useState({
    totalSessions: 0,
    completedSessions: 0,
    avgAttendance: "0",
    totallearners: 0,
    totalPresentCount: 0,
    totalAbsentCount: 0,
    lowAttendanceSessions: 0,
  });
  const [departmentStats, setDepartmentStats] = useState<Array<{ department: string; avgAttendance: number }>>([]);
  const [weeklyTrend, setWeeklyTrend] = useState<Array<{ date: string; dayName: string; avgAttendance: number }>>([]);

  // Filter options from API
  const [filterOptions, setFilterOptions] = useState({
    departments: [] as any[],
    courses: [] as any[],
    semesters: [] as any[],
    sections: [] as any[],
    faculty: [] as any[],
    statuses: [] as any[],
    subjects: [] as any[],
  });

  // Cascading dropdown states (similar to curriculum builder)
  const [departmentsData, setDepartmentsData] = useState<any[]>([]);
  const [programsData, setProgramsData] = useState<any[]>([]);
  const [semestersData, setSemestersData] = useState<number[]>([]);
  const [coursesData, setCoursesData] = useState<any[]>([]);

  const [filters, setFilters] = useState({
    departments: [] as string[],
    courses: [] as string[],
    semesters: [] as number[],
    sections: [] as string[],
    statuses: [] as string[],
    faculty: [] as string[],
  });

  const fetchSubjectGroups = async () => {
    if (!collegeId) return;

    try {
      setLoading(true);

      const response: any = await apiPost('/college-admin/attendance', {
        action: 'get-subject-groups',
        collegeId,
        searchQuery,
        filters,
        dateRange,
        currentPage,
        itemsPerPage,
      });

      const transformedGroups = (response.data?.groups || []).map((item: any) => ({
        subject: item.subject,
        department: item.department,
        course: item.course,
        semester: item.semester,
        section: item.section,
        faculty: item.faculty,
        sessions: [],
        totalSessions: item.totalSessions,
        avgAttendancePercentage: item.avgAttendancePercentage,
        totallearners: item.totallearners,
        totalPresentCount: item.totalPresentCount,
        totalAbsentCount: item.totalAbsentCount,
        totalLateCount: item.totalLateCount,
        totalExcusedCount: item.totalExcusedCount,
        dateRange: item.dateRange,
        latestStatus: item.latestStatus,
      }));

      setSubjectGroups(transformedGroups);
      setTotalCount(response.data?.totalCount ?? transformedGroups.length);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const fetchAnalytics = async () => {
    if (!collegeId) return;

    try {
      const response: any = await apiPost('/college-admin/attendance', {
        action: 'get-analytics',
        collegeId,
      });

      setAnalytics(response.data);
    } catch (err: any) {
      logger.error('Failed to fetch analytics:', err as Error);
    }
  };

  const fetchDepartmentStats = async () => {
    if (!collegeId) return;

    try {
      const response: any = await apiPost('/college-admin/attendance', {
        action: 'get-department-stats',
        collegeId,
      });

      setDepartmentStats(response.data?.departmentStats || []);
    } catch (err: any) {
      logger.error('Failed to fetch department stats:', err as Error);
    }
  };

  const fetchWeeklyTrend = async () => {
    if (!collegeId) return;

    try {
      const response: any = await apiPost('/college-admin/attendance', {
        action: 'get-weekly-trend',
        collegeId,
      });

      setWeeklyTrend(response.data?.weeklyTrend || []);
    } catch (err: any) {
      logger.error('Failed to fetch weekly trend:', err as Error);
    }
  };

  const fetchFilterOptions = async () => {
    try {
      if (!collegeId) return;

      const response: any = await apiPost('/college-admin/attendance', {
        action: 'get-filter-options',
        collegeId,
      });

      const filterData = response.data;

      setFilterOptions({
        departments: filterData.departments || [],
        courses: filterData.courses || [],
        semesters: filterData.semesters || [],
        sections: filterData.sections || [],
        faculty: filterData.faculty || [],
        statuses: filterData.statuses || [],
        subjects: filterData.subjects || [],
      });
    } catch (err: any) {
      logger.error('Failed to fetch filter options:', err as Error);
    }
  };

  const fetchAttendanceRecords = async (subjectName: string) => {
    try {
      const response: any = await apiPost('/college-admin/attendance', {
        action: 'get-attendance-records',
        collegeId,
        subjectName,
      });

      setAttendanceRecords(response.data?.records || []);
    } catch (err: any) {
      logger.error('Failed to fetch attendance records:', err as Error);
    }
  };

  const fetchlearnerCount = async (department: string, course: string, semester: string, section: string) => {
    try {
      const response: any = await apiPost('/college-admin/attendance', {
        action: 'get-learner-count',
        collegeId,
        department,
        course,
        semester,
        section,
      });

      return response.data?.count || 0;
    } catch (err: any) {
      logger.error('Failed to fetch learner count:', err as Error);
      return 0;
    }
  };

  // Cascading dropdown load functions (similar to curriculum builder)
  const loadDepartments = async () => {
    try {
      const result = await curriculumService.getDepartments();
      setDepartmentsData(result || []);
    } catch (error) {
      logger.error('Error loading departments:', error as Error);
      toast.error('Failed to load departments');
      setDepartmentsData([]);
    }
  };

  const loadPrograms = async (departmentId: string) => {
    try {
      const result = await curriculumService.getPrograms(departmentId);
      setProgramsData(result || []);
    } catch (error) {
      logger.error('Error loading programs:', error as Error);
      toast.error('Failed to load programs');
      setProgramsData([]);
    }
  };

  // Semesters come from created program_sections (what actually exists),
  // NOT from college_course_mappings which stays empty until courses are
  // mapped for the program on the Course Mapping page.
  const loadSemesters = async (programId: string) => {
    try {
      const res: any = await apiPost('/college-admin/actions', {
        action: 'get-available-semesters',
        program_id: programId,
      });
      const rows: Array<{ semester: unknown }> = Array.isArray(res?.data) ? res.data : [];
      const uniq: number[] = Array.from(
        new Set(rows.map((r) => Number(r.semester)).filter((n) => Number.isFinite(n))),
      ).sort((a, b) => a - b);
      setSemestersData(uniq);
    } catch (error) {
      logger.error('Error loading semesters:', error as Error);
      toast.error('Failed to load semesters');
      setSemestersData([]);
    }
  };

  // useEffect hooks
  useEffect(() => {
    const fetchCollegeId = async () => {
      try {
        const response: any = await apiPost('/college-admin/attendance', {
          action: 'resolve-college-id',
        });

        if (response.data?.collegeId) {
          setCollegeId(response.data.collegeId);
        }
      } catch (error) {
        logger.error('Error fetching college ID:', error as Error);
      }
    };

    fetchCollegeId();
  }, []);

  useEffect(() => {
    if (collegeId) {
      fetchSubjectGroups();
    }
  }, [collegeId, currentPage, filters, dateRange, searchQuery]);

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, filters, dateRange]);

  useEffect(() => {
    if (collegeId) {
      fetchAnalytics();
      fetchFilterOptions();
      fetchDepartmentStats();
      fetchWeeklyTrend();
      loadDepartments();
    }
  }, [collegeId]);

  // Cascading dropdown effects (similar to curriculum builder)
  useEffect(() => {
    if (sessionFormData.department) {
      loadPrograms(sessionFormData.department);
    } else {
      setProgramsData([]);
      setSessionFormData(prev => ({ ...prev, course: '' }));
    }
  }, [sessionFormData.department]);

  useEffect(() => {
    if (sessionFormData.course) {
      loadSemesters(sessionFormData.course);
    } else {
      setSemestersData([]);
      setSessionFormData(prev => ({ ...prev, semester: '' }));
    }
  }, [sessionFormData.course]);

  useEffect(() => {
    let alive = true;
    setCoursesData([]); setAcademicSubjectsLoading(false);
    if (sessionFormData.course && sessionFormData.semester) {
      setAcademicSubjectsLoading(true);
      curriculumService.getCourses(sessionFormData.course, parseInt(sessionFormData.semester, 10))
        .then(rows => { if (alive) setCoursesData(rows || []); })
        .catch(error => { if (alive) { logger.error('Error loading courses:', error as Error); toast.error('Failed to load academic subjects'); } })
        .finally(() => { if (alive) setAcademicSubjectsLoading(false); });
    } else {
      setCoursesData([]);
      setSessionFormData(prev => ({ ...prev, subject: '' }));
    }
    return () => { alive = false; };
  }, [sessionFormData.course, sessionFormData.semester]);

  // Transform filter options for component use
  const departmentOptions = useMemo(() => {
    return filterOptions.departments || [];
  }, [filterOptions.departments]);

  const courseOptions = useMemo(() => {
    return filterOptions.courses || [];
  }, [filterOptions.courses]);

  const semesterOptions = useMemo(() => {
    return filterOptions.semesters || [];
  }, [filterOptions.semesters]);

  const sectionOptions = useMemo(() => {
    return filterOptions.sections || [];
  }, [filterOptions.sections]);

  const statusOptions = useMemo(() => {
    return filterOptions.statuses?.length ? filterOptions.statuses : [
      { value: "completed", label: "Completed", count: 0 },
      { value: "ongoing", label: "Ongoing", count: 0 },
      { value: "scheduled", label: "Scheduled", count: 0 },
    ];
  }, [filterOptions.statuses]);

  const facultyFilterOptions = useMemo(() => {
    return filterOptions.faculty || [];
  }, [filterOptions.faculty]);

  const totalItems = totalCount;
  const totalPages = Math.ceil(totalItems / itemsPerPage);
  const startIndex = (currentPage - 1) * itemsPerPage;
  const endIndex = startIndex + itemsPerPage;
  const paginatedSubjectGroups = subjectGroups;

  const handlePageChange = (page: number) => {
    setCurrentPage(page);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const getPageNumbers = () => {
    const pages: (number | string)[] = [];
    const maxVisible = 5;

    if (totalPages <= maxVisible) {
      for (let i = 1; i <= totalPages; i++) {
        pages.push(i);
      }
    } else {
      if (currentPage <= 3) {
        for (let i = 1; i <= 4; i++) pages.push(i);
        pages.push('...');
        pages.push(totalPages);
      } else if (currentPage >= totalPages - 2) {
        pages.push(1);
        pages.push('...');
        for (let i = totalPages - 3; i <= totalPages; i++) pages.push(i);
      } else {
        pages.push(1);
        pages.push('...');
        pages.push(currentPage - 1);
        pages.push(currentPage);
        pages.push(currentPage + 1);
        pages.push('...');
        pages.push(totalPages);
      }
    }

    return pages;
  };

  const handleClearFilters = () => {
    setFilters({
      departments: [],
      courses: [],
      semesters: [],
      sections: [],
      statuses: [],
      faculty: [],
    });
    setDateRange({ from: "", to: "" });
  };

  const handleViewDetails = async (subjectGroup: SubjectGroup) => {
    try {
      // Fetch sessions
      const sessionsResponse: any = await apiPost('/college-admin/attendance', {
        action: 'get-sessions',
        collegeId,
        subjectGroup: {
          subject: subjectGroup.subject,
          department: subjectGroup.department,
          course: subjectGroup.course,
          semester: subjectGroup.semester,
          section: subjectGroup.section,
        },
      });

      const trainingRows = (await teaching('college_sessions', { collegeId })).filter((row: any) =>
        row.subject_name === subjectGroup.subject && row.department_name === subjectGroup.department &&
        row.program_name === subjectGroup.course && Number(row.semester) === Number(subjectGroup.semester) && row.section === subjectGroup.section &&
        row.faculty_name === subjectGroup.faculty);
      if (trainingRows.length) {
        const rosters = await Promise.all(trainingRows.map((row: any) => teaching('session_roster', { sessionId: row.id })));
        const currentRosterResponse: any = await apiPost('/college-admin/attendance', {
          action: 'get-subject-learners',
          collegeId,
          department: subjectGroup.department,
          course: subjectGroup.course,
          semester: subjectGroup.semester,
          section: subjectGroup.section,
          program_id: trainingRows[0].program_id,
          session_id: trainingRows[0].id,
        });
        const trainingSessions = trainingRows.map((row: any) => ({
          id: row.id, date: row.date, startTime: row.start_time, endTime: row.end_time,
          subject: row.subject_name, faculty: row.faculty_name, department: row.department_name,
          course: row.program_name, program_id: row.program_id, semester: row.semester, section: row.section,
          specializations: row.specializations || [],
          combinedGroupId: row.combined_group_id || undefined,
          combinedSpecializations: row.combined_group_id
            ? [...new Set(trainingRows.filter((peer: any) => peer.combined_group_id === row.combined_group_id)
              .flatMap((peer: any) => peer.specializations || []))]
            : [],
          totallearners: row.total_learners, presentCount: row.present_count, absentCount: row.absent_count,
          lateCount: row.late_count, excusedCount: row.excused_count, attendancePercentage: row.attendance_percentage,
          status: row.status, instructorSource: 'platform_staff',
        }));
        const scopedLearners = currentRosterResponse.data?.learners || [];
        const scopedRecords = rosters.flatMap((roster: any, index: number) => roster.learners.map((learner: any) => ({
          id: `${trainingRows[index].id}-${learner.learner_id}`, sessionId: trainingRows[index].id,
          learnerId: learner.learner_id, learnerName: learner.learner_name, rollNumber: learner.roll_number,
          department: trainingRows[index].department_name, course: trainingRows[index].program_name,
          semester: trainingRows[index].semester, section: trainingRows[index].section, date: trainingRows[index].date,
          status: learner.status || 'not-marked', subject: trainingRows[index].subject_name, facultyId: '', facultyName: trainingRows[index].faculty_name,
        })));
        setSelectedSubjectGroup({ ...subjectGroup, sessions: [...trainingSessions, ...(sessionsResponse.data?.sessions || [])], totalSessions: trainingSessions.length + (sessionsResponse.data?.sessions?.length || 0) });
        setLearners(Array.from(new Map(scopedLearners.map((learner: any) => [learner.id, learner])).values()) as any[]);
        setAttendanceRecords(scopedRecords);
        setShowDetailsModal(true);
        return;
      }
      if (!sessionsResponse.data?.sessions) {
        toast.error('Error loading session details');
        return;
      }
      if (sessionsResponse.data.sessions.length === 0) {
        await fetchSubjectGroups();
        toast.error('This attendance session was removed. The subject list has been refreshed.');
        return;
      }

      // Fetch learners for this subject group — pass the session's exact
      // program_id so duplicate program names can never misroute the roster.
      // With no sessions there is nothing to resolve: skip the lookup so a
      // name-only fallback (and its ambiguity error) can never fire.
      const sessionsForLearners = sessionsResponse.data.sessions || [];
      let learnersForGroup: any[] = [];
      if (sessionsForLearners.length > 0) {
        const exactProgramId = sessionsForLearners.map((s: any) => s.program_id).find((id: any) => !!id) || null;
        const learnersResponse: any = await apiPost('/college-admin/attendance', {
          action: 'get-subject-learners',
          collegeId,
          department: subjectGroup.department,
          course: subjectGroup.course,
          semester: subjectGroup.semester,
          section: subjectGroup.section,
          program_id: exactProgramId,
          session_id: sessionsForLearners[0].id,
        });
        learnersForGroup = learnersResponse.data?.learners || [];
      }

      const updatedSubjectGroup = {
        ...subjectGroup,
        sessions: sessionsResponse.data.sessions,
      };

      setSelectedSubjectGroup(updatedSubjectGroup);
      setLearners(learnersForGroup);

      await fetchAttendanceRecords(subjectGroup.subject);

      setShowDetailsModal(true);
    } catch (err: any) {
      logger.error('Error in handleViewDetails:', err as Error);
      toast.error(err?.message || 'Error loading details');
    }
  };

  const handleEdit = (subjectGroup: SubjectGroup) => {
    logger.info("Edit subject group:", { value: subjectGroup });
    // Implement edit logic
  };

  const handleDelete = async (subjectGroup: SubjectGroup) => {
    if (confirm(`Are you sure you want to delete all ${subjectGroup.totalSessions} sessions for ${subjectGroup.subject}?`)) {
      try {
        await apiPost('/college-admin/attendance', {
          action: 'delete-sessions',
          collegeId,
          subjectGroup: {
            subject: subjectGroup.subject,
            department: subjectGroup.department,
            course: subjectGroup.course,
            semester: subjectGroup.semester,
            section: subjectGroup.section,
          },
        });

        toast.success('Sessions deleted successfully!');
        fetchSubjectGroups();
      } catch (err: any) {
        toast.error(`Error deleting sessions: ${err.message}`);
      }
    }
  };

  // Export functions
  const exportToCSV = (data: any[], filename: string) => {
    if (data.length === 0) return;

    const headers = Object.keys(data[0]);
    const csvContent = [
      headers.join(','),
      ...data.map(row => headers.map(header => `"${row[header] || ''}"`).join(','))
    ].join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    link.setAttribute('href', url);
    link.setAttribute('download', filename);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleExportSession = (session: AttendanceSession, records: AttendanceRecord[]) => {
    const exportData = records.map(record => ({
      'Roll Number': record.rollNumber,
      'Learner Name': record.learnerName,
      'Status': record.status,
      'Time In': record.timeIn || '',
      'Time Out': record.timeOut || '',
      'Remarks': record.remarks || '',
      'Date': record.date,
      'Subject': record.subject,
      'Faculty': record.facultyName,
    }));

    exportToCSV(exportData, `${session.subject}_${formatDate(session.date).replace(/\//g, '-')}_attendance.csv`);
  };

  const handleExportMonthly = (session: AttendanceSession, learners: ProfileLearner[], allRecords: AttendanceRecord[]) => {
    // Since ProfileLearner doesn't have the same structure as AttendanceLearner,
    // we'll create a simplified export with available data
    const exportData = learners.map(learner => {
      const learnerRecords = allRecords.filter(r => r.learnerId === learner.id && r.subject === session.subject);
      const stats = {
        present: learnerRecords.filter((r) => r.status === "present").length,
        absent: learnerRecords.filter((r) => r.status === "absent").length,
        late: learnerRecords.filter((r) => r.status === "late").length,
        excused: learnerRecords.filter((r) => r.status === "excused").length,
        total: learnerRecords.length,
        percentage: learnerRecords.length > 0 ? ((learnerRecords.filter((r) => r.status === "present" || r.status === "late" || r.status === "excused").length / learnerRecords.length) * 100).toFixed(1) : "0",
      };

      return {
        'Learner ID': learner.id,
        'Learner Name': learner.name,
        'Present': stats.present,
        'Absent': stats.absent,
        'Late': stats.late,
        'Excused': stats.excused,
        'Total Days': stats.total,
        'Attendance Percentage': `${stats.percentage}%`,
      };
    });

    exportToCSV(exportData, `${session.subject}_monthly_summary.csv`);
  };

  const handleExportlearnerHistory = (learner: AttendanceLearner, session: AttendanceSession, allRecords: AttendanceRecord[]) => {
    const learnerHistory = allRecords.filter((record) => record.learnerId === learner.id && record.subject === session.subject);

    const exportData = learnerHistory.map(record => ({
      'Date': record.date,
      'Status': record.status,
      'Time In': record.timeIn || '',
      'Time Out': record.timeOut || '',
      'Remarks': record.remarks || '',
      'Subject': record.subject,
      'Faculty': record.facultyName,
    }));

    exportToCSV(exportData, `${learner.name}_${learner.id}_attendance_history.csv`);
  };

  const handleExportOverview = () => {
    if (!subjectGroups || subjectGroups.length === 0) {
      toast.error('No attendance data available to export');
      return;
    }

    const exportData = subjectGroups.map(group => ({
      'Subject': group.subject,
      'Faculty': group.faculty,
      'Department': group.department,
      'Course': group.course,
      'Semester': group.semester,
      'Section': group.section,
      'Total Sessions': group.totalSessions,
      'Average Attendance': `${Number(group.avgAttendancePercentage || 0).toFixed(1)}%`,
      'Total Learners': group.totallearners || 0,
      'Total Present': group.totalPresentCount || 0,
      'Total Absent': group.totalAbsentCount || 0,
      'Total Late': group.totalLateCount || 0,
      'Total Excused': group.totalExcusedCount || 0,
      'Date Range': group.dateRange
        ? `${formatDate(group.dateRange.first)} - ${formatDate(group.dateRange.last)}`
        : '',
      'Status': group.latestStatus ? group.latestStatus.charAt(0).toUpperCase() + group.latestStatus.slice(1) : '',
    }));

    const dateStr = new Date().toISOString().split('T')[0];
    exportToCSV(exportData, `college_attendance_summary_${dateStr}.csv`);
    toast.success('Attendance summary exported successfully');
  };

  // Add session handlers
  const handleFormChange = async (field: string, value: any) => {
    setSessionFormData(prev => ({
      ...prev,
      [field]: value,
      ...(field === 'department' ? { course: '', semester: '', section: '' } : field === 'course' ? { semester: '', section: '' } : field === 'semester' ? { section: '' } : {}),
      ...(["department", "course", "semester", "section", "date"].includes(field) ? { subject: "", faculty: "" } : field === "subject" ? { faculty: "", startTime: "", endTime: "" } : field === "faculty" ? { startTime: "", endTime: "" } : {}),
    }));

    // Auto-update total learners when class details change
    if (field === 'department' || field === 'course' || field === 'semester' || field === 'section') {
      const department = field === 'department' ? value : sessionFormData.department;
      const course = field === 'course' ? value : sessionFormData.course;
      const semester = field === 'semester' ? value : sessionFormData.semester;
      const section = field === 'section' ? value : sessionFormData.section;

      if (department && course && semester && section) {
        const learnerCount = await fetchlearnerCount(department, course, semester, section);
        setSessionFormData(prev => ({
          ...prev,
          totallearners: learnerCount,
        }));
      }
    }
  };

  const handleCreateSession = async (startAttendance = false) => {
    if (savingSession) return;
    // Basic validation
    if (!sessionFormData.department || !sessionFormData.course || !sessionFormData.semester ||
      !sessionFormData.section || !sessionFormData.subject || !sessionFormData.faculty ||
      !sessionFormData.date || !sessionFormData.startTime || !sessionFormData.endTime) {
      toast.error("Please fill in all required fields.");
      return;
    }

    // Date and time validation: any date/time allowed (backfill supported).
    // Only end-after-start is enforced below.
    // Check if end time is after start time
    if (sessionFormData.startTime && sessionFormData.endTime) {
      const start = new Date(`2000-01-01T${sessionFormData.startTime}`);
      const end = new Date(`2000-01-01T${sessionFormData.endTime}`);
      if (end <= start) {
        toast.error("End time must be after start time.");
        return;
      }
    }

    setSessionCreationError('');
    setSavingSession(true);
    try {
      // The dev worker can stall under load with no response at all — cap
      // the wait so a hung request can never wedge the Create buttons again.
      const withCreateTimeout = <T,>(promise: Promise<T>): Promise<T> =>
        Promise.race([
          promise,
          new Promise<T>((_, reject) =>
            setTimeout(() => reject(new Error('The server took too long to respond — please retry.')), 30000)
          ),
        ]);
      if (sessionFormData.subject.startsWith('training:')) {
        const candidate = trainingCandidates.find(x => x.mapping_id === sessionFormData.faculty);
        if (!candidate) throw new Error('Refresh the class/date selection and choose a mapped trainer.');
        const scheduled = await withCreateTimeout(teaching('college_sessions', { collegeId }));
        const conflict = scheduled.find((item: any) => item.organization_staff_id === candidate.staff_id && item.date === sessionFormData.date && item.status !== 'cancelled' && item.start_time.slice(0, 5) < sessionFormData.endTime && item.end_time.slice(0, 5) > sessionFormData.startTime);
        if (conflict) throw new Error(`${candidate.staff_name} is already booked for ${conflict.subject_name} from ${conflict.start_time.slice(0, 5)} to ${conflict.end_time.slice(0, 5)} on ${conflict.date}. Choose another time or trainer.`);
        const created = await withCreateTimeout(teaching('create_session', { mappingId: candidate.mapping_id, mappingVersion: candidate.assignment_version, courseId: candidate.course_id, date: sessionFormData.date, startTime: sessionFormData.startTime, endTime: sessionFormData.endTime, requestId: sessionRequestId.current, room: sessionFormData.roomNumber, remarks: sessionFormData.remarks }));
        sessionRequestId.current = crypto.randomUUID(); setShowAddSessionModal(false); fetchSubjectGroups();
        toast.success(startAttendance ? 'Session created. Mark learner attendance from its subject card.' : 'Training session created.'); return;
      }
      // Look up faculty member via backend
      const facultyResponse: any = await apiPost('/college-admin/attendance', {
        action: 'get-faculty',
        facultyId: sessionFormData.faculty,
      });

      const facultyInfo = facultyResponse.data?.faculty;
      if (!facultyInfo) {
        toast.error("Unable to find faculty member. Please try again.");
        return;
      }

      const facultyCollegeId = facultyInfo.collegeId;
      const facultyName = facultyInfo.fullName;

      // Get the actual names from the selected IDs
      const departmentName = departmentsData.find(d => d.id === sessionFormData.department)?.name || sessionFormData.department;
      const selectedProgram = programsData.find(p => p.id === sessionFormData.course);
      const programName = selectedProgram?.name || sessionFormData.course;
      const subjectData = coursesData.find(c => c.id === sessionFormData.subject);
      const subjectName = subjectData ? `${subjectData.course_code} - ${subjectData.course_name}` : sessionFormData.subject;

      logger.info('Creating session with CORRECT logic:', {
        value: {
          facultyId: sessionFormData.faculty,
          facultyName,
          collegeId: facultyCollegeId,
          departmentName,
          programName,
          subjectName,
        }
      });

      await apiPost('/college-admin/attendance', {
        action: 'create-session',
        sessionData: sessionFormData,
        departmentName,
        programName,
        program_id: selectedProgram?.id || sessionFormData.course,
        programCode: selectedProgram?.code || null,
        subjectName,
        facultyName,
        collegeId: facultyCollegeId,

      });

      toast.success('Session created successfully!');

      fetchSubjectGroups();
      setShowAddSessionModal(false);

      setSessionFormData({
        department: "",
        course: "",
        semester: "",
        section: "",
        subject: "",
        faculty: "",
        date: "",
        startTime: "",
        endTime: "",
        roomNumber: "",
        remarks: "",
        totallearners: 0,
      });
    } catch (err: any) {
      setSessionCreationError(err.message);
      toast.error(`Error creating session: ${err.message}`);
    } finally { setSavingSession(false); }
  };

  const handleCreateAndStart = async () => {
    await handleCreateSession(true);
  };

  // Chart data - Uses real data from DB, backend guarantees Mon-Sun sequential order
  const attendanceTrendData = {
    series: [
      {
        name: "Attendance %",
        data: weeklyTrend.length === 7 ? weeklyTrend.map(d => d.avgAttendance) : [0, 0, 0, 0, 0, 0, 0],
      },
    ],
    options: {
      chart: { type: "area" as const, toolbar: { show: false }, height: 300 },
      stroke: { curve: "smooth" as const, width: 3 },
      fill: {
        type: "gradient",
        gradient: { shadeIntensity: 1, opacityFrom: 0.4, opacityTo: 0.1 },
      },
      colors: ["#4f46e5"],
      dataLabels: { enabled: false },
      xaxis: {
        categories: weeklyTrend.length === 7 ? weeklyTrend.map(d => d.dayName || 'N/A') : ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
        labels: { style: { colors: "#6b7280" } },
      },
      yaxis: {
        min: 0,
        max: 100,
        labels: { style: { colors: "#6b7280" } },
      },
      tooltip: { theme: "light" },
    },
  };

  const departmentComparisonData = useMemo(() => {
    const departments = departmentStats.map(d => d.department);
    const attendanceValues = departmentStats.map(d => d.avgAttendance);

    return {
      series: [
        {
          name: "Attendance %",
          data: attendanceValues.length > 0 ? attendanceValues : [0],
        },
      ],
      options: {
        chart: { type: "bar" as const, toolbar: { show: false } },
        plotOptions: { bar: { horizontal: true, borderRadius: 8 } },
        colors: ["#4f46e5"],
        dataLabels: { enabled: false },
        xaxis: {
          categories: departments.length > 0 ? departments : ['No Data'],
          labels: { style: { colors: "#6b7280" } },
        },
        yaxis: { labels: { style: { colors: "#6b7280" } } },
        grid: { borderColor: "#f1f5f9" },
        tooltip: { theme: "light" },
      },
    };
  }, [departmentStats]);

  const totalFilters =
    filters.departments.length +
    filters.courses.length +
    filters.semesters.length +
    filters.sections.length +
    filters.statuses.length +
    filters.faculty.length +
    (dateRange.from ? 1 : 0) +
    (dateRange.to ? 1 : 0);

  return (
    <div className="flex flex-col min-h-screen bg-gray-50">
      {/* Header */}
      <div className="p-4 sm:p-6 lg:p-8 mb-2">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold text-gray-900 flex items-center gap-3">
              <ClipboardDocumentCheckIcon className="h-8 w-8 text-indigo-600" />
              Attendance Tracking
            </h1>
            <p className="text-sm sm:text-base mt-2 text-gray-600">
              Monitor and manage learner attendance across all subjects
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={handleExportOverview}
              className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors"
            >
              <ArrowDownTrayIcon className="h-4 w-4" />
              Export
            </button>
            <button
              type="button"
              onClick={() => setShowBulkImportModal(true)}
              className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-indigo-300 rounded-lg text-sm font-medium text-indigo-700 hover:bg-indigo-50 transition-colors"
            >
              <ArrowUpTrayIcon className="h-4 w-4" />
              Import Attendance
            </button>
            <button
              type="button"
              onClick={() => {
                const today = new Date();
                const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
                setSessionFormData(prev => ({ ...prev, date: prev.date || date }));
                setSessionType('single');
                setShowAddSessionModal(true);
              }}
              className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700 transition-colors"
            >
              <PlusCircleIcon className="h-5 w-5" />
              New Session
            </button>
          </div>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="px-4 sm:px-6 lg:px-8 mb-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <KPICard
            title="Total Sessions"
            value={analytics.totalSessions}
            icon={<CalendarIcon className="h-6 w-6" />}
            color="blue"
            change={12.5}
            changeLabel="vs last week"
          />
          <KPICard
            title="Average Attendance"
            value={`${analytics.avgAttendance}%`}
            icon={<CheckCircleIcon className="h-6 w-6" />}
            color="green"
            change={3.2}
            changeLabel="vs last week"
          />
          <KPICard
            title="Total Learners"
            value={analytics.totallearners}
            icon={<UserGroupIcon className="h-6 w-6" />}
            color="purple"
          />
          {SHOW_ATTENDANCE_THRESHOLD && (
            <KPICard
              title="Low Attendance"
              value={analytics.lowAttendanceSessions}
              icon={<BellAlertIcon className="h-6 w-6" />}
              color="red"
              change={-5.0}
              changeLabel="vs last week"
            />
          )}
        </div>
      </div>

      {/* Charts Section */}
      <div className="px-4 sm:px-6 lg:px-8 mb-6">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white rounded-xl border border-gray-200 p-6 shadow-sm">
            <h3 className="text-lg font-semibold text-gray-900 mb-4 flex items-center gap-2">
              <ChartBarIcon className="h-5 w-5 text-indigo-600" />
              Weekly Attendance Trend
            </h3>
            <ReactApexChart
              options={attendanceTrendData.options}
              series={attendanceTrendData.series}
              type="area"
              height={300}
            />
          </div>
          <div className="bg-white rounded-xl border border-gray-200 p-6 shadow-sm">
            <h3 className="text-lg font-semibold text-gray-900 mb-4 flex items-center gap-2">
              <ChartPieIcon className="h-5 w-5 text-indigo-600" />
              Department-wise Comparison
            </h3>
            <ReactApexChart
              options={departmentComparisonData.options}
              series={departmentComparisonData.series}
              type="bar"
              height={300}
            />
          </div>
        </div>
      </div>

      {/* Desktop Header Bar */}
      <div className="px-4 sm:px-6 lg:px-8 hidden lg:flex items-center p-4 bg-white border-b border-gray-200">
        <div className="w-80 flex-shrink-0 pr-4 text-left">
          <div className="inline-flex items-baseline">
            <h2 className="text-xl font-semibold text-gray-900">
              Subjects
            </h2>
            <span className="ml-2 text-sm text-gray-500">
              ({totalItems} subjects)
            </span>
          </div>
        </div>

        <div className="flex-1 px-4">
          <div className="max-w-xl mx-auto">
            <SearchBar
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder="Search by subject, faculty, department..."
              size="md"
            />
          </div>
        </div>

        <div className="w-80 flex-shrink-0 pl-4 flex items-center justify-end space-x-2">
          <button
            type="button"
            onClick={() => setShowFilters(!showFilters)}
            className="inline-flex items-center px-3 py-2 border border-gray-300 rounded-md text-sm font-medium text-gray-700 bg-white hover:bg-gray-50 relative"
          >
            <FunnelIcon className="h-4 w-4 mr-2" />
            Filters
            {totalFilters > 0 && (
              <span className="ml-1 inline-flex items-center justify-center px-2 py-0.5 text-xs font-bold leading-none text-white bg-indigo-600 rounded-full">
                {totalFilters}
              </span>
            )}
          </button>
          <div className="flex rounded-md shadow-sm">
            <button
              type="button"
              onClick={() => setViewMode("grid")}
              className={`px-3 py-2 text-sm font-medium rounded-l-md border ${viewMode === "grid"
                ? "bg-indigo-50 border-indigo-300 text-indigo-700"
                : "bg-white border-gray-300 text-gray-700 hover:bg-gray-50"
                }`}
            >
              <Squares2X2Icon className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode("table")}
              className={`px-3 py-2 text-sm font-medium rounded-r-md border-t border-r border-b ${viewMode === "table"
                ? "bg-indigo-50 border-indigo-300 text-indigo-700"
                : "bg-white border-gray-300 text-gray-700 hover:bg-gray-50"
                }`}
            >
              <TableCellsIcon className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Mobile Header */}
      <div className="lg:hidden px-4 py-4 bg-white border-b border-gray-200 space-y-4">
        <div className="text-left">
          <h2 className="text-xl font-semibold text-gray-900">Subjects</h2>
          <span className="text-sm text-gray-500">{totalItems} results</span>
        </div>

        <SearchBar
          value={searchQuery}
          onChange={setSearchQuery}
          placeholder="Search subjects..."
          size="md"
        />

        <div className="flex items-center space-x-2">
          <button
            type="button"
            onClick={() => setShowFilters(!showFilters)}
            className="flex-1 inline-flex items-center justify-center px-3 py-2 border border-gray-300 rounded-md text-sm font-medium text-gray-700 bg-white hover:bg-gray-50"
          >
            <FunnelIcon className="h-4 w-4 mr-2" />
            Filters
            {totalFilters > 0 && (
              <span className="ml-1 inline-flex items-center justify-center px-2 py-0.5 text-xs font-bold text-white bg-indigo-600 rounded-full">
                {totalFilters}
              </span>
            )}
          </button>
          <div className="flex rounded-md shadow-sm">
            <button
              type="button"
              onClick={() => setViewMode("grid")}
              className={`px-3 py-2 text-sm font-medium rounded-l-md border ${viewMode === "grid"
                ? "bg-indigo-50 border-indigo-300 text-indigo-700"
                : "bg-white border-gray-300 text-gray-700"
                }`}
            >
              <Squares2X2Icon className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode("table")}
              className={`px-3 py-2 text-sm font-medium rounded-r-md border-t border-r border-b ${viewMode === "table"
                ? "bg-indigo-50 border-indigo-300 text-indigo-700"
                : "bg-white border-gray-300 text-gray-700"
                }`}
            >
              <TableCellsIcon className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex flex-1 overflow-hidden">
        {/* Filter Sidebar */}
        {showFilters && (
          <>
            <div
              className="fixed inset-0 z-40 bg-gray-900/40 lg:hidden"
              onClick={() => setShowFilters(false)}
              aria-hidden="true"
            />
            <div className="fixed inset-y-0 left-0 z-50 w-80 bg-white border-r border-gray-200 overflow-y-auto shadow-xl lg:static lg:z-auto lg:shadow-none">
              <div className="p-4">
                <div className="flex items-center justify-between mb-4">
                  <h2 className="font-medium text-gray-900">Filters</h2>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={handleClearFilters}
                      className="text-sm text-indigo-600 hover:text-indigo-700"
                    >
                      Clear all
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowFilters(false)}
                      className="lg:hidden text-gray-400 hover:text-gray-600"
                    >
                      <XMarkIcon className="h-5 w-5" />
                    </button>
                  </div>
                </div>

                <div className="space-y-0">
                  {/* Date Range */}
                  <FilterSection title="Date Range" defaultOpen>
                    <div className="space-y-3">
                      <div>
                        <label htmlFor="filter-date-from" className="block text-xs font-medium text-gray-700 mb-1">
                          From
                        </label>
                        <input
                          id="filter-date-from"
                          type="date"
                          value={dateRange.from}
                          onChange={(e) =>
                            setDateRange({ ...dateRange, from: e.target.value })
                          }
                          className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                        />
                      </div>
                      <div>
                        <label htmlFor="filter-date-to" className="block text-xs font-medium text-gray-700 mb-1">
                          To
                        </label>
                        <input
                          id="filter-date-to"
                          type="date"
                          value={dateRange.to}
                          onChange={(e) =>
                            setDateRange({ ...dateRange, to: e.target.value })
                          }
                          className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                        />
                      </div>
                    </div>
                  </FilterSection>

                  <FilterSection title="Department">
                    <CheckboxGroup
                      options={departmentOptions}
                      selectedValues={filters.departments}
                      onChange={(values: string[]) =>
                        setFilters(prev => ({ ...prev, departments: values }))
                      }
                    />
                  </FilterSection>

                  <FilterSection title="Course">
                    <CheckboxGroup
                      options={courseOptions}
                      selectedValues={filters.courses}
                      onChange={(values: string[]) =>
                        setFilters(prev => ({ ...prev, courses: values }))
                      }
                    />
                  </FilterSection>

                  <FilterSection title="Semester">
                    <CheckboxGroup
                      options={semesterOptions}
                      selectedValues={filters.semesters}
                      onChange={(values: number[]) =>
                        setFilters(prev => ({ ...prev, semesters: values }))
                      }
                    />
                  </FilterSection>

                  <FilterSection title="Section">
                    <CheckboxGroup
                      options={sectionOptions}
                      selectedValues={filters.sections}
                      onChange={(values: string[]) =>
                        setFilters(prev => ({ ...prev, sections: values }))
                      }
                    />
                  </FilterSection>

                  <FilterSection title="Status">
                    <CheckboxGroup
                      options={statusOptions}
                      selectedValues={filters.statuses}
                      onChange={(values: string[]) =>
                        setFilters(prev => ({ ...prev, statuses: values }))
                      }
                    />
                  </FilterSection>

                  <FilterSection title="Faculty">
                    <CheckboxGroup
                      options={facultyFilterOptions}
                      selectedValues={filters.faculty}
                      onChange={(values: string[]) =>
                        setFilters(prev => ({ ...prev, faculty: values }))
                      }
                    />
                  </FilterSection>
                </div>
              </div>
            </div>
          </>
        )}

        {/* Content Area */}
        <div className="flex-1 flex flex-col overflow-hidden">
          <div className="px-4 sm:px-6 lg:px-8 py-3 bg-gray-50 border-b border-gray-200">
            <p className="text-sm text-gray-700">
              Showing{" "}
              <span className="font-medium">
                {totalItems ? startIndex + 1 : 0}-{Math.min(endIndex, totalItems)}
              </span>{" "}
              of <span className="font-medium">{totalItems}</span> subject
              {totalItems !== 1 ? "s" : ""}
            </p>
          </div>

          <div className="flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8">
            {loading ? (
              <div className="flex items-center justify-center py-12">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600"></div>
                <span className="ml-2 text-gray-600">Loading attendance data...</span>
              </div>
            ) : error ? (
              <div className="text-center py-12">
                <div className="text-red-600 mb-2">Error loading data</div>
                <p className="text-gray-500">{error}</p>
                <button
                  type="button"
                  onClick={() => fetchSubjectGroups()}
                  className="mt-4 px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700"
                >
                  Retry
                </button>
              </div>
            ) : viewMode === "grid" ? (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
                {paginatedSubjectGroups.map((subjectGroup) => (
                  <EnhancedSubjectCard
                    key={`${subjectGroup.subject}-${subjectGroup.faculty}-${subjectGroup.department}-${subjectGroup.course}-${subjectGroup.semester}-${subjectGroup.section}`}
                    subjectGroup={subjectGroup}
                    onView={handleViewDetails}
                    onDelete={handleDelete}
                  />
                ))}
              </div>
            ) : (
              <div className="bg-white shadow-sm rounded-lg border border-gray-200 overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="min-w-full divide-y divide-gray-200">
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                          Subject
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                          Faculty
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                          Department
                        </th>
                        <th className="px-6 py-3 text-center text-xs font-medium text-gray-500 uppercase tracking-wider">
                          Sessions
                        </th>
                        <th className="px-6 py-3 text-center text-xs font-medium text-gray-500 uppercase tracking-wider">
                          Date Range
                        </th>
                        <th className="px-6 py-3 text-center text-xs font-medium text-gray-500 uppercase tracking-wider">
                          Avg Attendance
                        </th>
                        <th className="px-6 py-3 text-center text-xs font-medium text-gray-500 uppercase tracking-wider">
                          Status
                        </th>
                        <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 uppercase tracking-wider">
                          Actions
                        </th>
                      </tr>
                    </thead>
                    <tbody className="bg-white divide-y divide-gray-200">
                      {paginatedSubjectGroups.map((subjectGroup) => (
                        <tr key={`${subjectGroup.subject}-${subjectGroup.faculty}-${subjectGroup.department}-${subjectGroup.course}-${subjectGroup.semester}-${subjectGroup.section}`} className="hover:bg-gray-50">
                          <td className="px-6 py-4 whitespace-nowrap">
                            <div className="text-sm font-medium text-gray-900">
                              {subjectGroup.subject}
                            </div>
                            <div className="text-xs text-gray-500">
                              {subjectGroup.course} - Sem {subjectGroup.semester} ({subjectGroup.section})
                            </div>
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-700">
                            {subjectGroup.faculty}
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-700">
                            {subjectGroup.department}
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap text-center text-sm text-indigo-700 font-medium">
                            {subjectGroup.totalSessions}
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap text-center text-xs text-gray-600">
                            {subjectGroup.totalSessions === 1
                              ? formatDate(subjectGroup.dateRange.first)
                              : `${formatDate(subjectGroup.dateRange.first)} - ${formatDate(subjectGroup.dateRange.last)}`
                            }
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap text-center">
                            <span
                              className={`text-sm font-bold ${!SHOW_ATTENDANCE_THRESHOLD ? "text-gray-900" : subjectGroup.avgAttendancePercentage >= 75
                                ? "text-green-600"
                                : subjectGroup.avgAttendancePercentage >= 50
                                  ? "text-yellow-600"
                                  : "text-red-600"
                                }`}
                            >
                              {subjectGroup.avgAttendancePercentage.toFixed(1)}%
                            </span>
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap text-center">
                            <StatusBadge status={subjectGroup.latestStatus} />
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap text-right text-sm font-medium space-x-3">
                            <button
                              type="button"
                              onClick={() => handleViewDetails(subjectGroup)}
                              className="text-indigo-600 hover:text-indigo-900"
                            >
                              View
                            </button>
                            <button
                              type="button"
                              onClick={() => handleEdit(subjectGroup)}
                              className="text-indigo-600 hover:text-indigo-900"
                            >
                              Edit
                            </button>
                            {/* <button
                              type="button"
                              onClick={() => handleDelete(subjectGroup)}
                              className="text-red-600 hover:text-red-900"
                            >
                              Delete
                            </button> */}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {paginatedSubjectGroups.length === 0 && (
              <div className="text-center py-12">
                <ClipboardDocumentListIcon className="mx-auto h-12 w-12 text-gray-400" />
                <h3 className="mt-2 text-sm font-medium text-gray-900">
                  No subjects found
                </h3>
                <p className="mt-1 text-sm text-gray-500">
                  Try adjusting your search or filter criteria
                </p>
              </div>
            )}
          </div>

          {totalPages > 1 && (
            <div className="flex-shrink-0 border-t border-gray-200 bg-white py-4">
              <Pagination>
                <PaginationContent className="flex flex-wrap items-center justify-center gap-2">
                  <PaginationItem>
                    <PaginationPrevious
                      href="#"
                      onClick={(e) => { e.preventDefault(); if (currentPage > 1) handlePageChange(currentPage - 1); }}
                      className={`w-auto px-3 ${currentPage === 1 ? 'pointer-events-none opacity-50' : 'cursor-pointer'}`}
                    />
                  </PaginationItem>

                  {getPageNumbers().map((pageNum, index) => (
                    <PaginationItem key={index}>
                      {pageNum === '...' ? (
                        <PaginationEllipsis />
                      ) : (
                        <PaginationLink
                          href="#"
                          onClick={(e) => { e.preventDefault(); handlePageChange(pageNum as number); }}
                          isActive={currentPage === pageNum}
                          className="cursor-pointer"
                        >
                          {pageNum}
                        </PaginationLink>
                      )}
                    </PaginationItem>
                  ))}

                  <PaginationItem>
                    <PaginationNext
                      href="#"
                      onClick={(e) => { e.preventDefault(); if (currentPage < totalPages) handlePageChange(currentPage + 1); }}
                      className={`w-auto px-3 ${currentPage === totalPages ? 'pointer-events-none opacity-50' : 'cursor-pointer'}`}
                    />
                  </PaginationItem>
                </PaginationContent>
              </Pagination>
            </div>
          )}
        </div>
      </div>

      {/* Attendance Details Modal - Now receives subject group */}
      <AttendanceDetailsModal
        isOpen={showDetailsModal}
        onClose={() => setShowDetailsModal(false)}
        subjectGroup={selectedSubjectGroup}
        records={attendanceRecords.filter(
          (r) => r.subject === selectedSubjectGroup?.subject
        )}
        learners={learners}
        allRecords={attendanceRecords}
        onViewlearnerHistory={(learner) => {
          // Convert ProfileLearner to AttendanceLearner
          const attendanceLearner: AttendanceLearner = {
            id: learner.id,
            rollNumber: learner.registration_number || learner.id,
            name: learner.name || 'Unknown',
            department: learner.branch_field || 'Unknown',
            course: learner.branch_field || 'Unknown',
            semester: learner.semester || 1,
            section: learner.section || 'A',
            email: learner.email,
          };
          setSelectedLearner(attendanceLearner);
          setShowlearnerHistoryModal(true);
        }}
        onExportSession={handleExportSession}
        onExportMonthly={handleExportMonthly}
      />

      {/* Learner History Modal */}
      <LearnerHistoryModal
        isOpen={showlearnerHistoryModal}
        onClose={() => setShowlearnerHistoryModal(false)}
        learner={selectedLearner}
        allRecords={attendanceRecords}
        session={selectedSubjectGroup?.sessions[0] || null}
        onExportHistory={handleExportlearnerHistory}
      />

      {/* Add Attendance Session Modal */}
      <AddAttendanceSessionModal
        isOpen={showAddSessionModal}
        onClose={() => setShowAddSessionModal(false)}
        onCreateSession={() => handleCreateSession()}
        onCreateAndStart={handleCreateAndStart}
        sessionType={sessionType}
        onSessionTypeChange={setSessionType}
        combinedForm={
          <CombinedClassSessionForm
            collegeId={collegeId}
            onClose={() => setShowAddSessionModal(false)}
            onCreated={result => {
              toast.success(`Combined session created for ${result.sessions.length} classes (${combinedStudentTotal(result.sessions)} students).`);
              fetchSubjectGroups();
            }}
          />
        }
        formData={sessionFormData}
        schedule={{
          fixedDate: fixedTrainingDate, minDate: selectedTrainingMapping?.start_date,
          maxDate: selectedTrainingMapping?.end_date, slots: mappedTimeSlots
        }}
        onFormChange={handleFormChange}
        departments={departmentsData.map(dept => ({ value: dept.id, label: dept.name }))}
        courses={programsData.map(prog => ({ value: prog.id, label: formatProgramLabel(prog.name, prog) }))}
        semesters={semestersData.map(sem => ({ value: sem.toString(), label: `Semester ${sem}` }))}
        sections={Array.from(new Map([...sectionOptions, ...trainingSections.map(x => ({ value: x.section, label: `Section ${x.section}`, count: 0 }))].map(x => [x.value, x])).values())}
        trainingSections={trainingSections.filter(x => x.section === sessionFormData.section)}
        trainingSectionId={trainingSectionId}
        onTrainingSectionChange={id => { setTrainingSectionId(id); setSessionFormData(prev => ({ ...prev, subject: '', faculty: '' })); }}
        trainingError={trainingError}
        creationError={sessionCreationError}
        saving={savingSession}
        subjectsLoading={academicSubjectsLoading || trainingSectionsLoading || trainingCoursesLoading}
        trainingSubjects={Array.from(new Map(trainingCourses.map(x => [x.course_id, { value: `training:${x.course_id}`, label: x.title }])).values())}
        subjects={coursesData.map(course => ({
          value: course.id,
          label: course.course_code ? `${course.course_code} - ${course.course_name}` : course.course_name,
          source: course.source || 'college_course',
        }))}
        faculty={sessionFormData.subject.startsWith("training:") ? trainingCandidates.map(x => ({ value: x.mapping_id, label: x.staff_name })) : collegeLecturers}
        learners={[]}
      />

      {/* Bulk Import Attendance Modal */}
      <AttendanceBulkImportModal
        isOpen={showBulkImportModal}
        onClose={() => setShowBulkImportModal(false)}
        onSuccess={handleBulkImportSuccess}
        collegeId={collegeId}
      />
    </div>
  );
};

export default AttendanceTracking;
