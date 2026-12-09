import React, { useState, useEffect, useMemo } from 'react';
import { Badge } from '@/shared/ui/Badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/shared/ui/tabs';
import { toast } from 'react-hot-toast';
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
  FileText,
  Zap,
  GraduationCap,
  Menu
} from 'lucide-react';
import { getLogger } from '@/shared/config/logging';

const logger = getLogger('school-admin-verifications');

import { SchoolAdminNotificationService, PendingItem } from '@/features/school-admin';
import { 
  TrainingDetailsModal, 
  ExperienceDetailsModal, 
  ProjectDetailsModal,
  CertificateDetailsModal,
  SkillDetailsModal,
  EducationDetailsModal,
  EducationCard
} from '@/features/school-admin';
import { apiPost } from '@/shared/api/apiClient';

import { useUser } from '@/shared/model/authStore';

// Search / view-mode / status filter bar shared by every tab. Declared at module
// scope (not inside Verifications) so it keeps a stable component identity across
// renders — defining it inside the component body would make React remount the
// <input> on every keystroke (a new render = a new FilterBar function = a new
// component type to React), which destroys focus and cursor position each time.
const FilterBar: React.FC<{
  placeholder: string;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  viewMode: string;
  onViewModeChange: (mode: string) => void;
  statusFilter: string;
  onStatusFilterChange: (status: string) => void;
}> = ({ placeholder, searchQuery, onSearchChange, viewMode, onViewModeChange, statusFilter, onStatusFilterChange }) => (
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

const Verifications: React.FC = () => {
  const user = useUser();
  const [activeTab, setActiveTab] = useState<"trainings" | "experiences" | "certificates" | "skills" | "projects" | "education">("trainings");
  const [schoolId, setSchoolId] = useState<string | undefined>(undefined);
  const [pendingTrainings, setPendingTrainings] = useState<PendingItem[]>([]);
  const [pendingExperiences, setPendingExperiences] = useState<PendingItem[]>([]);
  const [pendingCertificates, setPendingCertificates] = useState<PendingItem[]>([]);
  const [pendingSkills, setPendingSkills] = useState<PendingItem[]>([]);
  const [pendingProjects, setPendingProjects] = useState<PendingItem[]>([]);
  const [pendingEducation, setPendingEducation] = useState<PendingItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [selectedTraining, setSelectedTraining] = useState<PendingItem | null>(null);
  const [selectedExperience, setSelectedExperience] = useState<PendingItem | null>(null);
  const [selectedCertificate, setSelectedCertificate] = useState<PendingItem | null>(null);
  const [selectedSkill, setSelectedSkill] = useState<PendingItem | null>(null);
  const [selectedProject, setSelectedProject] = useState<PendingItem | null>(null);
  const [selectedEducation, setSelectedEducation] = useState<PendingItem | null>(null);
  const [showTrainingModal, setShowTrainingModal] = useState(false);
  const [showExperienceModal, setShowExperienceModal] = useState(false);
  const [showCertificateModal, setShowCertificateModal] = useState(false);
  const [showSkillModal, setShowSkillModal] = useState(false);
  const [showProjectModal, setShowProjectModal] = useState(false);
  const [showEducationModal, setShowEducationModal] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  
  // Pagination state
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 6;
  
  // Search and filter state
  const [viewMode, setViewMode] = useState('grid'); // 'grid' or 'list'

  // Reset to page 1 whenever the search text or status filter changes, so a
  // narrowed result set can't leave the view stranded on a now-nonexistent page.
  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, statusFilter]);

  // Get school ID
  useEffect(() => {
    const getSchoolId = async () => {
      logger.info('Getting school ID for user', { hasUser: !!user });
      
      if (!user) {
        logger.warn('No user available');
        return;
      }

      // Check for school_id property with runtime validation
      if (user && typeof user === 'object' && 'school_id' in user) {
        const schoolId = (user as Record<string, unknown>).school_id;
        if (typeof schoolId === 'string') {
          logger.info('Found user.school_id', { schoolId });
          setSchoolId(schoolId);
          return;
        }
      }

      logger.info('user.school_id not found, checking school_educators table');
      
      try {
        interface SchoolIdResponse {
          data?: {
            schoolId?: string;
          };
        }
        const resp: SchoolIdResponse = await apiPost('/school-admin/actions', { action: 'fetchSchoolId' });
        if (resp.data?.schoolId) {
          logger.info('Found school_id', { schoolId: resp.data.schoolId });
          setSchoolId(resp.data.schoolId);
        } else {
          logger.warn('No school_id found');
          setSchoolId(undefined);
        }
      } catch (err) {
        logger.error('Failed to fetch school_id', err instanceof Error ? err : new Error(String(err)));
        setSchoolId(undefined);
      }
    };

    getSchoolId();
  }, [user]);

  // Fetch all categories once the school ID is available, so tab switches are
  // instant (no refetch) and the stat cards always reflect every category,
  // not just the tab that happens to be active.
  useEffect(() => {
    if (!schoolId) return;

    let cancelled = false;
    const fetchAllPendingData = async () => {
      setInitialLoading(true);
      await Promise.all([
        fetchTrainingData(),
        fetchExperienceData(),
        fetchCertificateData(),
        fetchSkillData(),
        fetchProjectData(),
        fetchEducationData(),
      ]);
      if (!cancelled) setInitialLoading(false);
    };

    fetchAllPendingData();
    return () => {
      cancelled = true;
    };
  }, [schoolId]);

  const fetchTrainingData = async () => {
    if (!schoolId) return;
    
    setLoading(true);
    try {
      logger.info('Fetching trainings for school', { schoolId });
      const pendingData = await SchoolAdminNotificationService.getPendingTrainings(schoolId);
      logger.info('Received training data', { count: pendingData?.length || 0 });
      setPendingTrainings(pendingData || []);
    } catch (error) {
      logger.error('Error fetching training data', error instanceof Error ? error : new Error(String(error)));
      toast.error("Failed to load training data");
    } finally {
      setLoading(false);
    }
  };

  const fetchExperienceData = async () => {
    if (!schoolId) return;
    
    setLoading(true);
    try {
      logger.info('Fetching experiences for school', { schoolId });
      const pendingData = await SchoolAdminNotificationService.getPendingExperiences(schoolId);
      logger.info('Received experience data', { count: pendingData?.length || 0 });
      setPendingExperiences(pendingData || []);
    } catch (error) {
      logger.error('Error fetching experience data', error instanceof Error ? error : new Error(String(error)));
      toast.error("Failed to load experience data");
    } finally {
      setLoading(false);
    }
  };

  const fetchCertificateData = async () => {
    if (!schoolId) return;
    
    setLoading(true);
    try {
      logger.info('Fetching certificates for school', { schoolId });
      const pendingData = await SchoolAdminNotificationService.getPendingCertificates(schoolId);
      logger.info('Received certificate data', { count: pendingData?.length || 0 });
      setPendingCertificates(pendingData || []);
    } catch (error) {
      logger.error('Error fetching certificate data', error instanceof Error ? error : new Error(String(error)));
      toast.error("Failed to load certificate data");
    } finally {
      setLoading(false);
    }
  };

  const fetchSkillData = async () => {
    if (!schoolId) return;
    
    setLoading(true);
    try {
      logger.info('Fetching skills for school', { schoolId });
      const pendingData = await SchoolAdminNotificationService.getPendingSkills(schoolId);
      logger.info('Received skill data', { count: pendingData?.length || 0 });
      setPendingSkills(pendingData || []);
    } catch (error) {
      logger.error('Error fetching skill data', error instanceof Error ? error : new Error(String(error)));
      toast.error("Failed to load skill data");
    } finally {
      setLoading(false);
    }
  };

  const fetchProjectData = async () => {
    logger.info('fetchProjectData called', { schoolId, hasUser: !!user });
    
    if (!schoolId) {
      logger.warn('No schoolId available, cannot fetch projects');
      return;
    }
    
    setLoading(true);
    try {
      logger.info('Fetching projects for school', { schoolId });
      const pendingData = await SchoolAdminNotificationService.getPendingProjects(schoolId);
      logger.info('Received project data', { count: pendingData?.length || 0 });
      setPendingProjects(pendingData || []);
    } catch (error) {
      logger.error('Error fetching project data', error instanceof Error ? error : new Error(String(error)));
      toast.error("Failed to load project data");
    } finally {
      setLoading(false);
    }
  };

  const fetchEducationData = async () => {
    if (!schoolId) return;

    setLoading(true);
    try {
      logger.info('Fetching education for school', { schoolId });
      const pendingData = await SchoolAdminNotificationService.getPendingEducation(schoolId);
      logger.info('Received education data', { count: pendingData?.length || 0 });
      setPendingEducation(pendingData || []);
    } catch (error) {
      logger.error('Error fetching education data', error instanceof Error ? error : new Error(String(error)));
      toast.error("Failed to load education data");
    } finally {
      setLoading(false);
    }
  };

  const handleTrainingAction = async (action: string, training: PendingItem) => {
    if (action === 'view') {
      setSelectedTraining(training);
      setShowTrainingModal(true);
    } else if (action === 'approved' || action === 'rejected') {
      await fetchTrainingData(); // Refresh data and wait for completion
      // Note: success toast is already shown in the modal
    }
  };

  const handleExperienceAction = async (action: string, experience: PendingItem) => {
    if (action === 'view') {
      setSelectedExperience(experience);
      setShowExperienceModal(true);
    } else if (action === 'approved' || action === 'rejected') {
      await fetchExperienceData(); // Refresh data and wait for completion
      // Note: success toast is already shown in the modal
    }
  };

  const handleCertificateAction = async (action: string, certificate: PendingItem) => {
    if (action === 'view') {
      setSelectedCertificate(certificate);
      setShowCertificateModal(true);
    } else if (action === 'approved' || action === 'rejected') {
      await fetchCertificateData(); // Refresh data and wait for completion
      // Note: success toast is already shown in the modal
    }
  };

  const handleSkillAction = async (action: string, skill: PendingItem) => {
    if (action === 'view') {
      setSelectedSkill(skill);
      setShowSkillModal(true);
    } else if (action === 'approved' || action === 'rejected') {
      await fetchSkillData(); // Refresh data and wait for completion
      // Note: success toast is already shown in the modal
    }
  };

  const handleProjectAction = async (action: string, project: PendingItem) => {
    if (action === 'view') {
      setSelectedProject(project);
      setShowProjectModal(true);
    } else if (action === 'approved' || action === 'rejected') {
      await fetchProjectData(); // Refresh data and wait for completion
      // Note: success toast is already shown in the modal
    }
  };

  const handleEducationAction = async (action: string, education: PendingItem) => {
    if (action === 'view') {
      setSelectedEducation(education);
      setShowEducationModal(true);
    } else if (action === 'approved' || action === 'rejected') {
      await fetchEducationData();
    }
  };

  const formatDate = (dateString: string) => {
    if (!dateString) return 'Not specified';
    return new Date(dateString).toLocaleDateString();
  };

  // Safe date formatter that handles null/undefined/invalid dates
  const formatSubmissionDate = (date?: string | null, fallbackDate?: string | null): string => {
    const dateToFormat = date || fallbackDate;
    if (!dateToFormat) return 'Not specified';
    const d = new Date(dateToFormat);
    return isNaN(d.getTime()) ? 'Not specified' : d.toLocaleDateString();
  };

  // Pagination helper functions
  const getCurrentPageData = (data: PendingItem[]) => {
    const startIndex = (currentPage - 1) * itemsPerPage;
    const endIndex = startIndex + itemsPerPage;
    return data.slice(startIndex, endIndex);
  };

  const getTotalPages = (data: PendingItem[]) => {
    return Math.ceil(data.length / itemsPerPage);
  };

  const handlePageChange = (page: number) => {
    setCurrentPage(page);
  };

  const handleTabChange = (tab: string) => {
    // Type-safe tab validation
    const validTabs = ['trainings', 'experiences', 'certificates', 'skills', 'projects', 'education'] as const;
    type ValidTab = typeof validTabs[number];
    
    // Proper type guard - check includes on readonly string array
    if ((validTabs as readonly string[]).includes(tab)) {
      setActiveTab(tab as ValidTab);
      setCurrentPage(1); // Reset to first page when changing tabs
      setSearchQuery(''); // Reset search when changing tabs
      setStatusFilter('all'); // Reset filter when changing tabs
    } else {
      console.warn(`Invalid tab: ${tab}`);
    }
  };

  // Filter functions
  const getFilteredTrainings = () => {
    return pendingTrainings.filter(training => {
      const matchesSearch = (training.title || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                           (training.learner_name || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                           (training.learner_email || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                           (training.organization || '').toLowerCase().includes(searchQuery.toLowerCase());
      
      const matchesStatus = statusFilter === 'all' || training.approval_status === statusFilter;
      
      return matchesSearch && matchesStatus;
    });
  };

  const getFilteredExperiences = () => {
    return pendingExperiences.filter(experience => {
      const matchesSearch = (experience.role || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                           (experience.learner_name || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                           (experience.learner_email || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                           (experience.organization || '').toLowerCase().includes(searchQuery.toLowerCase());
      
      const matchesStatus = statusFilter === 'all' || experience.approval_status === statusFilter;
      
      return matchesSearch && matchesStatus;
    });
  };

  const getFilteredCertificates = () => {
    return pendingCertificates.filter(certificate => {
      const matchesSearch = (certificate.title || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                           (certificate.learner_name || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                           (certificate.learner_email || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                           (certificate.issuer || certificate.organization || '').toLowerCase().includes(searchQuery.toLowerCase());
      
      const matchesStatus = statusFilter === 'all' || certificate.approval_status === statusFilter;
      
      return matchesSearch && matchesStatus;
    });
  };

  const getFilteredSkills = () => {
    return pendingSkills.filter(skill => {
      const matchesSearch = (skill.skill_name || skill.name || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                           (skill.learner_name || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                           (skill.learner_email || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                           (skill.category || '').toLowerCase().includes(searchQuery.toLowerCase());
      
      const matchesStatus = statusFilter === 'all' || skill.approval_status === statusFilter;
      
      return matchesSearch && matchesStatus;
    });
  };

  const getFilteredProjects = () => {
    return pendingProjects.filter(project => {
      const matchesSearch = (project.title || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                           (project.learner_name || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                           (project.learner_email || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                           (project.organization || '').toLowerCase().includes(searchQuery.toLowerCase());
      
      const matchesStatus = statusFilter === 'all' || project.approval_status === statusFilter;
      
      return matchesSearch && matchesStatus;
    });
  };

  // Get current page data for each tab (with filtering)
  const filteredTrainings = getFilteredTrainings();
  const filteredExperiences = getFilteredExperiences();
  const filteredCertificates = getFilteredCertificates();
  const filteredSkills = getFilteredSkills();
  const filteredProjects = getFilteredProjects();

  const filteredEducation = pendingEducation.filter(edu => {
    const matchesSearch = (edu.degree || edu.level || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                         (edu.learner_name || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                         (edu.learner_email || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                         (edu.university || edu.school_name || '').toLowerCase().includes(searchQuery.toLowerCase());
    const matchesStatus = statusFilter === 'all' || edu.approval_status === statusFilter;
    return matchesSearch && matchesStatus;
  });
  
  // Pending-only counts for the KPI cards and tab badges. The pendingX arrays
  // now hold every status for the school (not just 'pending'), since the
  // backend's get-pending-* actions were widened to support the Approved/
  // Rejected status filter, so these counts must be derived explicitly rather
  // than using the raw array lengths.
  const pendingTrainingsCount = pendingTrainings.filter((t) => t.approval_status === 'pending').length;
  const pendingExperiencesCount = pendingExperiences.filter((e) => e.approval_status === 'pending').length;
  const pendingCertificatesCount = pendingCertificates.filter((c) => c.approval_status === 'pending').length;
  const pendingSkillsCount = pendingSkills.filter((s) => s.approval_status === 'pending').length;
  const pendingProjectsCount = pendingProjects.filter((p) => p.approval_status === 'pending').length;
  const pendingEducationCount = pendingEducation.filter((e) => e.approval_status === 'pending').length;

  const currentTrainings = getCurrentPageData(filteredTrainings);
  const currentExperiences = getCurrentPageData(filteredExperiences);
  const currentCertificates = getCurrentPageData(filteredCertificates);
  const currentSkills = getCurrentPageData(filteredSkills);
  const currentProjects = getCurrentPageData(filteredProjects);
  const currentEducation = getCurrentPageData(filteredEducation);

  // Shared bits for a clean, modern look across all five tabs ---------------

  const getInitials = (name?: string) =>
    (name || 'U')
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join('') || 'U';

  const StatusPill = ({ status }: { status?: string }) => {
    const normalized = (status || 'pending').toLowerCase();
    const styles: Record<string, string> = {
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

  const InfoRow = ({ icon: Icon, children }: { icon: React.ElementType; children: React.ReactNode }) => (
    <div className="flex items-center gap-2 text-sm text-gray-600">
      <Icon className="w-4 h-4 text-gray-400 flex-shrink-0" />
      <span className="truncate">{children}</span>
    </div>
  );

  const EmptyState = ({
    icon: Icon,
    title,
    description,
  }: {
    icon: React.ElementType;
    title: string;
    description: string;
  }) => (
    <div className="rounded-xl border border-gray-200 bg-white p-12 text-center shadow-sm">
      <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-gray-50">
        <Icon className="w-8 h-8 text-gray-300" />
      </div>
      <h3 className="text-base font-semibold text-gray-700 mb-1">{title}</h3>
      <p className="text-sm text-gray-400">{description}</p>
    </div>
  );

  // Pagination Component
  const PaginationControls = ({ totalPages, currentPage, onPageChange }: { totalPages: number, currentPage: number, onPageChange: (page: number) => void }) => {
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
  const TrainingCard = ({ training }: { training: PendingItem }) => (
    <div className="flex h-full flex-col overflow-hidden rounded-xl border border-gray-100 bg-white shadow-sm transition-all hover:border-blue-100 hover:shadow-md">
      <div className="flex items-center justify-between gap-4 bg-blue-50/60 px-5 py-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-blue-100 text-sm font-semibold text-blue-600">
            {getInitials(training.learner_name)}
          </div>
          <h3 className="text-sm font-semibold text-gray-900 truncate">
            {training.learner_name || 'Unknown Learner'}
          </h3>
        </div>
        <div className="flex flex-shrink-0 items-center gap-2">
          <StatusPill status={training.approval_status} />
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-4 px-5 py-4">
        <div className="space-y-3">
          <InfoRow icon={Mail}>{training.learner_email || 'No email'}</InfoRow>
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
            {training.skills.slice(0, 3).map((skill, index: number) => {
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
  const ExperienceCard = ({ experience }: { experience: PendingItem }) => (
    <div className="flex h-full flex-col overflow-hidden rounded-xl border border-gray-100 bg-white shadow-sm transition-all hover:border-blue-100 hover:shadow-md">
      <div className="flex items-center justify-between gap-4 bg-blue-50/60 px-5 py-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-blue-100 text-sm font-semibold text-blue-600">
            {getInitials(experience.learner_name)}
          </div>
          <h3 className="text-sm font-semibold text-gray-900 truncate">
            {experience.learner_name || 'Unknown Learner'}
          </h3>
        </div>
        <div className="flex flex-shrink-0 items-center gap-2">
          <StatusPill status={experience.approval_status} />
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-4 px-5 py-4">
        <div className="space-y-3">
          <InfoRow icon={Mail}>{experience.learner_email || 'No email'}</InfoRow>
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
  const CertificateCard = ({ certificate }: { certificate: PendingItem }) => (
    <div className="flex h-full flex-col overflow-hidden rounded-xl border border-gray-100 bg-white shadow-sm transition-all hover:border-blue-100 hover:shadow-md">
      <div className="flex items-center justify-between gap-4 bg-blue-50/60 px-5 py-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-blue-100 text-sm font-semibold text-blue-600">
            {getInitials(certificate.learner_name)}
          </div>
          <h3 className="text-sm font-semibold text-gray-900 truncate">
            {certificate.learner_name || 'Unknown Learner'}
          </h3>
        </div>
        <div className="flex flex-shrink-0 items-center gap-2">
          <StatusPill status={certificate.approval_status} />
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-4 px-5 py-4">
        <div className="space-y-3">
          <InfoRow icon={Mail}>{certificate.learner_email || 'No email'}</InfoRow>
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
  const SkillCard = ({ skill }: { skill: PendingItem }) => (
    <div className="flex h-full flex-col overflow-hidden rounded-xl border border-gray-100 bg-white shadow-sm transition-all hover:border-blue-100 hover:shadow-md">
      <div className="flex items-center justify-between gap-4 bg-blue-50/60 px-5 py-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-blue-100 text-sm font-semibold text-blue-600">
            {getInitials(skill.learner_name)}
          </div>
          <h3 className="text-sm font-semibold text-gray-900 truncate">
            {skill.learner_name || 'Unknown Learner'}
          </h3>
        </div>
        <div className="flex flex-shrink-0 items-center gap-2">
          <StatusPill status={skill.approval_status} />
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-4 px-5 py-4">
        <div className="space-y-3">
          <InfoRow icon={Mail}>{skill.learner_email || 'No email'}</InfoRow>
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
  const ProjectCard = ({ project }: { project: PendingItem }) => (
    <div className="flex h-full flex-col overflow-hidden rounded-xl border border-gray-100 bg-white shadow-sm transition-all hover:border-blue-100 hover:shadow-md">
      <div className="flex items-center justify-between gap-4 bg-blue-50/60 px-5 py-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-blue-100 text-sm font-semibold text-blue-600">
            {getInitials(project.learner_name)}
          </div>
          <h3 className="text-sm font-semibold text-gray-900 truncate">
            {project.learner_name || 'Unknown Learner'}
          </h3>
        </div>
        <div className="flex flex-shrink-0 items-center gap-2">
          <StatusPill status={project.approval_status} />
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-4 px-5 py-4">
        <div className="space-y-3">
          <InfoRow icon={Mail}>{project.learner_email || 'No email'}</InfoRow>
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
              {project.tech_stack.slice(0, 3).map((tech, index: number) => {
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
    { value: 'trainings' as const, label: 'Training', icon: BookOpen, count: pendingTrainingsCount },
    { value: 'experiences' as const, label: 'Experience', icon: Briefcase, count: pendingExperiencesCount },
    { value: 'certificates' as const, label: 'Certificate', icon: Award, count: pendingCertificatesCount },
    { value: 'skills' as const, label: 'Skills', icon: Zap, count: pendingSkillsCount },
    { value: 'projects' as const, label: 'Project', icon: Building2, count: pendingProjectsCount },
    { value: 'education' as const, label: 'Education', icon: GraduationCap, count: pendingEducationCount },
  ], [
  pendingTrainingsCount,
  pendingExperiencesCount,
  pendingCertificatesCount,
  pendingSkillsCount,
  pendingProjectsCount,
  pendingEducationCount,
]);

  const MobileTabMenu: React.FC<{ activeTab: string; onTabChange: (tab: string) => void }> = ({ activeTab, onTabChange }) => {
    const [open, setOpen] = React.useState(false);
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

  const statCards: { label: string; value: number; icon: React.ElementType; iconBg: string; iconColor: string }[] = [
    { label: 'Pending Trainings', value: pendingTrainingsCount, icon: BookOpen, iconBg: 'bg-blue-50', iconColor: 'text-blue-600' },
    { label: 'Pending Experiences', value: pendingExperiencesCount, icon: Briefcase, iconBg: 'bg-green-50', iconColor: 'text-green-600' },
    { label: 'Pending Projects', value: pendingProjectsCount, icon: FileText, iconBg: 'bg-purple-50', iconColor: 'text-purple-600' },
    { label: 'Pending Certificates', value: pendingCertificatesCount, icon: Award, iconBg: 'bg-violet-50', iconColor: 'text-violet-600' },
    { label: 'Pending Skills', value: pendingSkillsCount, icon: Zap, iconBg: 'bg-teal-50', iconColor: 'text-teal-600' },
    { label: 'Pending Education', value: pendingEducationCount, icon: GraduationCap, iconBg: 'bg-indigo-50', iconColor: 'text-indigo-600' },
  ];

  if (initialLoading) {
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
          <h1 className="text-2xl font-bold text-gray-900">School Verifications</h1>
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
          approvalAuthority="school_admin"
        />
      </div>
    </div>
  );
};

export default Verifications;
