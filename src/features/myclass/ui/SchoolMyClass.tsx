import { useLocation } from 'react-router-dom';
import { useAuthStore } from '@/shared/model/authStore';
import React, { useState, useMemo, useEffect } from 'react';
import { Loader2, AlertCircle } from 'lucide-react';

import { useLearnerDataByEmail } from '@/entities/learner';


import { useClassInfo } from '../model/useClassInfo';
import { useOverviewData } from '../model/useOverviewData';
import { useAssignmentsData } from '../model/useAssignmentsData';
import { useTimetableData } from '../model/useTimetableData';
import { useClassmatesData } from '../model/useClassmatesData';
import { useOptimizedCoCurricularsData } from '../model/useOptimizedCoCurricularsData';
import { useOptimizedExamsData } from '../model/useOptimizedExamsData';
import { useNotification } from '../model/useNotification';
import { useAssignmentActions } from '../model/useAssignmentActions';
import { parseAsLocalDate, isOverdue } from '../lib/dateHelpers';
import { getStatusBadge } from '../lib/assignmentHelpers';
import SchoolClassHeader from './SchoolClassHeader';
// Import shared components
import { NotificationModal } from '@/shared/ui';
import OverviewTab, { TimetableSlot } from './tabs/OverviewTab';
import ClassmatesTab from './tabs/ClassmatesTab';
import AssignmentsTab from './tabs/AssignmentsTab';
import SchoolTimetableView from './tabs/TimetableViewTab';
import SchoolCoCurricularsTab from './tabs/CoCurricularsTab';
import SchoolExamsTab from './tabs/ExamsTab';
import SchoolResultsTab from './tabs/ResultsTab';
import SchoolCoursesSkeleton from './tabs/SchoolCoursesSkeleton';
import TabNavigation from './modals/TabNavigation';
import AssignmentUploadModal from './modals/AssignmentUploadModal';
import AssignmentDetailsModal from './modals/AssignmentDetailsModal';

import { useUser } from '@/shared/model/authStore';
// Skeleton Loaders

import {
  SkeletonStyles,
  OverviewSkeletonLoader,
  AssignmentsSkeletonLoader,
  TimetableSkeletonLoader,
  ClassmatesSkeletonLoader,
  CoCurricularsSkeletonLoader,
  LibrarySkeletonLoader
} from './modals/SkeletonLoaders';




type TabType = 'overview' | 'courses' | 'assignments' | 'timetable' | 'classmates' | 'curriculars' | 'exams' | 'results' | 'library' | 'online-session' | 'attendance' | 'leave';
type TimetableViewType = 'week' | 'day';
const SchoolCoursesTab = React.lazy(() => import('./tabs/SchoolCoursesTab'));
const MyBooksTab = React.lazy(() => import('./tabs/MyBooksTab'));
const AttendanceLeaveTab = React.lazy(() => import('./tabs/AttendanceLeaveTab'));
const AttendanceHistoryTab = React.lazy(() => import('./tabs/AttendanceHistoryTab'));
const ConnectSessionsPanel = React.lazy(() =>
  import('@/features/connect/ui/ConnectSessionsPanel').then((m) => ({ default: m.ConnectSessionsPanel }))
);

/**
 * SchoolMyClass - Optimized Main Container Component
 * 
 * Performance Optimizations:
 * - Lazy loading: Data fetches only when tabs are visited
 * - N+1 query elimination: Single query for club member counts
 * - Reduced initial load: Only Overview tab data loads upfront
 * - Network request reduction: From 12+N to 6 requests on initial load
 */
interface SchoolMyClassProps {
  // Whether the learner has an actual class (school_class_id) assigned.
  // Defaults to true so an existing caller that omits it keeps today's
  // behavior (all tabs enabled) rather than being newly gated.
  hasClassAssigned?: boolean;
}

const SchoolMyClass: React.FC<SchoolMyClassProps> = ({ hasClassAssigned = true }) => {
  const user = useUser();
  const userEmail = (useAuthStore.getState().user?.email || localStorage.getItem("userEmail")) || user?.email;
  const { learnerData, loading: authLoading } = useLearnerDataByEmail(userEmail) as { learnerData: any; loading: boolean };
  const learnerId = learnerData?.id;

  // UI State
  const { search, key: locationKey } = useLocation();
  const [activeTab, setActiveTab] = useState<TabType>(() => { const tab = new URLSearchParams(search).get('tab'); return tab === 'exams' || tab === 'results' || tab === 'attendance' || tab === 'leave' ? tab : 'overview'; });
  useEffect(() => {
    const tab = new URLSearchParams(search).get('tab');
    if (tab === 'exams' || tab === 'results' || tab === 'attendance' || tab === 'leave') setActiveTab(tab);
  }, [search, locationKey]);
  const [timetableView, setTimetableView] = useState<TimetableViewType>('week');
  const [selectedDay, setSelectedDay] = useState<number>(new Date().getDay() || 1);
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 5;

  // Modal State
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [selectedAssignment, setSelectedAssignment] = useState<any>(null);
  const [showDetailsModal, setShowDetailsModal] = useState(false);
  const [assignmentDetails, setAssignmentDetails] = useState<any>(null);
  const [loadingDetails, setLoadingDetails] = useState(false);

  // Track which tabs have been loaded
  const [loadedTabs, setLoadedTabs] = useState<Set<TabType>>(new Set(['overview']));

  // Always load: Class info (needed for header)
  const { classInfo, loading: classInfoLoading } = useClassInfo(learnerId, authLoading);
  const classId = classInfo?.id;
  // Tabs that need a class assignment to mean anything (timetable, classmates, exams/results use classId).
  // Assignments is NOT included: learner_assignments is keyed purely by learner_id (an educator can assign
  // work directly to a learner via handleAssignToLearners, independent of class membership), so it stays
  // available even without a class.
  const classDependentTabs: TabType[] = ['overview', 'timetable', 'classmates', 'exams', 'results'];

  // Overview data (loads on mount)
  const overviewHook = useOverviewData(classId, learnerId);

  // Lazy-loaded data hooks (only fetch when tabs are clicked)
  const assignmentsHook = useAssignmentsData(learnerId);
  const timetableHook = useTimetableData(classId);
  const classmatesHook = useClassmatesData(classId, learnerId);
  const coCurricularsHook = useOptimizedCoCurricularsData(userEmail || null);
  const examsHook = useOptimizedExamsData(learnerId);

  const { showNotification, notification, showNotificationModal, hideNotification } = useNotification();

  const {
    isUploading,
    uploadProgress,
    canSubmitAssignment,
    handleStatusChange,
    handleUploadSubmit,
    loadAssignmentDetails
  } = useAssignmentActions({
    learnerId,
    onAssignmentsUpdate: () => {},
    onStatsRefresh: assignmentsHook.refetchAssignments,
    onNotification: showNotificationModal
  });

  // Load overview data on mount
  useEffect(() => {
    if (classId && learnerId) {
      overviewHook.fetchData();
      // Also load assignments on overview so Upcoming Assignments is populated immediately
      assignmentsHook.fetchData();
      setLoadedTabs(prev => new Set(prev).add('assignments'));
    }
  }, [classId, learnerId]);

  // A learner with no class assignment can only ever see the Co-Curriculars
  // tab (clubs/competitions/achievements/certificates aren't class-dependent)
  // — once class info resolves, default them there instead of a dead "Overview".
  useEffect(() => {
    if (!classInfoLoading && !hasClassAssigned) {
      setActiveTab('curriculars');
    }
  }, [classInfoLoading, hasClassAssigned]);

  // Lazy load data when tab becomes active
  useEffect(() => {
    if (activeTab === 'assignments' && !loadedTabs.has('assignments')) {
      assignmentsHook.fetchData();
      setLoadedTabs(prev => new Set(prev).add('assignments'));
    } else if (activeTab === 'timetable' && !loadedTabs.has('timetable')) {
      timetableHook.fetchData();
      setLoadedTabs(prev => new Set(prev).add('timetable'));
    } else if (activeTab === 'classmates' && !loadedTabs.has('classmates')) {
      classmatesHook.fetchData();
      setLoadedTabs(prev => new Set(prev).add('classmates'));
    } else if (activeTab === 'curriculars' && !loadedTabs.has('curriculars')) {
      coCurricularsHook.fetchData();
      setLoadedTabs(prev => new Set(prev).add('curriculars'));
    } else if ((activeTab === 'exams' || activeTab === 'results') && learnerId && !loadedTabs.has('exams')) {
      examsHook.fetchData();
      setLoadedTabs(prev => new Set(prev).add('exams'));
    }
  }, [activeTab, loadedTabs, classId, learnerId]);

  // Reset pagination when switching tabs
  useEffect(() => {
    if (activeTab === 'assignments') {
      setCurrentPage(1);
    }
  }, [activeTab]);

  // Computed Values

  // Filter assignments by available_from — same logic as CollegeMyClass
  const visibleAssignments = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return assignmentsHook.assignments.filter(a => {
      if (!a.available_from) return true;
      const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(a.available_from);
      const availableDate = match
        ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
        : new Date(a.available_from);
      if (Number.isNaN(availableDate.getTime())) return true;
      availableDate.setHours(0, 0, 0, 0);
      return availableDate <= today;
    });
  }, [assignmentsHook.assignments]);

  const upcomingAssignments = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    return visibleAssignments
      .filter(a => {
        if (a.status === 'graded') return false;
        const dueDay = parseAsLocalDate(a.due_date);
        dueDay.setHours(0, 0, 0, 0);
        return dueDay.getTime() >= today.getTime();
      })
      .sort((a, b) => {
        const dueDayA = parseAsLocalDate(a.due_date);
        const dueDayB = parseAsLocalDate(b.due_date);
        return dueDayA.getTime() - dueDayB.getTime();
      })
      .slice(0, 5);
  }, [visibleAssignments]);

  const paginatedAssignments = useMemo(() => {
    const startIndex = (currentPage - 1) * itemsPerPage;
    return visibleAssignments.slice(startIndex, startIndex + itemsPerPage);
  }, [visibleAssignments, currentPage]);

  const totalPages = Math.ceil(visibleAssignments.length / itemsPerPage);

  // Event Handlers
  const handleUploadClick = (assignment: any) => {
    setSelectedAssignment(assignment);
    setShowUploadModal(true);
  };

  const handleUploadModalSubmit = async (stagedFiles: File[]) => {
    if (!selectedAssignment) return;

    await handleUploadSubmit(selectedAssignment, stagedFiles, () => {
      setShowUploadModal(false);
      setSelectedAssignment(null);
    });
  };

  const handleViewDetails = async (assignment: any) => {
    setLoadingDetails(true);
    setShowDetailsModal(true);

    try {
      const details = await loadAssignmentDetails(assignment.assignment_id);
      setAssignmentDetails(details);
    } catch (error) {
      showNotificationModal('error', 'Load Error', 'Failed to load assignment details');
      setShowDetailsModal(false);
    } finally {
      setLoadingDetails(false);
    }
  };

  const closeDetailsModal = () => {
    setShowDetailsModal(false);
    setAssignmentDetails(null);
  };

  const closeUploadModal = () => {
    if (!isUploading) {
      setShowUploadModal(false);
      setSelectedAssignment(null);
    }
  };

  // Loading State
  if (authLoading || classInfoLoading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-center">
          <Loader2 className="w-12 h-12 text-blue-600 animate-spin mx-auto mb-4" />
          <p className="text-gray-600">Loading your class...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 py-4 sm:py-6 px-4 sm:px-6 lg:px-8">
      <SkeletonStyles />
      <div className="mx-auto w-full max-w-[1800px]">
        {hasClassAssigned ? (
          <SchoolClassHeader classInfo={classInfo} />
        ) : (
          <div className="bg-orange-50 border border-orange-200 rounded-xl p-4 sm:p-6 mb-6 flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-orange-600 flex-shrink-0 mt-0.5" />
            <div>
              <h2 className="text-base font-semibold text-gray-900 mb-1">No class assigned yet</h2>
              <p className="text-sm text-gray-600">
                You haven't been assigned to a class yet — contact your school administrator to complete your enrollment.
                Your clubs, competitions, achievements and certificates are still available below.
              </p>
            </div>
          </div>
        )}

        <TabNavigation
          activeTab={activeTab}
          onTabChange={tab=>{setActiveTab(tab);if((tab==='exams'||tab==='results')&&loadedTabs.has('exams'))void examsHook.fetchData();}}
          disabledTabs={hasClassAssigned ? [] : classDependentTabs}
        />

        <div className={activeTab === 'exams' || activeTab === 'results' ? 'min-w-0' : `bg-white rounded-xl shadow-sm border border-gray-200 ${activeTab === 'courses' ? '' : 'p-4 sm:p-6'}`}>
          {activeTab === 'courses' && (
            <React.Suspense fallback={<SchoolCoursesSkeleton />}><SchoolCoursesTab /></React.Suspense>
          )}
          {activeTab === 'attendance' && (
            <React.Suspense fallback={<OverviewSkeletonLoader />}><AttendanceHistoryTab /></React.Suspense>
          )}
          {activeTab === 'leave' && (
            <React.Suspense fallback={<OverviewSkeletonLoader />}><AttendanceLeaveTab /></React.Suspense>
          )}
          {activeTab === 'library' && (
            <React.Suspense fallback={<LibrarySkeletonLoader />}><MyBooksTab /></React.Suspense>
          )}
          {activeTab === 'online-session' && (
            <React.Suspense fallback={<OverviewSkeletonLoader />}>
              <ConnectSessionsPanel
                title="Online Session"
                subtitle="Join your live classroom meets and webinars"
                readOnly={true}
              />
            </React.Suspense>
          )}
          {hasClassAssigned && activeTab === 'overview' && (
            (overviewHook.loading || assignmentsHook.loading) ? <OverviewSkeletonLoader /> : (
              <OverviewTab
                stats={{
                  total: visibleAssignments.length,
                  todo: visibleAssignments.filter(a => a.status === 'todo').length,
                  inProgress: visibleAssignments.filter(a => a.status === 'in-progress').length,
                  submitted: visibleAssignments.filter(a => a.status === 'submitted').length,
                  graded: visibleAssignments.filter(a => a.status === 'graded').length,
                  averageGrade: (() => {
                    const graded = visibleAssignments.filter(a => a.grade_percentage != null);
                    return graded.length > 0 ? Math.round(graded.reduce((s, a) => s + (a.grade_percentage || 0), 0) / graded.length) : 0;
                  })()
                }}
                upcomingAssignments={upcomingAssignments.map(a => ({
                  id: a.assignment_id || '',
                  title: a.title,
                  course_name: a.course_name,
                  due_date: a.due_date,
                  status: a.status,
                  total_points: a.total_points
                }))}
                todaySchedule={overviewHook.todaySchedule.map((slot): TimetableSlot => ({
                  id: slot.id,
                  period_number: slot.period_number,
                  start_time: slot.start_time,
                  subject_name: slot.subject_name,
                  educator_name: slot.educator_name,
                  room_number: slot.room_number
                }))}
                onViewAllAssignments={() => setActiveTab('assignments')}
                onViewFullTimetable={() => setActiveTab('timetable')}
                additionalInfo={{
                  title: "Class Information",
                  items: [
                    { label: "Class", value: classInfo?.name || 'N/A' },
                    { label: "Grade", value: classInfo?.grade || 'N/A' },
                    { label: "School", value: classInfo?.school_name || 'N/A' },
                    { label: "Classmates", value: `${classmatesHook.classmates.length} learners` }
                  ]
                }}
                loading={overviewHook.loading || assignmentsHook.loading}
              />
            )
          )}

          {activeTab === 'assignments' && (
            !loadedTabs.has('assignments') || assignmentsHook.loading ? <AssignmentsSkeletonLoader /> : (
              <AssignmentsTab
                assignments={visibleAssignments}
                paginatedAssignments={paginatedAssignments}
                currentPage={currentPage}
                totalPages={totalPages}
                itemsPerPage={itemsPerPage}
                loading={assignmentsHook.loading}
                onStatusChange={(assignmentId, learnerAssignmentId, newStatus) => {
                  const assignment = visibleAssignments.find(a => a.assignment_id === assignmentId);
                  if (assignment) {
                    handleStatusChange(assignmentId, learnerAssignmentId, newStatus, assignment);
                  }
                }}
                onUploadClick={handleUploadClick}
                onViewDetails={handleViewDetails}
                onPageChange={setCurrentPage}
                isReadOnly={false}
              />
            )
          )}

          {hasClassAssigned && activeTab === 'timetable' && (
            <div>
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between mb-6">
                <div>
                  <h2 className="text-xl sm:text-2xl font-bold text-gray-900 mb-2">Class Timetable</h2>
                  <p className="text-gray-600">Your weekly class schedule</p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setTimetableView('week')}
                    className={`px-3 sm:px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                      timetableView === 'week'
                        ? 'bg-blue-600 text-white'
                        : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                    }`}
                  >
                    <span className="hidden sm:inline">Week View</span>
                    <span className="sm:hidden">Week</span>
                  </button>
                  <button
                    onClick={() => setTimetableView('day')}
                    className={`px-3 sm:px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                      timetableView === 'day'
                        ? 'bg-blue-600 text-white'
                        : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                    }`}
                  >
                    <span className="hidden sm:inline">Day View</span>
                    <span className="sm:hidden">Day</span>
                  </button>
                </div>
              </div>

              {timetableView === 'day' && (
                <div className="mb-6">
                  <select
                    value={selectedDay}
                    onChange={(e) => setSelectedDay(parseInt(e.target.value))}
                    className="w-full sm:w-auto px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  >
                    <option value={1}>Monday</option>
                    <option value={2}>Tuesday</option>
                    <option value={3}>Wednesday</option>
                    <option value={4}>Thursday</option>
                    <option value={5}>Friday</option>
                    <option value={6}>Saturday</option>
                    <option value={7}>Sunday</option>
                  </select>
                </div>
              )}

              {!loadedTabs.has('timetable') || timetableHook.loading ? <TimetableSkeletonLoader /> : (
                <SchoolTimetableView
                  timetable={timetableHook.timetable}
                  viewType={timetableView}
                  selectedDay={selectedDay}
                  loading={timetableHook.loading}
                />
              )}
            </div>
          )}

          {hasClassAssigned && activeTab === 'classmates' && (
            !loadedTabs.has('classmates') || classmatesHook.loading ? <ClassmatesSkeletonLoader /> : (
              <ClassmatesTab
                classmates={classmatesHook.classmates.map(c => ({
                  id: c.id,
                  name: c.name,
                  email: c.email,
                  profilePicture: c.profilePicture
                }))}
                loading={classmatesHook.loading}
              />
            )
          )}

          {activeTab === 'curriculars' && (
            !loadedTabs.has('curriculars') || coCurricularsHook.loading ? <CoCurricularsSkeletonLoader /> : (
              <SchoolCoCurricularsTab
                clubs={coCurricularsHook.clubs}
                achievements={coCurricularsHook.achievements}
                certificates={coCurricularsHook.certificates}
                upcomingActivities={coCurricularsHook.upcomingActivities}
                loading={coCurricularsHook.loading}
                totalClubs={coCurricularsHook.totalClubs}
                avgAttendance={coCurricularsHook.avgAttendance}
                clubsPage={coCurricularsHook.clubsPage}
                clubsPerPage={coCurricularsHook.clubsPerPage}
                clubsLoading={coCurricularsHook.clubsLoading}
                onClubsPageChange={coCurricularsHook.goToClubsPage}
                competitions={coCurricularsHook.competitions}
                competitionsLoading={coCurricularsHook.competitionsLoading}
              />
            )
          )}

          {hasClassAssigned && activeTab === 'exams' && <SchoolExamsTab
            groupedExams={examsHook.groupedExams}
            loading={!loadedTabs.has('exams') || examsHook.loading}
            onRefresh={()=>void examsHook.fetchData()}
            error={examsHook.error?.message}
          />}

          {hasClassAssigned && activeTab === 'results' && <SchoolResultsTab
            results={examsHook.results}
            loading={!loadedTabs.has('exams') || examsHook.loading}
            onRefresh={()=>void examsHook.fetchData()}
            error={examsHook.error?.message}
          />}
        </div>
      </div>

      {/* Modals */}
      <AssignmentUploadModal
        isOpen={showUploadModal}
        assignment={selectedAssignment}
        isUploading={isUploading}
        uploadProgress={uploadProgress}
        onClose={closeUploadModal}
        onSubmit={handleUploadModalSubmit}
        parseAsLocalDate={parseAsLocalDate}
      />

      <AssignmentDetailsModal
        isOpen={showDetailsModal}
        assignment={assignmentDetails}
        loading={loadingDetails}
        canSubmit={assignmentDetails ? canSubmitAssignment(assignmentDetails) : false}
        isOverdue={assignmentDetails ? isOverdue(assignmentDetails.due_date) : false}
        onClose={closeDetailsModal}
        onUploadClick={() => {
          closeDetailsModal();
          handleUploadClick(assignmentDetails);
        }}
        parseAsLocalDate={parseAsLocalDate}
        getStatusBadge={getStatusBadge}
      />

      <NotificationModal
        isOpen={showNotification}
        onClose={hideNotification}
        type={notification.type}
        title={notification.title}
        message={notification.message}
      />
    </div>
  );
};

export default SchoolMyClass;
