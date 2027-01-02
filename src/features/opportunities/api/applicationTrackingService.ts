import { getLogger } from '@/shared/config/logging';
import { apiPost } from '@/shared/api/apiClient';

const logger = getLogger('applicationTrackingService');

export interface ApplicationTrackingData {
  id: string;
  learner_id: string;
  opportunity_id: string;
  application_status: 'applied' | 'viewed' | 'under_review' | 'interview_scheduled' | 'interviewed' | 'offer_received' | 'accepted' | 'rejected' | 'withdrawn';
  applied_at: string;
  updated_at: string;
  viewed_at?: string;
  interview_scheduled_at?: string;
  notes?: string;
  
  // Joined data
  learner?: {
    id: string;
    user_id: string;
    name: string;
    email: string;
    contact_number?: string;
    university?: string;
    branch_field?: string;
    course_name?: string;
    college_school_name?: string;
    district_name?: string;
    currentCgpa?: number;
    expectedGraduationDate?: string;
    approval_status?: string;
    profile?: any;
  };
  
  opportunity?: {
    id: string;
    title: string;
    job_title: string;
    company_name: string;
    department: string;
    employment_type: string;
    location: string;
    mode?: string;
    salary_range_min?: number;
    salary_range_max?: number;
    stipend_or_salary?: string;
    experience_required?: string;
    skills_required?: string[] | string;
    description?: string;
    deadline?: string;
    is_active: boolean;
    created_at: string;
  };
  
  company?: {
    id: string;
    name: string;
    industry?: string;
    companySize?: string;
    hqCity?: string;
    hqState?: string;
    website?: string;
    accountStatus?: string;
  };
}

export interface ApplicationFilters {
  search?: string;
  status?: string;
  company_name?: string;
  department?: string;
  employment_type?: string;
  date_from?: string;
  date_to?: string;
  college_id?: string;
}

export interface ApplicationStats {
  total: number;
  applied: number;
  viewed: number;
  under_review: number;
  interview_scheduled: number;
  interviewed: number;
  offer_received: number;
  accepted: number;
  rejected: number;
  withdrawn: number;
}

class ApplicationTrackingService {
  /**
   * Get all applications with learner, opportunity, and company details
   */
  async getAllApplications(
    filters: ApplicationFilters = {},
    options: { signal?: AbortSignal } = {},
  ): Promise<ApplicationTrackingData[]> {
    const signal = options.signal;
    const timeoutMessage = 'Application loading timed out before the full list could be loaded. Please try again.';
    const cancelledMessage = 'Application loading was cancelled before the full list could be loaded.';
    const deadline = Date.now() + 30_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      if (signal?.aborted) throw new Error(cancelledMessage);
      // apiPost has no transport-abort option. Stop waiting and scheduling pages;
      // at most the one already in-flight request can finish in the background.
      const stopped = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(timeoutMessage)), 30_000);
        onAbort = () => reject(new Error(cancelledMessage));
        signal?.addEventListener('abort', onAbort, { once: true });
      });
      // Keep the complete-list contract used by filtering, counts and exports,
      // while bounding each database query and its related enrichment requests.
      const applications: ApplicationTrackingData[] = [];
      let cursor: { appliedAt: string; id: string } | undefined;
      const seenCursors = new Set<string>();
      for (let page = 0; page < 200; page++) {
        if (signal?.aborted) throw new Error(cancelledMessage);
        if (Date.now() >= deadline) throw new Error(timeoutMessage);
        const response = await Promise.race([apiPost<{
          data?: { applications: ApplicationTrackingData[]; nextCursor?: { appliedAt: string; id: string } | null };
          error?: { message: string };
        }>('/opportunities', { action: 'get-all-applications', ...filters, limit: 100, ...(cursor ? { cursor } : {}) }), stopped]);
        if (signal?.aborted) throw new Error(cancelledMessage);
        if (Date.now() >= deadline) throw new Error(timeoutMessage);
        if (response?.error) throw new Error(response.error.message);
        applications.push(...(response?.data?.applications || []));
        const nextCursor = response?.data?.nextCursor;
        if (nextCursor == null) return applications;
        const key = JSON.stringify(nextCursor);
        if (!nextCursor.appliedAt || !nextCursor.id || seenCursors.has(key)) {
          throw new Error('Invalid application pagination response.');
        }
        seenCursors.add(key);
        cursor = nextCursor;
      }
      throw new Error('Application loading reached the request limit before the full list could be loaded.');
    } catch (error) {
      logger.error('Failed to fetch all applications', error as Error);
      throw error;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (onAbort) signal?.removeEventListener('abort', onAbort);
    }
  }

  /**
   * Get application statistics
   */
  async getApplicationStats(filters: ApplicationFilters = {}): Promise<ApplicationStats> {
    try {
      const response: any = await apiPost('/opportunities', { action: 'get-application-stats', ...filters });
      if (response?.error) throw new Error(response.error.message);
      return response?.data?.stats || {
        total: 0, applied: 0, viewed: 0, under_review: 0,
        interview_scheduled: 0, interviewed: 0, offer_received: 0,
        accepted: 0, rejected: 0, withdrawn: 0
      };
    } catch (error) {
      logger.error('Failed to get application stats', error as Error);
      throw error;
    }
  }

  /**
   * Update application status
   */
  async updateApplicationStatus(
    applicationId: string,
    status: string, 
    notes?: string
  ): Promise<ApplicationTrackingData> {
    try {
      const response: any = await apiPost('/opportunities', { action: 'update-application-status', id: applicationId, status, notes });
      if (response?.error) throw new Error(response.error.message);

      // The write is committed. Refreshing joined details is best-effort and
      // must not turn a successful status update into a reported write failure.
      const savedApplication = response?.data?.application;
      try {
        const updatedApplication = await this.getApplicationById(applicationId);
        return updatedApplication || savedApplication;
      } catch (refreshError) {
        logger.error('Application status saved, but refreshing its details failed', refreshError as Error);
        return savedApplication;
      }
    } catch (error) {
      logger.error('Failed to update application status', error as Error);
      throw error;
    }
  }

  /**
   * Bulk update application statuses
   */
  async bulkUpdateApplications(
    applicationIds: string[],
    status: string, 
    notes?: string
  ): Promise<ApplicationTrackingData[]> {
    try {
      const response: any = await apiPost('/opportunities', { action: 'bulk-update-applications', ids: applicationIds, status, notes });
      if (response?.error) throw new Error(response.error.message);
      return response?.data?.applications || [];
    } catch (error) {
      logger.error('Failed to bulk update applications', error as Error);
      throw error;
    }
  }

  /**
   * Get unique companies from applications
   */
  async getCompaniesWithApplications(): Promise<Array<{id: string, name: string}>> {
    try {
      // Get all opportunities that have applications
      const response: any = await apiPost('/opportunities', { action: 'get-companies-with-applications' });
      if (response?.error) throw new Error(response.error.message);
      return response?.data?.companies || [];
    } catch (error) {
      logger.error('Failed to get companies with applications', error as Error);
      throw error;
    }
  }

  /**
   * Get unique departments from applications
   */
  async getDepartmentsWithApplications(): Promise<string[]> {
    try {
      const applications = await this.getAllApplications();
      
      const departments = new Set<string>();
      
      applications.forEach(app => {
        if (app.learner?.branch_field) departments.add(app.learner.branch_field);
        if (app.learner?.course_name) departments.add(app.learner.course_name);
        if (app.opportunity?.department) departments.add(app.opportunity.department);
      });

      return Array.from(departments).filter(dept => dept && dept.trim().length > 0);
    } catch (error) {
      logger.error('Failed to get departments with applications', error as Error);
      throw error;
    }
  }

  /**
   * Get pipeline data for a specific application
   */
  async getPipelineDataForApplication(learnerId: string, opportunityId: string): Promise<any> {
    try {
      const response: any = await apiPost('/opportunities', { action: 'get-pipeline-data-for-application', learner_id: learnerId, opportunity_id: opportunityId });
      if (response?.error) return null;
      return response?.data?.pipelineCandidate;
    } catch (error) {
      logger.error('Failed to get pipeline data for application', error as Error);
      return null;
    }
  }

  /**
   * Get application by ID with full details
   */
  async getApplicationById(id: string): Promise<ApplicationTrackingData | null> {
    try {
      const response = await apiPost<{ data?: { application: ApplicationTrackingData | null }; error?: { message: string } }>(
        '/opportunities', { action: 'get-application', id },
      );
      if (response?.error) throw new Error(response.error.message);
      return response?.data?.application || null;
    } catch (error) {
      logger.error('Failed to get application by ID', error as Error);
      throw error;
    }
  }
}

export const applicationTrackingService = new ApplicationTrackingService();
export default applicationTrackingService;