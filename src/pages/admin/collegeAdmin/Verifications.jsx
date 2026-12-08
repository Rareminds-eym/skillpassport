
import React, { useState, useEffect, useMemo } from 'react';
import { Badge } from '@/shared/ui/Badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/shared/ui/tabs';
import {
  Clock,
  BookOpen,
  Briefcase,
  Building2,
  Calendar,
  Timer,
  Eye,
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Search,
  Grid3X3,
  List,
  Mail,
  Award,
  Zap,
  FileText,
  GraduationCap,
  Menu
} from 'lucide-react';
import toast from 'react-hot-toast';
import { apiPost } from '@/shared/api/apiClient';

import { CollegeAdminNotificationService } from '@/features/college-admin';
import {
  TrainingDetailsModal,
  ExperienceDetailsModal,
  ProjectDetailsModal,
  CertificateDetailsModal,
  SkillDetailsModal,
  EducationDetailsModal,
  EducationCard
} from '@/features/school-admin';
import { getLogger } from '@/shared/config/logging';

import { useUser } from '@/shared/model/authStore';

// Search / view-mode / status filter bar shared by every tab. Declared at module
// scope (not inside CollegeVerifications) so it keeps a stable component identity
// across renders — defining it inside the component body would make React remount
// the <input> on every keystroke (a new render = a new FilterBar function = a new
// component type to React), which destroys focus and cursor position each time.
// (Same fix as the School Admin Verifications page, see SESSION_HANDOFF.md section 22.)
const FilterBar = ({ placeholder, searchQuery, onSearchChange, viewMode, onViewModeChange, statusFilter, onStatusFilterChange }) => (
  <div className="rounded-xl border border-gray-200 bg-white p-3 shadow-sm">
    <div className="flex flex-col sm:flex-row gap-3">
      <div className="relative flex-1">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 h-4 w-4" />
        <input
          type="text"
          placeholder={placeholder}
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
          className="w-full rounded-lg border border-gray-200 bg-gray-50 pl-10 pr-4 py-2 text-sm text-gray-700 placeholder:text-gray-400 transition-colors focus:bg-white focus:border-blue-400 focus:outline-none focus:ring-2 focus:ring-blue-100"
        />
      </div>

      <div className="flex items-center gap-3">
        <div className="flex items-center gap-0.5 rounded-lg bg-gray-100 p-1">
          <button
            type="button"
            onClick={() => onViewModeChange('grid')}
            aria-label="Grid view"
            className={`rounded-md p-1.5 transition-colors ${
              viewMode === 'grid' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-400 hover:text-gray-600'
            }`}
          >
            <Grid3X3 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => onViewModeChange('list')}
            aria-label="List view"
            className={`rounded-md p-1.5 transition-colors ${
              viewMode === 'list' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-400 hover:text-gray-600'
            }`}
          >
            <List className="h-4 w-4" />
          </button>
        </div>

        <select
          value={statusFilter}
          onChange={(e) => onStatusFilterChange(e.target.value)}
          className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-700 focus:border-blue-400 focus:outline-none focus:ring-2 focus:ring-blue-100"
        >
          <option value="all">All Status</option>
          <option value="pending">Pending</option>
          <option value="approved">Approved</option>
          <option value="rejected">Rejected</option>
        </select>
      </div>
    </div>
  </div>
);

const CollegeVerifications = () => {
  const logger = getLogger('college-admin-verifications');
  const [activeTab, setActiveTab] = useState('trainings');
  const [pendingTrainings, setPendingTrainings] = useState([]);
  const [pendingExperiences, setPendingExperiences] = useState([]);
  const [pendingProjects, setPendingProjects] = useState([]);
  const [pendingCertificates, setPendingCertificates] = useState([]);
  const [pendingSkills, setPendingSkills] = useState([]);
  const [pendingEducation, setPendingEducation] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedTraining, setSelectedTraining] = useState(null);
  const [selectedExperience, setSelectedExperience] = useState(null);
  const [selectedProject, setSelectedProject] = useState(null);
  const [selectedCertificate, setSelectedCertificate] = useState(null);
  const [selectedSkill, setSelectedSkill] = useState(null);
  const [selectedEducation, setSelectedEducation] = useState(null);
  const [showTrainingModal, setShowTrainingModal] = useState(false);
  const [showExperienceModal, setShowExperienceModal] = useState(false);
  const [showProjectModal, setShowProjectModal] = useState(false);
  const [showCertificateModal, setShowCertificateModal] = useState(false);
  const [showSkillModal, setShowSkillModal] = useState(false);
  const [showEducationModal, setShowEducationModal] = useState(false);

  // Pagination state
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 6;

  // Search and filter state
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [viewMode, setViewMode] = useState('grid');

  const user = useUser();

  // Reset to page 1 whenever the search text or status filter changes, so a
  // narrowed result set can't leave the view stranded on a now-nonexistent page.
  // (Same fix as School Admin Verifications, see SESSION_HANDOFF.md section 13.)
  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, statusFilter]);

  // Fetch pending trainings for college admin (Using database approval_authority)
  const fetchPendingTrainings = async () => {
    try {
      logger.info('Fetching pending trainings using CollegeAdminNotificationService...');

      const response = await apiPost('/college-admin/verifications', { action: 'resolve-college-id' });
      const collegeId = response.data?.collegeId;

      if (!collegeId) {
        logger.warn('No college ID found - showing empty list');
        setPendingTrainings([]);
        return;
      }

      logger.info('Using college_id:', collegeId);

      const trainings = await CollegeAdminNotificationService.getPendingTrainings(collegeId);

      logger.info('Trainings fetched via notification service:', trainings.length);
      setPendingTrainings(trainings);
    } catch (error) {
      logger.error('Error in fetchPendingTrainings:', error);
      toast.error("Failed to fetch pending trainings");
    }
  };

  // Fetch pending experiences for college admin (Using database approval_authority)
  const fetchPendingExperiences = async () => {
    try {
      logger.info('Fetching pending experiences using CollegeAdminNotificationService...');

      const response = await apiPost('/college-admin/verifications', { action: 'resolve-college-id' });
      const collegeId = response.data?.collegeId;

      if (!collegeId) {
        logger.warn('No college ID found - showing empty list');
        setPendingExperiences([]);
        return;
      }

      logger.info('Using college_id:', collegeId);

      const experiences = await CollegeAdminNotificationService.getPendingExperiences(collegeId);

      logger.info('Experiences fetched via notification service:', experiences.length);
      setPendingExperiences(experiences);
    } catch (error) {
      logger.error('Error in fetchPendingExperiences:', error);
      toast.error("Failed to fetch pending experiences");
    }
  };

  // Fetch pending projects for college admin (Using database approval_authority)
  const fetchPendingProjects = async () => {
    try {
      logger.info('Fetching pending projects using CollegeAdminNotificationService...');

      const response = await apiPost('/college-admin/verifications', { action: 'resolve-college-id' });
      const collegeId = response.data?.collegeId;

      if (!collegeId) {
        logger.warn('No college ID found - showing empty list');
        setPendingProjects([]);
        return;
      }

      logger.info('Using college_id:', collegeId);

      const projects = await CollegeAdminNotificationService.getPendingProjects(collegeId);

      logger.info('Projects fetched via notification service:', projects.length);
      setPendingProjects(projects);
    } catch (error) {
      logger.error('Error in fetchPendingProjects:', error);
      toast.error(error.message || "Failed to load pending projects");
    }
  };

  // Fetch pending certificates for college admin
  const fetchPendingCertificates = async () => {
    try {
      logger.info('Fetching pending certificates using CollegeAdminNotificationService...');
      const response = await apiPost('/college-admin/verifications', { action: 'resolve-college-id' });
      const collegeId = response.data?.collegeId;
      if (!collegeId) {
        logger.warn('No college ID found - showing empty list');
        setPendingCertificates([]);
        return;
      }
      logger.info('Using college_id:', collegeId);
      const certificates = await CollegeAdminNotificationService.getPendingCertificates(collegeId);
      logger.info('Certificates fetched via notification service:', certificates.length);
      setPendingCertificates(certificates || []);
    } catch (error) {
      logger.error('Error in fetchPendingCertificates:', error);
      toast.error("Failed to fetch pending certificates");
    }
  };

  // Fetch pending skills for college admin
  const fetchPendingSkills = async () => {
    try {
      logger.info('Fetching pending skills using CollegeAdminNotificationService...');
      const response = await apiPost('/college-admin/verifications', { action: 'resolve-college-id' });
      const collegeId = response.data?.collegeId;
      if (!collegeId) {
        logger.warn('No college ID found - showing empty list');
        setPendingSkills([]);
        return;
      }
      logger.info('Using college_id:', collegeId);
      const skills = await CollegeAdminNotificationService.getPendingSkills(collegeId);
      logger.info('Skills fetched via notification service:', skills.length);
      setPendingSkills(skills || []);
    } catch (error) {
      logger.error('Error in fetchPendingSkills:', error);
      toast.error("Failed to fetch pending skills");
    }
  };

  // Fetch pending education for college admin
  const fetchPendingEducation = async () => {
    try {
      logger.info('Fetching pending education using CollegeAdminNotificationService...');
      const response = await apiPost('/college-admin/verifications', { action: 'resolve-college-id' });
      const collegeId = response.data?.collegeId;
      if (!collegeId) {
        logger.warn('No college ID found - showing empty list');
        setPendingEducation([]);
        return;
      }
      const education = await CollegeAdminNotificationService.getPendingEducation(collegeId);
      setPendingEducation(education || []);
    } catch (error) {
      logger.error('Error in fetchPendingEducation:', error);
      toast.error("Failed to fetch pending education");
    }
  };

  // Initial data fetch
  useEffect(() => {
    const fetchData = async () => {
      setLoading(true);
      await Promise.all([
        fetchPendingTrainings(),
        fetchPendingExperiences(),
        fetchPendingProjects(),
        fetchPendingCertificates(),
        fetchPendingSkills(),
        fetchPendingEducation()
      ]);
      setLoading(false);
    };

    if (user) {
      fetchData();
    }
  }, [user]);

  // Handle training actions
  const handleTrainingAction = async (action, training) => {
    if (action === 'view') {
      setSelectedTraining(training);
      setShowTrainingModal(true);
    } else if (action === 'approved' || action === 'rejected') {
      // Refresh data after approval/rejection
      await fetchPendingTrainings();
    }
  };

  // Handle experience actions
  const handleExperienceAction = async (action, experience) => {
    if (action === 'view') {
      setSelectedExperience(experience);
      setShowExperienceModal(true);
    } else if (action === 'approved' || action === 'rejected') {
      // Refresh data after approval/rejection
      await fetchPendingExperiences();
    }
  };

  // Handle project actions
  const handleProjectAction = async (action, project) => {
    if (action === 'view') {
      setSelectedProject(project);
      setShowProjectModal(true);
    } else if (action === 'approved' || action === 'rejected') {
      // Refresh data after approval/rejection
      await fetchPendingProjects();
    }
  };

  // Handle certificate actions
  const handleCertificateAction = async (action, certificate) => {
    if (action === 'view') {
      setSelectedCertificate(certificate);
      setShowCertificateModal(true);
    } else if (action === 'approved' || action === 'rejected') {
      await fetchPendingCertificates();
    }
  };

  // Handle skill actions
  const handleSkillAction = async (action, skill) => {
    if (action === 'view') {
      setSelectedSkill(skill);
      setShowSkillModal(true);
    } else if (action === 'approved' || action === 'rejected') {
      await fetchPendingSkills();
    }
  };

  // Handle education actions
  const handleEducationAction = async (action, education) => {
    if (action === 'view') {
      setSelectedEducation(education);
      setShowEducationModal(true);
    } else if (action === 'approved' || action === 'rejected') {
      await fetchPendingEducation();
    }
  };

  // Pagination helper functions
  const getCurrentPageData = (data) => {
    const startIndex = (currentPage - 1) * itemsPerPage;
    const endIndex = startIndex + itemsPerPage;
    return data.slice(startIndex, endIndex);
  };

  const getTotalPages = (data) => {
    return Math.ceil(data.length / itemsPerPage);
  };

  const handlePageChange = (page) => {
    setCurrentPage(page);
  };

  const handleTabChange = (tab) => {
    setActiveTab(tab);
    setCurrentPage(1); // Reset to first page when changing tabs
    setSearchQuery(''); // Reset search when changing tabs
    setStatusFilter('all'); // Reset filter when changing tabs
  };

  // College Admin's training/experience items carry a nested `learner` object
  // ({ name, email, college_school_name }), while certificates/skills/projects
  // already use flat learner_name/learner_email (matching School Admin's shape).
  // These helpers normalize across both so the shared card/search logic below
  // doesn't need to special-case each type.
  const getLearnerName = (item) => item.learner_name || item.learner?.name || 'Unknown Learner';
  const getLearnerEmail = (item) => item.learner_email || item.learner?.email || 'No email';

  // Filter functions
  const getFilteredTrainings = () => {
    return pendingTrainings.filter(training => {
      const matchesSearch = (training.title || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                           getLearnerName(training).toLowerCase().includes(searchQuery.toLowerCase()) ||
                           getLearnerEmail(training).toLowerCase().includes(searchQuery.toLowerCase()) ||
                           (training.organization || '').toLowerCase().includes(searchQuery.toLowerCase());

      const matchesStatus = statusFilter === 'all' || training.approval_status === statusFilter;

      return matchesSearch && matchesStatus;
    });
  };

  const getFilteredExperiences = () => {
    return pendingExperiences.filter(experience => {
      const matchesSearch = (experience.role || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                           getLearnerName(experience).toLowerCase().includes(searchQuery.toLowerCase()) ||
                           getLearnerEmail(experience).toLowerCase().includes(searchQuery.toLowerCase()) ||
                           (experience.organization || '').toLowerCase().includes(searchQuery.toLowerCase());

      const matchesStatus = statusFilter === 'all' || experience.approval_status === statusFilter;

      return matchesSearch && matchesStatus;
    });
  };

  const getFilteredProjects = () => {
    return pendingProjects.filter(project => {
      const matchesSearch = (project.title || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                           getLearnerName(project).toLowerCase().includes(searchQuery.toLowerCase()) ||
                           getLearnerEmail(project).toLowerCase().includes(searchQuery.toLowerCase()) ||
                           (project.organization || '').toLowerCase().includes(searchQuery.toLowerCase());

      const matchesStatus = statusFilter === 'all' || project.approval_status === statusFilter;

      return matchesSearch && matchesStatus;
    });
  };

  const getFilteredCertificates = () => {
    return pendingCertificates.filter(certificate => {
      const matchesSearch = (certificate.title || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                           getLearnerName(certificate).toLowerCase().includes(searchQuery.toLowerCase()) ||
                           getLearnerEmail(certificate).toLowerCase().includes(searchQuery.toLowerCase()) ||
                           (certificate.issuer || certificate.organization || '').toLowerCase().includes(searchQuery.toLowerCase());
      const matchesStatus = statusFilter === 'all' || certificate.approval_status === statusFilter;
      return matchesSearch && matchesStatus;
    });
  };

  const getFilteredSkills = () => {
    return pendingSkills.filter(skill => {
      const matchesSearch = (skill.skill_name || skill.name || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                           getLearnerName(skill).toLowerCase().includes(searchQuery.toLowerCase()) ||
                           getLearnerEmail(skill).toLowerCase().includes(searchQuery.toLowerCase()) ||
                           (skill.category || '').toLowerCase().includes(searchQuery.toLowerCase());
      const matchesStatus = statusFilter === 'all' || skill.approval_status === statusFilter;
      return matchesSearch && matchesStatus;
    });
  };

  // Get current page data for each tab (with filtering)
  const filteredTrainings = getFilteredTrainings();
  const filteredExperiences = getFilteredExperiences();
  const filteredProjects = getFilteredProjects();
  const filteredCertificates = getFilteredCertificates();
  const filteredSkills = getFilteredSkills();

  const filteredEducation = pendingEducation.filter((edu) => {
    const matchesSearch =
      (edu.degree || edu.level || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
      (edu.learner_name || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
      (edu.learner_email || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
      (edu.university || edu.school_name || '').toLowerCase().includes(searchQuery.toLowerCase());
    const matchesStatus = statusFilter === 'all' || edu.approval_status === statusFilter;
    return matchesSearch && matchesStatus;
  });

  // Pending-only counts for the KPI cards and tab badges, in case the backend
  // ever returns non-pending rows too (same defensive pattern as School Admin,
  // see SESSION_HANDOFF.md section 19).
  const pendingTrainingsCount = pendingTrainings.filter((t) => (t.approval_status || 'pending') === 'pending').length;
  const pendingExperiencesCount = pendingExperiences.filter((e) => (e.approval_status || 'pending') === 'pending').length;
  const pendingProjectsCount = pendingProjects.filter((p) => (p.approval_status || 'pending') === 'pending').length;
  const pendingCertificatesCount = pendingCertificates.filter((c) => (c.approval_status || 'pending') === 'pending').length;
  const pendingSkillsCount = pendingSkills.filter((s) => (s.approval_status || 'pending') === 'pending').length;
  const pendingEducationCount = pendingEducation.filter((e) => (e.approval_status || 'pending') === 'pending').length;

  const currentTrainings = getCurrentPageData(filteredTrainings);
  const currentExperiences = getCurrentPageData(filteredExperiences);
  const currentProjects = getCurrentPageData(filteredProjects);
  const currentCertificates = getCurrentPageData(filteredCertificates);
  const currentSkills = getCurrentPageData(filteredSkills);
  const currentEducation = getCurrentPageData(filteredEducation);

  // Shared bits for a clean, modern look across all five tabs ---------------
  // (ported from School Admin Verifications.tsx — see SESSION_HANDOFF.md)

  const getInitials = (name) =>
    (name || 'U')
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join('') || 'U';

  const formatDate = (dateString) => {
    if (!dateString) return 'Not specified';
    const d = new Date(dateString);
    return isNaN(d.getTime()) ? 'Not specified' : d.toLocaleDateString();
  };

  const formatSubmissionDate = (date, fallbackDate) => {
    const dateToFormat = date || fallbackDate;
    if (!dateToFormat) return 'Not specified';
    const d = new Date(dateToFormat);
    return isNaN(d.getTime()) ? 'Not specified' : d.toLocaleDateString();
  };

  const StatusPill = ({ status }) => {
    const normalized = (status || 'pending').toLowerCase();
    const styles = {
      pending: 'border-amber-200 bg-amber-50 text-amber-700',
      approved: 'border-emerald-200 bg-emerald-50 text-emerald-700',
      rejected: 'border-rose-200 bg-rose-50 text-rose-700',
    };
    return (
      <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium capitalize ${styles[normalized] || styles.pending}`}>
        <Clock className="w-3 h-3" />
        {normalized}
      </span>
    );
  };

  const InfoRow = ({ icon: Icon, children }) => (
    <div className="flex items-center gap-2 text-sm text-gray-600">
      <Icon className="w-4 h-4 text-gray-400 flex-shrink-0" />
      <span className="truncate">{children}</span>
    </div>
  );

  const EmptyState = ({ icon: Icon, title, description }) => (
    <div className="rounded-xl border border-gray-200 bg-white p-12 text-center shadow-sm">
      <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-gray-50">
        <Icon className="w-8 h-8 text-gray-300" />
      </div>
      <h3 className="text-base font-semibold text-gray-700 mb-1">{title}</h3>
      <p className="text-sm text-gray-400">{description}</p>
    </div>
  );

  // Pagination Component
  const PaginationControls = ({ totalPages, currentPage, onPageChange }) => {
    if (totalPages <= 1) return null;

    return (
      <div className="flex items-center justify-between mt-6 px-1">
        <div className="text-sm text-gray-500">
          Page {currentPage} of {totalPages}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onPageChange(currentPage - 1)}
            disabled={currentPage === 1}
            className="flex items-center gap-1 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm font-medium text-gray-600 transition-colors hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ChevronLeft className="w-4 h-4" />
            Previous
          </button>

          {/* Page numbers */}
          <div className="flex items-center gap-1">
            {Array.from({ length: totalPages }, (_, i) => i + 1).map((page) => (
              <button
                type="button"
                key={page}
                onClick={() => onPageChange(page)}
                className={`h-8 w-8 rounded-lg text-sm font-medium transition-colors ${
                  page === currentPage
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'border border-gray-200 bg-white text-gray-600 hover:bg-gray-50'
                }`}
              >
                {page}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => onPageChange(currentPage + 1)}
            disabled={currentPage === totalPages}
            className="flex items-center gap-1 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm font-medium text-gray-600 transition-colors hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Next
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  };

  // Training Card Component
  const TrainingCard = ({ training }) => (
    <div className="flex h-full flex-col overflow-hidden rounded-xl border border-gray-100 bg-white shadow-sm transition-all hover:border-blue-100 hover:shadow-md">
      <div className="flex items-center justify-between gap-4 bg-blue-50/60 px-5 py-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-blue-100 text-sm font-semibold text-blue-600">
            {getInitials(getLearnerName(training))}
          </div>
          <h3 className="text-sm font-semibold text-gray-900 truncate">
            {getLearnerName(training)}
          </h3>
        </div>
        <div className="flex flex-shrink-0 items-center gap-2">
          <StatusPill status={training.approval_status} />
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-4 px-5 py-4">
        <div className="space-y-3">
          <InfoRow icon={Mail}>{getLearnerEmail(training)}</InfoRow>
          <InfoRow icon={Award}>{training.title}</InfoRow>
          {training.organization && (
            <div className="flex items-center gap-2 text-sm text-gray-600">
              <Building2 className="w-4 h-4 text-gray-400 flex-shrink-0" />
              <span className="truncate">{training.organization}</span>
              {training.organization.toLowerCase() === 'rareminds' && (
                <Badge className="bg-purple-50 text-purple-700 border border-purple-200 text-xs flex-shrink-0">
                  Rareminds Training
                </Badge>
              )}
            </div>
          )}
          {training.duration && <InfoRow icon={Calendar}>{training.duration}</InfoRow>}
          {!!training.hours_spent && training.hours_spent > 0 && (
            <InfoRow icon={Timer}>{training.hours_spent} hours</InfoRow>
          )}
        </div>

        {training.skills && training.skills.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {training.skills.slice(0, 3).map((skill, index) => {
              const skillName = typeof skill === 'string' ? skill : skill.name;
              return (
                <Badge key={index} variant="outline" className="text-xs border-gray-200 text-gray-600">
                  {skillName}
                </Badge>
              );
            })}
            {training.skills.length > 3 && (
              <Badge variant="outline" className="text-xs border-gray-200 text-gray-600">
                +{training.skills.length - 3} more
              </Badge>
            )}
          </div>
        )}

        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-3">
          <div className="flex items-center gap-1.5 text-xs text-gray-400">
            <Calendar className="h-3.5 w-3.5" />
            {formatSubmissionDate(training.created_at, training.start_date)}
          </div>
          <button
            type="button"
            onClick={() => handleTrainingAction('view', training)}
            className="flex flex-shrink-0 items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-blue-700"
          >
            <Eye className="w-4 h-4" />
            View Details
          </button>
        </div>
      </div>
    </div>
  );

  // Experience Card Component
  const ExperienceCard = ({ experience }) => (
    <div className="flex h-full flex-col overflow-hidden rounded-xl border border-gray-100 bg-white shadow-sm transition-all hover:border-blue-100 hover:shadow-md">
      <div className="flex items-center justify-between gap-4 bg-blue-50/60 px-5 py-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-blue-100 text-sm font-semibold text-blue-600">
            {getInitials(getLearnerName(experience))}
          </div>
          <h3 className="text-sm font-semibold text-gray-900 truncate">
            {getLearnerName(experience)}
          </h3>
        </div>
        <div className="flex flex-shrink-0 items-center gap-2">
          <StatusPill status={experience.approval_status} />
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-4 px-5 py-4">
        <div className="space-y-3">
          <InfoRow icon={Mail}>{getLearnerEmail(experience)}</InfoRow>
          <InfoRow icon={Briefcase}>{experience.role}</InfoRow>
          <InfoRow icon={Building2}>{experience.organization}</InfoRow>
          {experience.duration && <InfoRow icon={Calendar}>{experience.duration}</InfoRow>}
        </div>

        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-3">
          <div className="flex items-center gap-1.5 text-xs text-gray-400">
            <Calendar className="h-3.5 w-3.5" />
            {formatSubmissionDate(experience.created_at, experience.start_date)}
          </div>
          <button
            type="button"
            onClick={() => handleExperienceAction('view', experience)}
            className="flex flex-shrink-0 items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-blue-700"
          >
            <Eye className="w-4 h-4" />
            View Details
          </button>
        </div>
      </div>
    </div>
  );

  // Certificate Card Component
  const CertificateCard = ({ certificate }) => (
    <div className="flex h-full flex-col overflow-hidden rounded-xl border border-gray-100 bg-white shadow-sm transition-all hover:border-blue-100 hover:shadow-md">
      <div className="flex items-center justify-between gap-4 bg-blue-50/60 px-5 py-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-blue-100 text-sm font-semibold text-blue-600">
            {getInitials(getLearnerName(certificate))}
          </div>
          <h3 className="text-sm font-semibold text-gray-900 truncate">
            {getLearnerName(certificate)}
          </h3>
        </div>
        <div className="flex flex-shrink-0 items-center gap-2">
          <StatusPill status={certificate.approval_status} />
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-4 px-5 py-4">
        <div className="space-y-3">
          <InfoRow icon={Mail}>{getLearnerEmail(certificate)}</InfoRow>
          <InfoRow icon={Award}>{certificate.title}</InfoRow>
          {certificate.issuer && <InfoRow icon={Building2}>{certificate.issuer}</InfoRow>}
          {certificate.issued_on && (
            <InfoRow icon={Calendar}>Issued: {formatDate(certificate.issued_on)}</InfoRow>
          )}
        </div>

        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-3">
          <div className="flex items-center gap-1.5 text-xs text-gray-400">
            <Calendar className="h-3.5 w-3.5" />
            {formatSubmissionDate(certificate.created_at)}
          </div>
          <button
            type="button"
            onClick={() => handleCertificateAction('view', certificate)}
            className="flex flex-shrink-0 items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-blue-700"
          >
            <Eye className="w-4 h-4" />
            View Details
          </button>
        </div>
      </div>
    </div>
  );

  // Skill Card Component
  const SkillCard = ({ skill }) => (
    <div className="flex h-full flex-col overflow-hidden rounded-xl border border-gray-100 bg-white shadow-sm transition-all hover:border-blue-100 hover:shadow-md">
      <div className="flex items-center justify-between gap-4 bg-blue-50/60 px-5 py-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-blue-100 text-sm font-semibold text-blue-600">
            {getInitials(getLearnerName(skill))}
          </div>
          <h3 className="text-sm font-semibold text-gray-900 truncate">
            {getLearnerName(skill)}
          </h3>
        </div>
        <div className="flex flex-shrink-0 items-center gap-2">
          <StatusPill status={skill.approval_status} />
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-4 px-5 py-4">
        <div className="space-y-3">
          <InfoRow icon={Mail}>{getLearnerEmail(skill)}</InfoRow>
          <div className="flex items-center gap-2 text-sm text-gray-900 font-medium">
            <Zap className="w-4 h-4 text-gray-400 flex-shrink-0" />
            <span className="truncate">{skill.skill_name || skill.name}</span>
          </div>
          <div className="grid grid-cols-2 gap-3">
            {!!skill.level && <InfoRow icon={Award}>Level: {skill.level} / 5</InfoRow>}
            {skill.type && <InfoRow icon={FileText}>Type: {skill.type}</InfoRow>}
          </div>
          {skill.category && <InfoRow icon={Building2}>Category: {skill.category}</InfoRow>}
        </div>

        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-3">
          <div className="flex items-center gap-1.5 text-xs text-gray-400">
            <Calendar className="h-3.5 w-3.5" />
            {formatSubmissionDate(skill.created_at)}
          </div>
          <button
            type="button"
            onClick={() => handleSkillAction('view', skill)}
            className="flex flex-shrink-0 items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-blue-700"
          >
            <Eye className="w-4 h-4" />
            View Details
          </button>
        </div>
      </div>
    </div>
  );

  // Project Card Component
  const ProjectCard = ({ project }) => (
    <div className="flex h-full flex-col overflow-hidden rounded-xl border border-gray-100 bg-white shadow-sm transition-all hover:border-blue-100 hover:shadow-md">
      <div className="flex items-center justify-between gap-4 bg-blue-50/60 px-5 py-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-blue-100 text-sm font-semibold text-blue-600">
            {getInitials(getLearnerName(project))}
          </div>
          <h3 className="text-sm font-semibold text-gray-900 truncate">
            {getLearnerName(project)}
          </h3>
        </div>
        <div className="flex flex-shrink-0 items-center gap-2">
          <StatusPill status={project.approval_status} />
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-4 px-5 py-4">
        <div className="space-y-3">
          <InfoRow icon={Mail}>{getLearnerEmail(project)}</InfoRow>
          <div className="flex items-center gap-2 text-sm font-medium text-gray-900">
            <Zap className="w-4 h-4 text-gray-400 flex-shrink-0" />
            <span className="truncate">{project.title}</span>
          </div>
          {project.status && <InfoRow icon={Clock}>Status: {project.status}</InfoRow>}
        </div>

        {project.tech_stack && Array.isArray(project.tech_stack) && project.tech_stack.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-2 text-sm text-gray-600">
              <FileText className="w-4 h-4 text-gray-400 flex-shrink-0" />
              <span>Technologies:</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {project.tech_stack.slice(0, 3).map((tech, index) => {
                const techName = typeof tech === 'string' ? tech : tech.name;
                return (
                  <Badge key={index} variant="outline" className="text-xs border-gray-200 text-gray-600">
                    {techName}
                  </Badge>
                );
              })}
              {project.tech_stack.length > 3 && (
                <Badge variant="outline" className="text-xs border-gray-200 text-gray-600">
                  +{project.tech_stack.length - 3} more
                </Badge>
              )}
            </div>
          </div>
        )}

        {project.description && (
          <p className="text-sm text-gray-500 line-clamp-2">
            {project.description}
          </p>
        )}

        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-3">
          <div className="flex items-center gap-1.5 text-xs text-gray-400">
            <Calendar className="h-3.5 w-3.5" />
            {formatSubmissionDate(project.created_at, project.start_date)}
          </div>
          <button
            type="button"
            onClick={() => handleProjectAction('view', project)}
            className="flex flex-shrink-0 items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-blue-700"
          >
            <Eye className="w-4 h-4" />
            View Details
          </button>
        </div>
      </div>
    </div>
  );

  // Mobile Tab Menu Component
  const tabOptions = useMemo(() => [
    { value: 'trainings', label: 'Training', icon: BookOpen, count: pendingTrainingsCount },
    { value: 'experiences', label: 'Experience', icon: Briefcase, count: pendingExperiencesCount },
    { value: 'certificates', label: 'Certificate', icon: Award, count: pendingCertificatesCount },
    { value: 'skills', label: 'Skills', icon: Zap, count: pendingSkillsCount },
    { value: 'projects', label: 'Project', icon: Building2, count: pendingProjectsCount },
    { value: 'education', label: 'Education', icon: GraduationCap, count: pendingEducationCount },
  ], [
    pendingTrainingsCount,
    pendingExperiencesCount,
    pendingCertificatesCount,
    pendingSkillsCount,
    pendingProjectsCount,
    pendingEducationCount,
  ]);

  const MobileTabMenu = ({ activeTab, onTabChange }) => {
    const [open, setOpen] = useState(false);
    const active = tabOptions.find(t => t.value === activeTab);
    const ActiveIcon = active?.icon || BookOpen;

    return (
      <div className="lg:hidden relative mb-2">
        <button
          onClick={() => setOpen(o => !o)}
          aria-label="Toggle verification category menu"
          aria-expanded={open}
          aria-haspopup="true"
          className="flex items-center justify-between w-full rounded-xl border border-gray-200 bg-white px-4 py-3 font-medium text-gray-700 shadow-sm"
        >
          <div className="flex items-center gap-2">
            <ActiveIcon className="w-4 h-4 text-blue-600" />
            <span>{active?.label} ({active?.count ?? 0})</span>
          </div>
          <Menu className="w-5 h-5 text-gray-400" />
        </button>
        {open && (
          <div className="absolute z-50 w-full bg-white border border-gray-200 rounded-xl shadow-lg mt-1 overflow-hidden">
            {tabOptions.map(({ value, label, icon: Icon, count }) => (
              <button
                key={value}
                onClick={() => { onTabChange(value); setOpen(false); }}
                className={`flex items-center gap-3 w-full px-4 py-3 text-sm transition-colors hover:bg-gray-50 ${
                  activeTab === value ? 'bg-blue-50 text-blue-600 font-semibold' : 'text-gray-600'
                }`}
              >
                <Icon className="w-4 h-4" />
                {label} ({count})
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };

  const totalPending =
    pendingTrainingsCount + pendingExperiencesCount + pendingCertificatesCount + pendingSkillsCount + pendingProjectsCount + pendingEducationCount;

  const statCards = [
    { label: 'Pending Trainings', value: pendingTrainingsCount, icon: BookOpen, iconBg: 'bg-blue-50', iconColor: 'text-blue-600' },
    { label: 'Pending Experiences', value: pendingExperiencesCount, icon: Briefcase, iconBg: 'bg-green-50', iconColor: 'text-green-600' },
    { label: 'Pending Projects', value: pendingProjectsCount, icon: FileText, iconBg: 'bg-purple-50', iconColor: 'text-purple-600' },
    { label: 'Pending Certificates', value: pendingCertificatesCount, icon: Award, iconBg: 'bg-violet-50', iconColor: 'text-violet-600' },
    { label: 'Pending Skills', value: pendingSkillsCount, icon: Zap, iconBg: 'bg-teal-50', iconColor: 'text-teal-600' },
    { label: 'Pending Education', value: pendingEducationCount, icon: GraduationCap, iconBg: 'bg-indigo-50', iconColor: 'text-indigo-600' },
  ];

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 p-6">
        <div className="max-w-7xl mx-auto">
          <div className="flex items-center justify-center h-64">
            <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 p-6">
      <div className="max-w-7xl mx-auto">
        {/* Header */}
        <div className="mb-6">
          <h1 className="text-2xl font-bold text-gray-900">College Verifications</h1>
          <p className="text-sm text-gray-500 mt-1">
            Review and approve learner training and experience submissions
          </p>
        </div>

        {/* Stats Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 mb-6">
          {statCards.map(({ label, value, icon: Icon, iconBg, iconColor }) => (
            <div
              key={label}
              className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm transition-shadow hover:shadow-md"
            >
              <div className="flex items-center gap-3">
                <div className={`flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg ${iconBg}`}>
                  <Icon className={`w-5 h-5 ${iconColor}`} />
                </div>
                <p className="text-2xl font-semibold text-gray-900">{value}</p>
              </div>
              <p className="text-sm font-medium text-gray-500 mt-2">{label}</p>
            </div>
          ))}

          <div className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm transition-shadow hover:shadow-md">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg bg-orange-100">
                <AlertCircle className="w-5 h-5 text-orange-600" />
              </div>
              <p className="text-2xl font-semibold text-gray-900">{totalPending}</p>
            </div>
            <p className="text-sm font-medium text-gray-500 mt-2">Total Pending</p>
          </div>
        </div>

        {/* Tabs */}
        <Tabs value={activeTab} onValueChange={handleTabChange} className="space-y-6">
          {/* Desktop tabs */}
          <TabsList className="hidden lg:grid lg:grid-cols-6 w-full gap-0 bg-transparent p-0 rounded-none">
            <TabsTrigger
              value="trainings"
              className="group flex items-center justify-center gap-2 !bg-transparent !shadow-none !rounded-none border-b-2 border-transparent px-0.5 pb-3 text-sm font-medium text-gray-500 transition-colors hover:text-gray-700 data-[state=active]:border-blue-600 data-[state=active]:!text-blue-600"
            >
              <BookOpen className="w-4 h-4" />
              Training
              <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-semibold text-gray-500 group-data-[state=active]:bg-blue-50 group-data-[state=active]:text-blue-600">
                {pendingTrainingsCount}
              </span>
            </TabsTrigger>
            <TabsTrigger
              value="experiences"
              className="group flex items-center justify-center gap-2 !bg-transparent !shadow-none !rounded-none border-b-2 border-transparent px-0.5 pb-3 text-sm font-medium text-gray-500 transition-colors hover:text-gray-700 data-[state=active]:border-blue-600 data-[state=active]:!text-blue-600"
            >
              <Briefcase className="w-4 h-4" />
              Experience
              <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-semibold text-gray-500 group-data-[state=active]:bg-blue-50 group-data-[state=active]:text-blue-600">
                {pendingExperiencesCount}
              </span>
            </TabsTrigger>
            <TabsTrigger
              value="certificates"
              className="group flex items-center justify-center gap-2 !bg-transparent !shadow-none !rounded-none border-b-2 border-transparent px-0.5 pb-3 text-sm font-medium text-gray-500 transition-colors hover:text-gray-700 data-[state=active]:border-blue-600 data-[state=active]:!text-blue-600"
            >
              <Award className="w-4 h-4" />
              Certificate
              <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-semibold text-gray-500 group-data-[state=active]:bg-blue-50 group-data-[state=active]:text-blue-600">
                {pendingCertificatesCount}
              </span>
            </TabsTrigger>
            <TabsTrigger
              value="skills"
              className="group flex items-center justify-center gap-2 !bg-transparent !shadow-none !rounded-none border-b-2 border-transparent px-0.5 pb-3 text-sm font-medium text-gray-500 transition-colors hover:text-gray-700 data-[state=active]:border-blue-600 data-[state=active]:!text-blue-600"
            >
              <Zap className="w-4 h-4" />
              Skills
              <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-semibold text-gray-500 group-data-[state=active]:bg-blue-50 group-data-[state=active]:text-blue-600">
                {pendingSkillsCount}
              </span>
            </TabsTrigger>
            <TabsTrigger
              value="projects"
              className="group flex items-center justify-center gap-2 !bg-transparent !shadow-none !rounded-none border-b-2 border-transparent px-0.5 pb-3 text-sm font-medium text-gray-500 transition-colors hover:text-gray-700 data-[state=active]:border-blue-600 data-[state=active]:!text-blue-600"
            >
              <Building2 className="w-4 h-4" />
              Project
              <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-semibold text-gray-500 group-data-[state=active]:bg-blue-50 group-data-[state=active]:text-blue-600">
                {pendingProjectsCount}
              </span>
            </TabsTrigger>
            <TabsTrigger
              value="education"
              className="group flex items-center justify-center gap-2 !bg-transparent !shadow-none !rounded-none border-b-2 border-transparent px-0.5 pb-3 text-sm font-medium text-gray-500 transition-colors hover:text-gray-700 data-[state=active]:border-blue-600 data-[state=active]:!text-blue-600"
            >
              <GraduationCap className="w-4 h-4" />
              Education
              <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-semibold text-gray-500 group-data-[state=active]:bg-blue-50 group-data-[state=active]:text-blue-600">
                {pendingEducationCount}
              </span>
            </TabsTrigger>
          </TabsList>

          {/* Mobile tab dropdown */}
          <MobileTabMenu activeTab={activeTab} onTabChange={handleTabChange} />

          {/* Training Approvals Tab */}
          <TabsContent value="trainings" className="space-y-6">
            <FilterBar
              placeholder="Search trainings, learners, or organizations..."
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              viewMode={viewMode}
              onViewModeChange={setViewMode}
              statusFilter={statusFilter}
              onStatusFilterChange={setStatusFilter}
            />

            {filteredTrainings.length === 0 ? (
              <EmptyState
                icon={BookOpen}
                title={searchQuery || statusFilter !== 'all' ? 'No trainings found' : 'No Pending Training Approvals'}
                description={
                  searchQuery || statusFilter !== 'all'
                    ? 'Try adjusting your search or filter criteria'
                    : 'All training submissions have been reviewed. New submissions will appear here.'
                }
              />
            ) : (
              <>
                <div className={viewMode === 'grid'
                  ? "grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6"
                  : "space-y-4"
                }>
                  {currentTrainings.map((training) => (
                    <TrainingCard key={training.id} training={training} />
                  ))}
                </div>
                <PaginationControls
                  totalPages={getTotalPages(filteredTrainings)}
                  currentPage={currentPage}
                  onPageChange={handlePageChange}
                />
              </>
            )}
          </TabsContent>

          {/* Experience Approvals Tab */}
          <TabsContent value="experiences" className="space-y-6">
            <FilterBar
              placeholder="Search experiences, learners, or organizations..."
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              viewMode={viewMode}
              onViewModeChange={setViewMode}
              statusFilter={statusFilter}
              onStatusFilterChange={setStatusFilter}
            />

            {filteredExperiences.length === 0 ? (
              <EmptyState
                icon={Briefcase}
                title={searchQuery || statusFilter !== 'all' ? 'No experiences found' : 'No Pending Experience Approvals'}
                description={
                  searchQuery || statusFilter !== 'all'
                    ? 'Try adjusting your search or filter criteria'
                    : 'All experience submissions have been reviewed. New submissions will appear here.'
                }
              />
            ) : (
              <>
                <div className={viewMode === 'grid'
                  ? "grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6"
                  : "space-y-4"
                }>
                  {currentExperiences.map((experience) => (
                    <ExperienceCard key={experience.id} experience={experience} />
                  ))}
                </div>
                <PaginationControls
                  totalPages={getTotalPages(filteredExperiences)}
                  currentPage={currentPage}
                  onPageChange={handlePageChange}
                />
              </>
            )}
          </TabsContent>

          {/* Certificate Verification Tab */}
          <TabsContent value="certificates" className="space-y-6">
            <FilterBar
              placeholder="Search certificates, learners, or issuers..."
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              viewMode={viewMode}
              onViewModeChange={setViewMode}
              statusFilter={statusFilter}
              onStatusFilterChange={setStatusFilter}
            />

            {filteredCertificates.length === 0 ? (
              <EmptyState
                icon={Award}
                title={searchQuery || statusFilter !== 'all' ? 'No certificates found' : 'No Pending Certificate Verifications'}
                description={
                  searchQuery || statusFilter !== 'all'
                    ? 'Try adjusting your search or filter criteria'
                    : 'All certificate submissions have been reviewed. New submissions will appear here.'
                }
              />
            ) : (
              <>
                <div className={viewMode === 'grid'
                  ? "grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6"
                  : "space-y-4"
                }>
                  {currentCertificates.map((certificate) => (
                    <CertificateCard key={certificate.id} certificate={certificate} />
                  ))}
                </div>
                <PaginationControls
                  totalPages={getTotalPages(filteredCertificates)}
                  currentPage={currentPage}
                  onPageChange={handlePageChange}
                />
              </>
            )}
          </TabsContent>

          {/* Skills Verification Tab */}
          <TabsContent value="skills" className="space-y-6">
            <FilterBar
              placeholder="Search skills, learners, or categories..."
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              viewMode={viewMode}
              onViewModeChange={setViewMode}
              statusFilter={statusFilter}
              onStatusFilterChange={setStatusFilter}
            />

            {filteredSkills.length === 0 ? (
              <EmptyState
                icon={Zap}
                title={searchQuery || statusFilter !== 'all' ? 'No skills found' : 'No Pending Skill Verifications'}
                description={
                  searchQuery || statusFilter !== 'all'
                    ? 'Try adjusting your search or filter criteria'
                    : 'All skill submissions have been reviewed. New submissions will appear here.'
                }
              />
            ) : (
              <>
                <div className={viewMode === 'grid'
                  ? "grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6"
                  : "space-y-4"
                }>
                  {currentSkills.map((skill) => (
                    <SkillCard key={skill.id} skill={skill} />
                  ))}
                </div>
                <PaginationControls
                  totalPages={getTotalPages(filteredSkills)}
                  currentPage={currentPage}
                  onPageChange={handlePageChange}
                />
              </>
            )}
          </TabsContent>

          {/* Project Approvals Tab */}
          <TabsContent value="projects" className="space-y-6">
            <FilterBar
              placeholder="Search projects, learners, or organizations..."
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              viewMode={viewMode}
              onViewModeChange={setViewMode}
              statusFilter={statusFilter}
              onStatusFilterChange={setStatusFilter}
            />

            {filteredProjects.length === 0 ? (
              <EmptyState
                icon={Building2}
                title={searchQuery || statusFilter !== 'all' ? 'No projects found' : 'No Pending Project Approvals'}
                description={
                  searchQuery || statusFilter !== 'all'
                    ? 'Try adjusting your search or filter criteria'
                    : 'All project submissions have been reviewed. New submissions will appear here.'
                }
              />
            ) : (
              <>
                <div className={viewMode === 'grid'
                  ? "grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6"
                  : "space-y-4"
                }>
                  {currentProjects.map((project) => (
                    <ProjectCard
                      key={project.project_id || project.id || `${project.learner_id || 'unknown'}-${project.created_at}`}
                      project={project}
                    />
                  ))}
                </div>
                <PaginationControls
                  totalPages={getTotalPages(filteredProjects)}
                  currentPage={currentPage}
                  onPageChange={handlePageChange}
                />
              </>
            )}
          </TabsContent>

          {/* Education Verification Tab */}
          <TabsContent value="education" className="space-y-6">
            <FilterBar
              placeholder="Search education, learners, or institutions..."
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              viewMode={viewMode}
              onViewModeChange={setViewMode}
              statusFilter={statusFilter}
              onStatusFilterChange={setStatusFilter}
            />

            {filteredEducation.length === 0 ? (
              <EmptyState
                icon={GraduationCap}
                title={searchQuery || statusFilter !== 'all' ? 'No education records found' : 'No Pending Education Verifications'}
                description={
                  searchQuery || statusFilter !== 'all'
                    ? 'Try adjusting your search or filter criteria'
                    : 'All education submissions have been reviewed. New submissions will appear here.'
                }
              />
            ) : (
              <>
                <div className={viewMode === 'grid'
                  ? "grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6"
                  : "space-y-4"
                }>
                  {currentEducation.map((education) => (
                    <EducationCard
                      key={education.id}
                      education={education}
                      onView={(item) => handleEducationAction('view', item)}
                      formatSubmissionDate={formatSubmissionDate}
                    />
                  ))}
                </div>
                <PaginationControls
                  totalPages={getTotalPages(filteredEducation)}
                  currentPage={currentPage}
                  onPageChange={handlePageChange}
                />
              </>
            )}
          </TabsContent>
        </Tabs>

        {/* Training Details Modal */}
        <TrainingDetailsModal
          key={selectedTraining?.id ?? 'none'}
          training={selectedTraining}
          isOpen={showTrainingModal}
          onClose={() => {
            setShowTrainingModal(false);
            setSelectedTraining(null);
          }}
          onAction={handleTrainingAction}
          currentUserId={user?.id}
        />

        {/* Experience Details Modal */}
        <ExperienceDetailsModal
          key={selectedExperience?.id ?? 'none'}
          experience={selectedExperience}
          isOpen={showExperienceModal}
          onClose={() => {
            setShowExperienceModal(false);
            setSelectedExperience(null);
          }}
          onAction={handleExperienceAction}
          currentUserId={user?.id}
        />

        {/* Project Details Modal */}
        <ProjectDetailsModal
          key={selectedProject?.id ?? 'none'}
          project={selectedProject}
          isOpen={showProjectModal}
          onClose={() => {
            setShowProjectModal(false);
            setSelectedProject(null);
          }}
          onAction={handleProjectAction}
          currentUserId={user?.id}
        />

        {/* Certificate Details Modal */}
        <CertificateDetailsModal
          key={selectedCertificate?.id ?? 'none'}
          certificate={selectedCertificate}
          isOpen={showCertificateModal}
          onClose={() => {
            setShowCertificateModal(false);
            setSelectedCertificate(null);
          }}
          onAction={handleCertificateAction}
          currentUserId={user?.id}
        />

        {/* Skill Details Modal */}
        <SkillDetailsModal
          key={selectedSkill?.id ?? 'none'}
          skill={selectedSkill}
          isOpen={showSkillModal}
          onClose={() => {
            setShowSkillModal(false);
            setSelectedSkill(null);
          }}
          onAction={handleSkillAction}
          currentUserId={user?.id}
        />

        {/* Education Details Modal */}
        <EducationDetailsModal
          key={selectedEducation?.id ?? 'none'}
          education={selectedEducation}
          isOpen={showEducationModal}
          onClose={() => {
            setShowEducationModal(false);
            setSelectedEducation(null);
          }}
          onAction={handleEducationAction}
          currentUserId={user?.id}
          approvalAuthority="college_admin"
        />
      </div>
    </div>
  );
};

export default CollegeVerifications;
