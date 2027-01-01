import { useAuthStore } from '@/shared/model/authStore';
import React, { useState, useEffect } from 'react';
import { Users, Target, FileText, BookOpen, Loader2, AlertCircle, X, Upload, Paperclip, Link as LinkIcon, Library, UserCheck, Video, CalendarDays, CalendarCheck } from 'lucide-react';
import CollegeCoursesTab from './tabs/CollegeCoursesTab';
import { LibrarySkeletonLoader, MentorSkeletonLoader } from './modals/SkeletonLoaders';
import { useSearchParams } from 'react-router-dom';

import { useLearnerDataByEmail } from '@/entities/learner/model/useLearnerDataByEmail';
import { ssoClient } from '@/shared/api/ssoClient';
import { getApiUrl } from '@/shared/api/apiUtils';

// Import shared components
import { CollegeClassHeader } from '@/features/myclass';
import OverviewTab, { AssignmentStats, AdditionalInfo } from '@/features/myclass/ui/tabs/OverviewTab';
import ClassmatesTab, { Classmate } from '@/features/myclass/ui/tabs/ClassmatesTab';
import { AssignmentsTab } from '@/features/myclass';
import LearnerAssignmentFileUpload from '@/entities/learner/ui/LearnerAssignmentFileUpload';
import NotificationModal from '@/shared/ui/NotificationModal';

// Import college-specific services
import {
  getCollegeLearnerClassInfo,
  getCollegeClassmates,
  CollegeClassInfo,
  CollegeClassmate
} from '@/features/college-admin';

// Import college assignment services
import {
  fetchCollegeLearnerAssignments,
  getCollegeLearnerAssignmentStats,
  updateCollegeLearnerAssignmentStatus,
  submitCollegeAssignment,
  CollegeLearnerAssignment,
  CollegeAssignmentStats
} from '@/features/college-admin';

// Import assignment card interface
import { Assignment } from '@/features/myclass';

import { useUser } from '@/shared/model/authStore';
type CollegeTabType = 'overview' | 'courses' | 'classmates' | 'assignments' | 'library' | 'mentor' | 'online-session' | 'attendance' | 'leave';
const MyBooksTab = React.lazy(() => import('./tabs/MyBooksTab'));
const MentorTab = React.lazy(() => import('./tabs/MentorTab'));
const AttendanceLeaveTab = React.lazy(() => import('./tabs/AttendanceLeaveTab'));
const AttendanceHistoryTab = React.lazy(() => import('./tabs/AttendanceHistoryTab'));
const ConnectSessionsPanel = React.lazy(() =>
  import('@/features/connect/ui/ConnectSessionsPanel').then((m) => ({ default: m.ConnectSessionsPanel }))
);

/**
 * CollegeMyClass - College Learner Class Interface
 * 
 * This component handles the college learner class experience including:
 * - Program overview and information
 * - Classmates interaction
 * - Assignments management with full functionality
 */
const CollegeMyClass: React.FC = () => {
  const user = useUser();
  const userEmail = (useAuthStore.getState().user?.email || localStorage.getItem("userEmail")) || user?.email;
  const { learnerData, loading: authLoading } = useLearnerDataByEmail(userEmail);
  const learnerId = learnerData?.id;
  const effectiveLearnerId = (user?.id || (learnerData as any)?.rawData?.user_id || (learnerData as any)?.user_id || learnerId) as string;

  // State management
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get('tab');
  const activeTab: CollegeTabType = ['courses', 'classmates', 'assignments', 'library', 'mentor', 'online-session', 'attendance', 'leave'].includes(requestedTab || '') ? requestedTab as CollegeTabType : 'overview';
  const setActiveTab = (tab: CollegeTabType) => {
    const next = new URLSearchParams(searchParams);
    if (tab === 'overview') next.delete('tab'); else next.set('tab', tab);
    setSearchParams(next, { replace: true });
  };
  const [loading, setLoading] = useState(true);

  // Data state
  const [classInfo, setClassInfo] = useState<CollegeClassInfo | null>(null);
  const [classmates, setClassmates] = useState<CollegeClassmate[]>([]);
  const [assignments, setAssignments] = useState<CollegeLearnerAssignment[]>([]);
  const [assignmentStats, setAssignmentStats] = useState<CollegeAssignmentStats>({
    total: 0,
    todo: 0,
    inProgress: 0,
    submitted: 0,
    graded: 0,
    averageGrade: 0
  });

  // Pagination state
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage] = useState(5);

  // Assignment upload states
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [selectedAssignment, setSelectedAssignment] = useState<Assignment | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [submissionUrl, setSubmissionUrl] = useState('');
  const fileUploadRef = React.useRef<{ getStagedFiles: () => File[]; clearStagedFiles: () => void }>(null);

  // Assignment details states
  const [showDetailsModal, setShowDetailsModal] = useState(false);
  const [assignmentDetails, setAssignmentDetails] = useState<any>(null);
  const [loadingDetails, setLoadingDetails] = useState(false);

  // Modal states
  const [showNotification, setShowNotification] = useState(false);
  const [notification, setNotification] = useState({ type: 'info' as 'info' | 'success' | 'error' | 'warning', title: '', message: '' });

  // Helper function to download/view file with authentication
  const handleFileAccess = async (fileUrl: string, fileName: string, mode: 'view' | 'download' = 'view') => {
    try {
      // Check if it's an external URL (Google Drive, etc.)
      const isExternalUrl = (url: string): boolean => {
        try {
          const parsedUrl = new URL(url);
          return !url.includes('.r2.dev') && 
                 !url.includes('localhost') && 
                 (parsedUrl.hostname !== window.location.hostname);
        } catch {
          return false;
        }
      };

      // If it's an external URL, open directly
      if (isExternalUrl(fileUrl)) {
        window.open(fileUrl, '_blank');
        return;
      }

      // For R2 files, use authenticated proxy
      const STORAGE_API_URL = getApiUrl('storage');
      const encodedUrl = encodeURIComponent(fileUrl);
      const accessUrl = `${STORAGE_API_URL}/document-access?url=${encodedUrl}&mode=inline`;

      // Fetch with authentication using ssoClient
      const response = await ssoClient.fetch(accessUrl);

      if (!response.ok) {
        throw new Error(`Failed to access file: ${response.status}`);
      }

      // Get the blob
      const blob = await response.blob();

      // Create object URL
      const blobUrl = URL.createObjectURL(blob);

      // Open in new tab or download
      if (mode === 'view') {
        window.open(blobUrl, '_blank');
      } else {
        // Trigger download
        const link = document.createElement('a');
        link.href = blobUrl;
        link.download = fileName;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      }

      // Clean up blob URL after a delay
      setTimeout(() => URL.revokeObjectURL(blobUrl), 100);
    } catch (error: any) {
      showNotificationModal('error', 'File Access Error', error?.message || 'Failed to access file. Please try again.');
    }
  };

  // Fetch all data
  useEffect(() => {
    const fetchData = async () => {
      if (authLoading) return;
      if (!learnerId) {
        setLoading(false);
        return;
      }

      try {
        setLoading(true);

        // Fetch class info first
        const classData = await getCollegeLearnerClassInfo(learnerId);
        setClassInfo(classData);

        // Fetch assignments and stats (using effectiveLearnerId or learnerId)
        const targetId = effectiveLearnerId || learnerId;
        const [assignmentsResult, statsResult] = await Promise.all([
          fetchCollegeLearnerAssignments(targetId),
          getCollegeLearnerAssignmentStats(targetId)
        ]);

        if (assignmentsResult.data) {
          setAssignments(assignmentsResult.data);
        }

        if (statsResult.data) {
          setAssignmentStats(statsResult.data);
        }

        if (classData?.program_id) {
          // Fetch classmates
          const classmatesData = await getCollegeClassmates(
            classData.program_id,
            classData.semester,
            classData.program_section_id,
            learnerId
          );
          setClassmates(classmatesData);
        }
      } catch (error) {
        // Silent fail - error will be handled by UI state
      } finally {
        setLoading(false);
      }
    };

    fetchData();
  }, [learnerId, authLoading]);

  // Handle assignment status change
  const handleStatusChange = async (assignmentId: string, learnerAssignmentId: string, newStatus: string) => {
    try {
      const result = await updateCollegeLearnerAssignmentStatus(learnerAssignmentId, newStatus);

      if (result.error) {
        showNotificationModal('error', 'Update Failed', result.error);
        return;
      }

      if (result.data) {
        // Update local state
        setAssignments(prev => prev.map(assignment =>
          assignment.learner_assignment_id === learnerAssignmentId || (assignment as any).learnerAssignmentId === learnerAssignmentId
            ? { ...assignment, status: newStatus }
            : assignment
        ));

        // Refresh stats
        const statsResult = await getCollegeLearnerAssignmentStats(effectiveLearnerId || learnerId!);
        if (statsResult.data) {
          setAssignmentStats(statsResult.data);
        }
      }
    } catch (error: any) {
      showNotificationModal('error', 'Update Failed', error?.message || 'Failed to update status');
    }
  };

  // Helper functions
  const showNotificationModal = (type: 'success' | 'error' | 'info' | 'warning', title: string, message: string) => {
    setNotification({ type, title, message });
    setShowNotification(true);
  };

  // Helper function to parse date as local time (avoiding timezone conversion)
  const parseAsLocalDate = (dateString: string) => {
    if (!dateString) return new Date();
    // Remove timezone info and parse as local time
    const dueDateStr = dateString.replace('Z', '').replace('+00:00', '').replace('T', ' ');
    return new Date(dueDateStr);
  };

  const isOverdue = (dueDate: string) => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const dueDateStr = dueDate.replace('Z', '').replace('+00:00', '').replace('T', ' ');
    const dueDay = new Date(dueDateStr);
    dueDay.setHours(0, 0, 0, 0);
    return dueDay.getTime() < today.getTime();
  };

  const canSubmitAssignment = (assignment: Assignment) => {
    if (assignment.status === 'submitted' || assignment.status === 'graded') {
      return false;
    }
    if (!isOverdue(assignment.due_date)) {
      return true;
    }
    return assignment.allow_late_submission === true;
  };

  // Assignment handlers
  const handleUploadClick = (assignment: Assignment) => {
    setSelectedAssignment(assignment);
    setSubmissionUrl('');
    setShowUploadModal(true);
  };

  const handleUploadSubmit = async () => {
    if (!selectedAssignment || !learnerId || !fileUploadRef.current) return;

    const stagedFiles = fileUploadRef.current.getStagedFiles();
    const trimmedUrl = submissionUrl.trim();

    // Ensure at least one submission exists: either files or URL
    if (stagedFiles.length === 0 && !trimmedUrl) {
      showNotificationModal('warning', 'Submission Required', 'Please upload at least one file or provide a project URL.');
      return;
    }

    // If URL is provided, validate that it starts with http:// or https://
    if (trimmedUrl && !/^https?:\/\//i.test(trimmedUrl)) {
      showNotificationModal('error', 'Invalid URL', 'Please enter a valid URL starting with http:// or https://');
      return;
    }

    setIsUploading(true);
    setUploadProgress(0);

    try {
      // Simulate initial progress
      setUploadProgress(10);

      const fileNames = stagedFiles.map(f => f.name).join(', ');
      const content = fileNames || (trimmedUrl ? `URL: ${trimmedUrl}` : 'Submission');

      // Submit assignment with files and/or URL using college service
      const submitRes = await submitCollegeAssignment(
        selectedAssignment.learner_assignment_id,
        {
          submission_content: content,
          submission_url: trimmedUrl || undefined,
        },
        stagedFiles
      );

      if (submitRes.error) {
        throw new Error(submitRes.error);
      }

      setUploadProgress(100);

      // Update local state
      setAssignments(prev => prev.map(a =>
        a.assignment_id === selectedAssignment.assignment_id
          ? {
            ...a,
            status: 'submitted',
            submission_date: new Date().toISOString(),
            submission_content: content,
            submission_url: trimmedUrl || a.submission_url,
          }
          : a
      ));

      // Refresh stats
      if (learnerId) {
        const statsResult = await getCollegeLearnerAssignmentStats(learnerId);
        if (statsResult.data) {
          setAssignmentStats(statsResult.data);
        }
      }

      // Clear staged files and close modal
      fileUploadRef.current.clearStagedFiles();
      setSubmissionUrl('');

      setTimeout(() => {
        setShowUploadModal(false);
        setSelectedAssignment(null);
        setUploadProgress(0);
        setIsUploading(false);
        showNotificationModal('success', 'Assignment Submitted', 'Your assignment has been submitted successfully!');
      }, 1000);

    } catch (error: any) {
      // Provide more specific error messages
      let errorMessage = error?.message || 'Unknown error';

      if (errorMessage.includes('Authentication') || errorMessage.includes('401')) {
        errorMessage = 'Authentication failed. Please refresh the page and try logging in again.';
      } else if (errorMessage.includes('Storage service')) {
        errorMessage = 'File storage service is not available. Please try again later or contact support.';
      } else if (errorMessage.includes('Network')) {
        errorMessage = 'Network error. Please check your internet connection and try again.';
      }

      showNotificationModal('error', 'Upload Failed', errorMessage);
      setIsUploading(false);
      setUploadProgress(0);
    }
  };

  const handleViewDetails = async (assignment: Assignment) => {
    setLoadingDetails(true);
    setShowDetailsModal(true);

    try {
      // For now, use the assignment data we already have
      // In the future, you could create a getCollegeAssignmentWithFiles function
      const assignmentData = assignments.find(a => a.assignment_id === assignment.assignment_id);
      setAssignmentDetails(assignmentData ? { ...assignment, ...assignmentData } : assignment);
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
      setUploadProgress(0);
      setSubmissionUrl('');
      if (fileUploadRef.current) {
        fileUploadRef.current.clearStagedFiles();
      }
    }
  };

  // Status badge helper
  const getStatusBadge = (status: string) => {
    const statusConfig = {
      'todo': { bg: 'bg-gray-100', text: 'text-gray-800', label: 'To Do' },
      'in-progress': { bg: 'bg-blue-100', text: 'text-blue-800', label: 'In Progress' },
      'submitted': { bg: 'bg-green-100', text: 'text-green-800', label: 'Submitted' },
      'graded': { bg: 'bg-purple-100', text: 'text-purple-800', label: 'Graded' }
    };

    const config = statusConfig[status as keyof typeof statusConfig] || statusConfig.todo;

    return (
      <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${config.bg} ${config.text}`}>
        {config.label}
      </span>
    );
  };

  if (authLoading || loading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-center">
          <Loader2 className="w-12 h-12 text-blue-600 animate-spin mx-auto mb-4" />
          <p className="text-gray-600">Loading your program information...</p>
        </div>
      </div>
    );
  }

  if (!classInfo) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4">
        <div className="text-center max-w-md">
          <div className="bg-orange-100 rounded-full p-4 w-16 h-16 mx-auto mb-4 flex items-center justify-center">
            <AlertCircle className="w-8 h-8 text-orange-600" />
          </div>
          <h2 className="text-xl font-semibold text-gray-900 mb-2">No Program Assigned</h2>
          <p className="text-gray-600">
            You haven't been assigned to a program yet. Please contact your college administrator to complete your enrollment.
          </p>
        </div>
      </div>
    );
  }

  // Prepare data for shared components
  const stats: AssignmentStats = {
    total: assignmentStats.total,
    todo: assignmentStats.todo,
    inProgress: assignmentStats.inProgress,
    submitted: assignmentStats.submitted,
    graded: assignmentStats.graded,
    averageGrade: assignmentStats.averageGrade
  };

  // Get upcoming assignments (due within next 7 days)
  const upcomingAssignments = assignments
    .filter(assignment => {
      if (assignment.status === 'submitted' || assignment.status === 'graded') {
        return false;
      }

      const today = new Date();
      today.setHours(0, 0, 0, 0);

      // Parse due date as local time (avoiding timezone conversion)
      const dueDateStr = assignment.due_date.replace('Z', '').replace('+00:00', '').replace('T', ' ');
      const dueDate = new Date(dueDateStr);
      dueDate.setHours(0, 0, 0, 0);

      const nextWeek = new Date(today.getTime() + 7 * 24 * 60 * 60 * 1000);

      return dueDate >= today && dueDate <= nextWeek;
    })
    .sort((a, b) => new Date(a.due_date).getTime() - new Date(b.due_date).getTime())
    .slice(0, 3)
    .map(assignment => ({
      id: assignment.assignment_id,
      title: assignment.title,
      course_name: assignment.course_name,
      due_date: assignment.due_date,
      status: assignment.status,
      total_points: assignment.total_points
    }));

  // Convert college assignments to Assignment interface for AssignmentsTab
  // Filter by available_from date - only show assignments that are available now
  const convertedAssignments: Assignment[] = assignments
    .filter(assignment => {
      // If no available_from date, show the assignment
      if (!assignment.available_from) return true;

      const today = new Date();
      today.setHours(0, 0, 0, 0);

      // Parse available_from as local time
      const availableFromStr = assignment.available_from.replace('Z', '').replace('+00:00', '').replace('T', ' ');
      const availableDate = new Date(availableFromStr);
      availableDate.setHours(0, 0, 0, 0);

      // Only show if available_from date has passed
      return availableDate <= today;
    })
    .sort((a, b) => new Date(b.due_date).getTime() - new Date(a.due_date).getTime()) // Latest due date first
    .map(assignment => ({
      assignment_id: assignment.assignment_id,
      learner_assignment_id: assignment.learner_assignment_id,
      title: assignment.title,
      description: assignment.description,
      course_name: assignment.course_name,
      due_date: assignment.due_date,
      total_points: assignment.total_points,
      assignment_type: assignment.assignment_type,
      status: assignment.status as 'todo' | 'in-progress' | 'submitted' | 'graded',
      grade_received: assignment.grade_received,
      grade_percentage: assignment.grade_percentage,
      submission_date: assignment.submission_date,
      submission_content: assignment.submission_content,
      submission_url: assignment.submission_url,
      allow_late_submission: assignment.allow_late_submission
    }));

  // Pagination logic
  const totalPages = Math.ceil(convertedAssignments.length / itemsPerPage);
  const paginatedAssignments = convertedAssignments.slice(
    (currentPage - 1) * itemsPerPage,
    currentPage * itemsPerPage
  );

  const additionalInfo: AdditionalInfo = {
    title: "Program Information",
    items: [
      { label: "Program", value: classInfo?.program_name || 'N/A' },
      { label: "Code", value: classInfo?.program_code || 'N/A' },
      { label: "Department", value: classInfo?.department_name || 'N/A' },
      { label: "Current Semester", value: `Semester ${classInfo?.semester || 'N/A'}` },
      ...(classInfo?.section ? [{ label: "Section", value: classInfo.section }] : []),
      { label: "Classmates", value: `${classmates.length} learners` }
    ]
  };

  const mappedClassmates: Classmate[] = classmates.map(classmate => ({
    id: classmate.id,
    name: classmate.name,
    email: classmate.email,
    profilePicture: classmate.profilePicture,
    roll_number: classmate.roll_number,
    admission_number: classmate.admission_number,
    semester: classmate.semester
  }));

  const handleViewAllAssignments = () => {
    setActiveTab('assignments');
  };

  const handleViewFullTimetable = () => {
    // Coming soon
  };

  return (
    <div className="min-h-screen bg-gray-50 py-4 sm:py-6 px-4 sm:px-6 lg:px-8">
      <div className="max-w-7xl mx-auto">
        {/* Header */}
        <CollegeClassHeader classInfo={classInfo} />

        {/* Tabs */}
        <div className="bg-white rounded-xl shadow-sm border border-gray-200 mb-6">
          <div className="border-b border-gray-200">
            {/* Mobile Tab Selector */}
            <div className="sm:hidden">
              <select
                aria-label="Select tab"
                value={activeTab}
                onChange={(e) => setActiveTab(e.target.value as CollegeTabType)}
                className="block w-full px-4 py-3 text-base border-0 bg-transparent focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
              >
                <option value="overview">Overview</option>
                <option value="courses">Courses</option>
                <option value="classmates">Classmates</option>
                <option value="assignments">Assignments</option>
                <option value="library">My Books</option>
                <option value="mentor">Mentor</option>
                <option value="online-session">Online Session</option>
                <option value="attendance">Attendance</option>
                <option value="leave">Request Leave</option>
              </select>
            </div>

            {/* Desktop Tab Navigation */}
            <nav className="hidden sm:flex -mb-px overflow-x-auto">
              {[
                { id: 'overview', label: 'Overview', icon: Target },
                { id: 'courses', label: 'Courses', icon: BookOpen },
                { id: 'classmates', label: 'Classmates', icon: Users },
                { id: 'assignments', label: 'Assignments', icon: FileText },
                { id: 'library', label: 'My Books', icon: Library },
                { id: 'mentor', label: 'Mentor', icon: UserCheck },
                { id: 'online-session', label: 'Online Session', icon: Video },
                { id: 'attendance', label: 'Attendance', icon: CalendarCheck },
                { id: 'leave', label: 'Request Leave', icon: CalendarDays }
              ].map(tab => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id as CollegeTabType)}
                  className={`flex items-center gap-2 px-4 lg:px-6 py-4 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${activeTab === tab.id
                    ? 'border-blue-600 text-blue-600'
                    : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
                    }`}
                >
                  <tab.icon className="w-4 h-4" />
                  <span className="hidden md:inline">{tab.label}</span>
                  <span className="md:hidden">{tab.label.split(' ')[0]}</span>
                </button>
              ))}
            </nav>
          </div>

          <div className="p-4 sm:p-6">
            {activeTab === 'courses' && <CollegeCoursesTab />}
            {activeTab === 'library' && <React.Suspense fallback={<LibrarySkeletonLoader />}><MyBooksTab /></React.Suspense>}
            {activeTab === 'mentor' && <React.Suspense fallback={<MentorSkeletonLoader />}><MentorTab /></React.Suspense>}
            {activeTab === 'attendance' && <React.Suspense fallback={<LibrarySkeletonLoader />}><AttendanceHistoryTab /></React.Suspense>}
            {activeTab === 'leave' && <React.Suspense fallback={<LibrarySkeletonLoader />}><AttendanceLeaveTab /></React.Suspense>}
            {activeTab === 'online-session' && (
              <React.Suspense fallback={<LibrarySkeletonLoader />}>
                <ConnectSessionsPanel
                  title="Online Session"
                  subtitle="Join your live classroom meets and webinars"
                  readOnly={true}
                />
              </React.Suspense>
            )}
            {/* Overview Tab */}
            {activeTab === 'overview' && (
              <OverviewTab
                stats={stats}
                upcomingAssignments={upcomingAssignments}
                todaySchedule={[]}
                onViewAllAssignments={handleViewAllAssignments}
                onViewFullTimetable={handleViewFullTimetable}
                additionalInfo={additionalInfo}
                loading={loading}
              />
            )}

            {/* Classmates Tab */}
            {activeTab === 'classmates' && (
              <ClassmatesTab
                classmates={mappedClassmates}
                loading={loading}
              />
            )}

            {/* Assignments Tab */}
            {activeTab === 'assignments' && (
              <AssignmentsTab
                assignments={convertedAssignments}
                paginatedAssignments={paginatedAssignments}
                currentPage={currentPage}
                totalPages={totalPages}
                itemsPerPage={itemsPerPage}
                loading={loading}
                onPageChange={setCurrentPage}
                onStatusChange={handleStatusChange}
                onUploadClick={handleUploadClick}
                onViewDetails={handleViewDetails}
                isReadOnly={false}
              />
            )}
          </div>
        </div>
      </div>

      {/* Assignment Upload Modal */}
      {showUploadModal && selectedAssignment && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-xl max-w-lg w-full flex flex-col max-h-[90vh]">
            {/* Modal Header */}
            <div className="flex items-center justify-between p-6 border-b border-gray-200 shrink-0">
              <div>
                <h3 className="text-lg font-semibold text-gray-900">Submit Assignment</h3>
                <p className="text-sm text-gray-500 mt-1">{selectedAssignment?.title}</p>
              </div>
              <button
                type="button"
                onClick={closeUploadModal}
                aria-label="Close"
                disabled={isUploading}
                className="p-2 hover:bg-gray-100 rounded-lg transition-colors disabled:opacity-50"
              >
                <X className="w-5 h-5 text-gray-500" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6 overflow-y-auto flex-1">
              {/* File Upload Component */}
              <LearnerAssignmentFileUpload
                ref={fileUploadRef}
                maxFiles={3}
                acceptedTypes={['.pdf', '.doc', '.docx', '.txt', '.jpg', '.png']}
                className="mb-4"
              />

              {/* Project / Submission URL Input */}
              <div className="mb-6 p-4 bg-gray-50/70 border border-gray-200 rounded-xl">
                <label htmlFor="submission-url" className="block text-xs font-semibold text-gray-700 uppercase tracking-wider mb-1.5 flex items-center gap-1.5">
                  <LinkIcon className="w-3.5 h-3.5 text-blue-600" />
                  Submission URL
                </label>
                <input
                  id="submission-url"
                  type="url"
                  placeholder="https://github.com/... or https://..."
                  value={submissionUrl}
                  onChange={(e) => setSubmissionUrl(e.target.value)}
                  disabled={isUploading}
                  className="w-full px-3.5 py-2 text-sm bg-white border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors disabled:bg-gray-100 disabled:opacity-60"
                />
              </div>

              {/* Upload Progress */}
              {isUploading && (
                <div className="space-y-2 mb-6">
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-gray-600">Submitting assignment...</span>
                    <span className="text-blue-600 font-medium">{uploadProgress}%</span>
                  </div>
                  <div className="w-full bg-gray-200 rounded-full h-2">
                    <div
                      className="bg-blue-600 h-2 rounded-full transition-all duration-300"
                      style={{ width: `${uploadProgress}%` }}
                    ></div>
                  </div>
                </div>
              )}

              {/* Assignment Details */}
              <div className="bg-gray-50 rounded-lg p-4 space-y-2">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-gray-600">Course:</span>
                  <span className="font-medium text-gray-900">{selectedAssignment?.course_name}</span>
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-gray-600">Due Date:</span>
                  <span className="font-medium text-gray-900">
                    {selectedAssignment?.due_date && parseAsLocalDate(selectedAssignment.due_date).toLocaleDateString()}
                  </span>
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-gray-600">Points:</span>
                  <span className="font-medium text-gray-900">{selectedAssignment?.total_points}</span>
                </div>
              </div>
            </div>

            {/* Modal Footer */}
            <div className="flex items-center justify-end gap-3 p-6 border-t border-gray-200 shrink-0 bg-gray-50/50 rounded-b-xl">
              <button
                type="button"
                onClick={closeUploadModal}
                aria-label="Close"
                disabled={isUploading}
                className="px-4 py-2 text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200 transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleUploadSubmit}
                disabled={isUploading}
                className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
              >
                {isUploading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Submitting...
                  </>
                ) : (
                  <>
                    <Upload className="w-4 h-4" />
                    Submit Assignment
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Assignment Details Modal */}
      {showDetailsModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-xl max-w-4xl w-full max-h-[90vh] overflow-y-auto">
            {/* Modal Header */}
            <div className="flex items-center justify-between p-6 border-b border-gray-200 sticky top-0 bg-white">
              <div>
                <h3 className="text-xl font-semibold text-gray-900">
                  {assignmentDetails?.title || 'Assignment Details'}
                </h3>
                <p className="text-sm text-gray-500 mt-1">
                  {assignmentDetails?.course_name} • Due: {assignmentDetails?.due_date && parseAsLocalDate(assignmentDetails.due_date).toLocaleDateString()}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={closeDetailsModal}
                className="p-2 hover:bg-gray-100 rounded-lg transition-colors"
              >
                <X className="w-5 h-5 text-gray-500" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6">
              {loadingDetails ? (
                <div className="flex items-center justify-center py-12">
                  <Loader2 className="w-8 h-8 text-blue-600 animate-spin" />
                  <span className="ml-3 text-gray-600">Loading assignment details...</span>
                </div>
              ) : assignmentDetails ? (
                <div className="space-y-6">
                  {/* Assignment Info */}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div className="bg-gray-50 rounded-lg p-4">
                      <p className="text-sm text-gray-500 mb-1">Status</p>
                      {getStatusBadge(assignmentDetails.status)}
                    </div>
                    <div className="bg-gray-50 rounded-lg p-4">
                      <p className="text-sm text-gray-500 mb-1">Points</p>
                      <p className="text-lg font-semibold text-gray-900">{assignmentDetails.total_points}</p>
                    </div>
                    <div className="bg-gray-50 rounded-lg p-4">
                      <p className="text-sm text-gray-500 mb-1">Type</p>
                      <p className="text-lg font-semibold text-gray-900 capitalize">
                        {assignmentDetails.assignment_type?.replace('_', ' ') || 'Assignment'}
                      </p>
                    </div>
                  </div>

                  {/* Description */}
                  {assignmentDetails.description && (
                    <div>
                      <h4 className="text-lg font-semibold text-gray-900 mb-3">Description</h4>
                      <div className="bg-gray-50 rounded-lg p-4">
                        <p className="text-gray-700 whitespace-pre-wrap">{assignmentDetails.description}</p>
                      </div>
                    </div>
                  )}

                  {/* Instructions */}
                  {assignmentDetails.instructions && (
                    <div>
                      <h4 className="text-lg font-semibold text-gray-900 mb-3">Instructions</h4>
                      <div className="bg-blue-50 rounded-lg p-4 border border-blue-200">
                        <p className="text-blue-900 whitespace-pre-wrap">{assignmentDetails.instructions}</p>
                      </div>
                    </div>
                  )}

                  {/* Instruction Files */}
                  {assignmentDetails.instruction_files && assignmentDetails.instruction_files.length > 0 && (
                    <div>
                      <h4 className="text-lg font-semibold text-gray-900 mb-3">Instruction Files</h4>
                      <div className="space-y-2">
                        {assignmentDetails.instruction_files.map((file: any, index: number) => (
                          <div key={index} className="flex items-center justify-between p-3 bg-gray-50 rounded-lg border border-gray-200">
                            <div className="flex items-center gap-3">
                              <FileText className="w-5 h-5 text-gray-500" />
                              <div>
                                <p className="font-medium text-gray-900">{file.name}</p>
                                <p className="text-sm text-gray-500">{(file.size / 1024).toFixed(1)} KB</p>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleFileAccess(file.url, file.name, 'view')}
                              className="px-3 py-1 text-sm bg-blue-600 text-white rounded hover:bg-blue-700 transition-colors"
                            >
                              Download
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Submission Info */}
                  {assignmentDetails.status === 'submitted' || assignmentDetails.status === 'graded' ? (
                    <>
                      <div>
                        <h4 className="text-lg font-semibold text-gray-900 mb-3">Submission</h4>
                        <div className="bg-green-50 rounded-lg p-4 border border-green-200">
                          <p className="text-green-800 mb-2">
                            <strong>Submitted on:</strong> {assignmentDetails.submission_date && new Date(assignmentDetails.submission_date).toLocaleDateString()}
                          </p>

                          {/* Submitted URL (GitHub / Project Link) */}
                          {assignmentDetails.submission_url && (
                            <div className="mt-3">
                              <p className="text-green-800 font-medium mb-2">Submitted Link:</p>
                              <div className="flex items-center justify-between p-3 bg-white rounded-lg border border-green-200">
                                <div className="flex items-center gap-3 min-w-0 pr-3">
                                  <LinkIcon className="w-4 h-4 text-green-600 shrink-0" />
                                  <a
                                    href={assignmentDetails.submission_url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="font-medium text-blue-600 hover:underline truncate text-sm"
                                  >
                                    {assignmentDetails.submission_url}
                                  </a>
                                </div>
                                <a
                                  href={assignmentDetails.submission_url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="px-3 py-1 text-sm bg-green-600 text-white rounded hover:bg-green-700 transition-colors shrink-0 font-medium"
                                >
                                  Open Link
                                </a>
                              </div>
                            </div>
                          )}

                          {/* Submitted Files */}
                          {assignmentDetails.submission_files && assignmentDetails.submission_files.length > 0 && (
                            <div className="mt-3">
                              <p className="text-green-800 font-medium mb-2">Submitted Files:</p>
                              <div className="space-y-2">
                                {assignmentDetails.submission_files.map((file: any, index: number) => (
                                  <div key={index} className="flex items-center justify-between p-3 bg-white rounded-lg border border-green-200">
                                    <div className="flex items-center gap-3">
                                      <Paperclip className="w-4 h-4 text-green-600" />
                                      <div>
                                        <p className="font-medium text-green-900" title={file.name}>
                                          {file.name.length > 40 ? `${file.name.substring(0, 40)}...` : file.name}
                                        </p>
                                        <p className="text-sm text-green-600">{(file.size / 1024).toFixed(1)} KB • {file.type}</p>
                                      </div>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => handleFileAccess(file.url, file.name, 'view')}
                                      className="px-3 py-1 text-sm bg-green-600 text-white rounded hover:bg-green-700 transition-colors"
                                    >
                                      Download
                                    </button>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Assessment & Grading - Show if grade or feedback exists */}
                      {(assignmentDetails.grade_received !== null && assignmentDetails.grade_received !== undefined) || assignmentDetails.instructor_feedback ? (
                        <div>
                          <h4 className="text-lg font-semibold text-gray-900 mb-3">Assessment & Grading</h4>
                          <div className="bg-purple-50 rounded-lg p-4 border border-purple-200">
                            {(assignmentDetails.grade_received !== null && assignmentDetails.grade_received !== undefined) && (
                              <div className="mb-3">
                                <p className="text-sm text-purple-600 font-medium mb-1">Grade / Score (out of {assignmentDetails.total_points})</p>
                                <div className="flex items-baseline gap-2">
                                  <p className="text-2xl font-bold text-purple-900">
                                    {assignmentDetails.grade_received}/{assignmentDetails.total_points}
                                  </p>
                                  {assignmentDetails.grade_percentage !== null && assignmentDetails.grade_percentage !== undefined && (
                                    <p className="text-lg font-semibold text-purple-700">
                                      ({assignmentDetails.grade_percentage}%)
                                    </p>
                                  )}
                                </div>
                              </div>
                            )}

                            {assignmentDetails.instructor_feedback && (
                              <div className={assignmentDetails.grade_received !== null && assignmentDetails.grade_received !== undefined ? '' : ''}>
                                <p className="text-sm text-purple-600 font-medium mb-2">Educator Feedback</p>
                                <div className="bg-white rounded-lg p-3 border border-purple-200">
                                  <p className="text-gray-800 whitespace-pre-wrap">{assignmentDetails.instructor_feedback}</p>
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      ) : null}
                    </>
                  ) : (
                    <div className="flex items-center justify-between p-4 bg-blue-50 rounded-lg border border-blue-200">
                      <div>
                        <p className="text-blue-800 font-medium">Ready to submit?</p>
                        <p className="text-blue-600 text-sm">Upload your assignment files and submit for grading.</p>
                      </div>
                      <button
                        type="button"
                        aria-label="Close"
                        onClick={() => {
                          closeDetailsModal();
                          handleUploadClick(assignmentDetails);
                        }}
                        className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors flex items-center gap-2"
                      >
                        <Upload className="w-4 h-4" />
                        Submit Assignment
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-center py-12">
                  <p className="text-gray-500">No assignment details available.</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Notification Modal */}
      {showNotification && (
        <NotificationModal
          isOpen={showNotification}
          type={notification.type}
          title={notification.title}
          message={notification.message}
          onClose={() => setShowNotification(false)}
        />
      )}
    </div>
  );
};

export default CollegeMyClass;
