// Educator Feature - Public API

// UI Components
export { default as AddLessonModal } from './ui/AddLessonModal';
export { default as AssignEducatorModal } from '@/features/courses/ui/AssignEducatorModal';
export { default as AssignTaskModal } from './ui/AssignTaskModal';
export { default as CourseDetailDrawer } from './ui/CourseDetailDrawer';
export { default as CourseFilters } from './ui/CourseFilters';
export { default as CourseProgressAnalytics } from './ui/CourseProgressAnalytics';
export { default as CreateCourseModal } from './ui/CreateCourseModal';
export { default as CSVImportPreview } from './ui/CSVImportPreview';
export { default as GradingModal } from './ui/GradingModal';
export { default as Header } from './ui/Header';
export { default as InterventionResponseModal } from './ui/InterventionResponseModal';
export { default as ManageProgramLearnersModal } from '@/features/college-admin/ui/modals/ManageProgramLearnersModal';
export { default as ManageLearnersModal } from '@/features/college-admin/ui/modals/ManageLearnersModal';
export { default as MentorResponseModal } from '@/features/college-admin/ui/modals/MentorResponseModal';
export { default as NotificationPanel } from './ui/NotificationPanel';
export { default as Pagination } from './ui/Pagination';
export { default as ResourceUploadComponent } from './ui/ResourceUploadComponent';
export { default as Sidebar } from './ui/Sidebar';
export { default as LearnerProfileDrawer } from './ui/LearnerProfileDrawer';
export { default as LearnerSelectionModal } from './ui/LearnerSelectionModal';
export { default as FloatingEducatorAIButton } from '@/shared/ui/FloatingEducatorAIButton';

// Modals
export { default as AddLearnerModal } from './ui/modals/AddLearnerModal';
export { default as AddToShortlistModal } from './ui/modals/AddToShortlistModal';
export { default as BulkDeleteLearnersModal } from '@/features/college-admin/ui/modals/BulkDeleteLearnersModal';
export { default as CSVImportModal } from './ui/modals/CSVImportModal';
export { default as DeleteLearnerModal } from '@/features/college-admin/ui/modals/DeleteLearnerModal';
export { default as DiversityExportModal } from '@/features/recruiter-pipeline/ui/modals/DiversityExportModal';
export { default as EditLearnerModal } from '@/features/college-admin/ui/modals/EditLearnerModal';
export { default as ScheduleInterviewModal } from './ui/modals/ScheduleInterviewModal';

// Teacher Components
export { default as SwapRequestCard } from '@/features/college-admin/ui/SwapRequestCard';
export { default as SwapRequestModal } from '@/features/college-admin/ui/modals/SwapRequestModal';

// Hooks
export { useEducatorSchool } from './model/useEducatorSchool';
export * from './model/useEducatorId';
export * from './model/useEducatorMessages';
export * from './model/useEducatorAdminMessages';
export * from './model/useCollegeEducatorAdminConversations';
export * from './model/useCollegeEducatorAdminMessages';
export * from './model/useDiversityData';
export * from './model/useGeographicDistribution';
export * from './model/useQualityMetrics';
export * from './model/useTopHiringColleges';

// Services
export * from './api/fileUploadService';
export { getAssignmentLearners, gradeAssignment, createAssignmentsForClasses, createAssignmentsForClassesWithStagedFiles, getAssignmentsByEducator, getAssignmentById, updateAssignment, deleteAssignment, assignTolearners, getAssignmentStatistics, getInstructionFiles, schoolAssignmentFiles } from './api/assignmentsService';
export { addResource, deleteResource, addLesson, updateLesson, deleteLesson, getAllCourses, getCoursesByEducator, createCourse, updateCourse, deleteCourse } from './api/coursesService';
export * from './api/mentorNotes';
export * from '@/features/educator-copilot/api/dashboardApi';

// Mock data / models
export { SKILL_CATEGORIES, CLASSES } from './model/mockCourses';
export { mockClasses, type Class } from './model/mockClasses';
export { mockActivities, type Activity } from './model/mockActivities';
export { mockLearners, type Learner } from './model/mockLearners';
export { mockMediaAssets, type MediaAsset } from './model/mockMedia';
