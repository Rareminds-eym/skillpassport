import { apiPost } from '@/shared/api/apiClient';
// @ts-ignore - userApiService is a .js file
import type { ApiResponse, BulkImportResult, User } from '@/shared/types/college';
import userApiService from '@/entities/user/api/userApiService';
import { useAuthStore } from '@/shared/model/authStore';
import { ssoClient } from '@/shared/api/ssoClient';

/**
 * User Management Service
 * Handles all user-related operations for the College Dashboard
 */

async function resolveCurrentCollegeId(): Promise<string | null> {
  const currentUser = useAuthStore.getState().user;
  if (!currentUser) return null;

  // 1. Check college_lecturers table first
  try {
    const lecturerCollegeResult: any = await apiPost('/college-admin/faculty', {
      action: 'get-lecturer-college',
      user_id: currentUser.id,
      email: currentUser.email,
    });
    if (lecturerCollegeResult?.data?.collegeId) {
      return lecturerCollegeResult.data.collegeId;
    }
  } catch { }

  // 2. Check organizations table by admin_id or email
  try {
    const orgResult: any = await apiPost('/college-admin/actions', {
      action: 'get-org-by-admin-or-email',
      userId: currentUser.id,
      email: currentUser.email,
    });
    if (orgResult?.success && orgResult.data?.id) {
      return orgResult.data.id;
    }
  } catch { }

  // 3. Check get-college-by-admin
  try {
    const orgResult: any = await apiPost('/college-admin/faculty', {
      action: 'get-college-by-admin',
      admin_id: currentUser.id,
      email: currentUser.email,
    });
    if (orgResult?.data?.id) {
      return orgResult.data.id;
    }
  } catch { }

  return null;
}

export const userManagementService = {
  /**
   * Create a new user using Worker API with proper rollback
   * Property 1: User uniqueness enforcement
   * Creates the SSO identity and application user/lecturer records via the User API
   */
  async createUser(userData: Partial<User>): Promise<ApiResponse<User>> {
    try {

      // Validate required fields
      if (!userData.email || !userData.name) {
        return {
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Name and email are required',
          },
        };
      }

      if (!userData.roles || userData.roles.length === 0) {
        return {
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'At least one role must be selected',
          },
        };
      }

      // Check for duplicate email in users table
      const duplicateResult = await apiPost('/college-admin/faculty', { action: 'check-duplicate-email', email: userData.email });

      if (!duplicateResult.success) {
        return {
          success: false,
          error: {
            code: 'DUPLICATE_ENTRY',
            message: 'A user with this email already exists',
            field: 'email',
          },
        };
      }

      // Verify authentication
      const currentUser = useAuthStore.getState().user;
      if (!currentUser && !ssoClient.isAuthenticated()) {
        return {
          success: false,
          error: {
            code: 'AUTH_ERROR',
            message: 'Authentication required. Please log in.',
          },
        };
      }

      // Get college ID from current user context
      const collegeId = await resolveCurrentCollegeId();

      // Determine role for worker API
      const isStaff = userData.roles.some(role =>
        ['College Admin', 'HoD', 'Faculty', 'Exam Cell', 'Finance Admin', 'Placement Officer', 'Lecturer'].includes(role)
      );

      if (isStaff) {
        // Use createCollegeStaff worker endpoint
        const nameParts = userData.name.split(' ');
        const firstName = nameParts[0] || '';
        const lastName = nameParts.slice(1).join(' ') || '';

        let staffResult: any;
        try {
          staffResult = await userApiService.createCollegeStaff({
            staff: {
              name: userData.name,
              email: userData.email,
              roles: userData.roles,
              employee_id: userData.employee_id,
              department_id: userData.department_id,
            },
            collegeId: collegeId,
            email: userData.email,
            firstName,
            lastName,
            employeeId: userData.employee_id,
            department: userData.department_id,
            role: userData.roles[0]?.toLowerCase().replace(' ', '_') || 'lecturer',
          });
        } catch (err: any) {
          return {
            success: false,
            error: {
              code: 'CREATE_ERROR',
              message: err?.message || 'Failed to create staff member',
            },
          };
        }

        if (staffResult?.success !== true) {
          return {
            success: false,
            error: {
              code: 'CREATE_ERROR',
              message: staffResult?.error || 'Failed to create staff member',
            },
          };
        }

        const identity = staffResult.data;
        if (typeof identity?.authUserId !== 'string' || !identity.authUserId.trim()
          || typeof identity.staffId !== 'string' || !identity.staffId.trim()) {
          return { success: false, error: { code: 'INVALID_RESPONSE',
            message: 'Staff creation returned no complete persisted identity. Refresh the user list before retrying.' } };
        }
        const createdUser: User = {
          id: identity.authUserId,
          name: userData.name,
          email: userData.email,
          roles: userData.roles,
          employee_id: userData.employee_id,
          department_id: userData.department_id,
          status: userData.status || 'active',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };

        return { success: true, data: createdUser };
      } else {
        // For non-staff users, use unified signup
        const nameParts = userData.name.split(' ');
        const firstName = nameParts[0] || '';
        const lastName = nameParts.slice(1).join(' ') || '';

        const result = await userApiService.unifiedSignup({
          email: userData.email,
          password: Math.random().toString(36).slice(-8) + 'Temp@123',
          firstName,
          lastName,
          role: 'learner',
        });

        if (!result.success) {
          return {
            success: false,
            error: {
              code: 'CREATE_ERROR',
              message: result.error || 'Failed to create user',
            },
          };
        }

        const createdUser: User = {
          id: result.data.userId,
          name: userData.name,
          email: userData.email,
          roles: userData.roles,
          status: userData.status || 'active',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };

        return { success: true, data: createdUser };
      }
    } catch (error: any) {
      return {
        success: false,
        error: {
          code: 'CREATE_ERROR',
          message: error.message || 'Failed to create user',
        },
      };
    }
  },

  /**
   * Update an existing user
   */
  async updateUser(userId: string, updates: Partial<User>): Promise<ApiResponse<User>> {
    try {
      // Prepare update data for college_lecturers
      const updateData: any = {};

      if (updates.name) {
        const nameParts = updates.name.trim().split(' ');
        updateData.first_name = nameParts[0];
        updateData.last_name = nameParts.slice(1).join(' ') || '';
      }

      if (updates.email) updateData.email = updates.email;
      if (updates.employee_id) updateData.employeeId = updates.employee_id;
      if (updates.department_id) updateData.department = updates.department_id;
      if (updates.status) updateData.accountStatus = updates.status;

      if (updates.roles) {
        updateData.metadata = {
          role: updates.roles[0].toLowerCase().replace(/ /g, '_'),
          roles: updates.roles,
        };
      }

      const result = await apiPost('/college-admin/faculty', {
        action: 'update-user',
        id: userId,
        user_id: userId,
        ...updateData,
      });

      if (!result.success) throw new Error(result.error || 'Failed to update user');

      const data = result.data;
      if (typeof data?.id !== 'string' || !data.id.trim()) {
        throw new Error('The update response did not include a persisted faculty record.');
      }

      // Transform back to User format
      const updatedUser: User = {
        id: data.id,
        name: `${data.first_name || updates.name || ''} ${data.last_name || ''}`.trim(),
        email: data.email || updates.email || '',
        roles: data.metadata?.roles || updates.roles || [],
        employee_id: data.employeeId || updates.employee_id,
        department_id: data.department || updates.department_id,
        status: data.accountStatus || updates.status || 'active',
        created_at: data.createdAt || new Date().toISOString(),
        updated_at: data.updatedAt || new Date().toISOString(),
      };

      return { success: true, data: updatedUser };
    } catch (error: any) {
      return {
        success: false,
        error: {
          code: 'UPDATE_ERROR',
          message: error.message || 'Failed to update user',
        },
      };
    }
  },

  /**
   * Deactivate a user
   * Property 5: Deactivation preserves data
   */
  async deactivateUser(userId: string): Promise<ApiResponse<void>> {
    try {
      const result = await apiPost('/college-admin/faculty', { action: 'deactivate-user', user_id: userId });

      if (!result.success) throw new Error(result.error || 'Failed to deactivate user');

      return { success: true, data: undefined };
    } catch (error: any) {
      return {
        success: false,
        error: {
          code: 'DEACTIVATE_ERROR',
          message: error.message || 'Failed to deactivate user',
        },
      };
    }
  },

  /**
   * Bulk import users from CSV data
   * Property 3: Bulk import validation completeness
   */
  async bulkImportUsers(csvData: any[]): Promise<ApiResponse<BulkImportResult>> {
    try {
      const result: BulkImportResult = {
        success: 0,
        failed: 0,
        errors: [],
      };

      for (let i = 0; i < csvData.length; i++) {
        const row = csvData[i];
        const rowNumber = i + 2; // +2 for header row and 0-index

        // Validate required fields
        if (!row.email || !row.name) {
          result.failed++;
          result.errors.push({
            row: rowNumber,
            field: !row.email ? 'email' : 'name',
            message: 'Required field is missing',
          });
          continue;
        }

        // Validate email format
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(row.email)) {
          result.failed++;
          result.errors.push({
            row: rowNumber,
            field: 'email',
            message: 'Invalid email format',
          });
          continue;
        }

        // Validate roles
        if (!row.roles || !Array.isArray(row.roles) || row.roles.length === 0) {
          result.failed++;
          result.errors.push({
            row: rowNumber,
            field: 'roles',
            message: 'At least one role must be assigned',
          });
          continue;
        }

        // Attempt to create user
        const createResult = await this.createUser(row);
        if (createResult.success) {
          result.success++;
        } else {
          result.failed++;
          result.errors.push({
            row: rowNumber,
            field: createResult.error.field || 'unknown',
            message: createResult.error.message,
          });
        }
      }

      return { success: true, data: result };
    } catch (error: any) {
      return {
        success: false,
        error: {
          code: 'BULK_IMPORT_ERROR',
          message: error.message || 'Failed to import users',
        },
      };
    }
  },

  /**
   * Resend credentials - generates new password and emails to user
   * Uses the same faculty-credentials endpoint as Faculty module
   * 
   * Note: The endpoint expects lecturer.id (college_lecturers table ID), not user_id (SSO user ID)
   * We need to fetch the lecturer record first to get the correct ID
   */
  async resendCredentials(userId: string): Promise<ApiResponse<{
    emailStatus: 'sent' | 'failed';
    email: string;
    passwordChanged: boolean;
    statusSaved?: boolean;
    attemptedAt?: string;
  }>> {
    try {
      // Get college ID
      const collegeId = await resolveCurrentCollegeId();
      if (!collegeId) {
        return {
          success: false,
          error: {
            code: 'COLLEGE_NOT_FOUND',
            message: 'Could not determine your college.',
          },
        };
      }

      // Fetch the lecturer record to get the lecturer.id (college_lecturers table ID)
      // The userId passed might be user_id (SSO) or lecturer.id, so we try both
      const lecturerResult = await apiPost('/college-admin/faculty', {
        action: 'get-lecturers',
        college_id: collegeId,
      });

      const lecturers = lecturerResult?.data || [];
      
      // Find the lecturer by either user_id or id
      const lecturer = lecturers.find((l: any) => l.user_id === userId || l.id === userId);
      
      if (!lecturer) {
        return {
          success: false,
          error: {
            code: 'LECTURER_NOT_FOUND',
            message: 'Faculty member not found in your college.',
          },
        };
      }

      // Use the lecturer.id (college_lecturers table ID) for the faculty-credentials endpoint
      const facultyId = lecturer.id;

      const result = await apiPost('/college-admin/faculty-credentials', { facultyId });

      if (!result.success) {
        throw new Error(result.error || 'Failed to resend credentials');
      }

      return { success: true, data: result.data };
    } catch (error: any) {
      // Handle specific error codes
      if (error.code === 'CREDENTIAL_COOLDOWN' || error.status === 429) {
        return {
          success: false,
          error: {
            code: 'CREDENTIAL_COOLDOWN',
            message: error.message || 'Please wait one minute before sending credentials again.',
          },
        };
      }

      return {
        success: false,
        error: {
          code: error.code || 'CREDENTIAL_DELIVERY_ERROR',
          message: error.message || 'Failed to resend credentials',
        },
      };
    }
  },

  /**
   * Get users by role
   * Property 2: Role-based access control
   */
  async getUsersByRole(role: string): Promise<ApiResponse<User[]>> {
    try {
      const result = await apiPost('/college-admin/faculty', { action: 'get-users-by-role', role });

      if (!result.success) throw new Error(result.error || 'Failed to fetch users');

      return { success: true, data: result.data || [] };
    } catch (error: any) {
      return {
        success: false,
        error: {
          code: 'FETCH_ERROR',
          message: error.message || 'Failed to fetch users',
        },
      };
    }
  },

  /**
   * Get users with filters
   * Property 6: User filtering correctness
   * Fetches from both college_lecturers and learners tables
   */
  async getUsers(filters: {
    role?: string;
    department_id?: string;
    status?: 'active' | 'inactive';
    search?: string;
  }): Promise<ApiResponse<User[]>> {
    try {
      const users: User[] = [];

      // Get current user's college ID
      const currentUser = useAuthStore.getState().user;
      if (!currentUser) {
        return { success: true, data: [] };
      }

      const collegeId = await resolveCurrentCollegeId();

      if (!collegeId) {
        return {
          success: true,
          data: [],
        };
      }

      // Fetch lecturers from college_lecturers table - FILTER BY COLLEGE
      const lecturersResult = await apiPost('/college-admin/faculty', {
        action: 'get-lecturers',
        college_id: collegeId,
        status: filters.status,
        department_id: filters.department_id,
      });

      const lecturers = lecturersResult?.data || [];

      // Check organization admin_id so the College Admin themselves is included
      let orgAdminId: string | null = null;
      try {
        const orgRes: any = await apiPost('/college-admin/actions', {
          action: 'get-org-by-filters',
          filters: { id: collegeId },
          select: 'id, admin_id, email, name',
        });
        if (orgRes?.success && orgRes.data?.admin_id) {
          orgAdminId = orgRes.data.admin_id;
        }
      } catch { }

      // Fetch user details separately for each lecturer and the org admin
      const userIds = lecturers
        .map((l: any) => l.user_id)
        .filter(Boolean);

      if (orgAdminId && !userIds.includes(orgAdminId)) {
        userIds.push(orgAdminId);
      }

      let usersMap: Record<string, any> = {};

      if (userIds.length > 0) {
        const usersResult = await apiPost('/college-admin/faculty', { action: 'get-users-by-ids', user_ids: userIds });
        const usersData = usersResult?.data || [];

        if (usersData) {
          usersMap = usersData.reduce((acc: Record<string, any>, user: any) => {
            acc[user.id] = user;
            return acc;
          }, {} as Record<string, any>);
        }
      }

      // If org admin is not in lecturers list, include them as a College Admin user
      if (orgAdminId && !lecturers.some((l: any) => l.user_id === orgAdminId)) {
        const adminUserData = usersMap[orgAdminId];
        const adminName = adminUserData
          ? `${adminUserData.firstName || ''} ${adminUserData.lastName || ''}`.trim() || adminUserData.name || 'College Admin'
          : 'College Admin';
        users.push({
          id: orgAdminId,
          name: adminName,
          email: adminUserData?.email || currentUser.email || '',
          roles: ['College Admin'],
          status: 'active',
          created_at: adminUserData?.createdAt || new Date().toISOString(),
          updated_at: adminUserData?.updatedAt || new Date().toISOString(),
          metadata: { type: 'college_admin' },
        });
      }

      if (lecturers && lecturers.length > 0) {
        // Transform lecturers data to User format
        for (const lecturer of lecturers) {
          const userId = lecturer.user_id;
          const userData = userId ? usersMap[userId] : null;
          const metadata = lecturer.metadata || {};

          // Get name from direct columns, metadata, or users table
          const firstName = lecturer.first_name || metadata.first_name || userData?.firstName || '';
          const lastName = lecturer.last_name || metadata.last_name || userData?.lastName || '';
          const fullName = (firstName && lastName
            ? `${firstName} ${lastName}`
            : (firstName || lastName || userData?.name || userData?.full_name || lecturer.employeeId || 'Unknown')).trim();

          // Get email from direct column or metadata or users table
          const email = lecturer.email || metadata.email || userData?.email || `lecturer-${lecturer.id}@unknown.com`;

          // Determine roles from metadata or users table
          let roles: string[] = [];
          if (Array.isArray(metadata.roles) && metadata.roles.length > 0) {
            roles = metadata.roles;
          } else if (metadata.role) {
            const roleMap: Record<string, string> = {
              'college_admin': 'College Admin',
              'dean': 'Dean',
              'hod': 'HoD',
              'professor': 'Faculty',
              'assistant_professor': 'Faculty',
              'lecturer': 'Lecturer',
              'faculty': 'Faculty',
              'exam_cell': 'Exam Cell',
              'finance_admin': 'Finance Admin',
              'placement_officer': 'Placement Officer',
            };
            roles = [roleMap[metadata.role] || metadata.role || 'Faculty'];
          } else if (userData?.role) {
            roles = [userData.role];
          } else {
            roles = ['Faculty', 'Lecturer'];
          }

          const user: User = {
            id: userId || lecturer.id,
            name: fullName,
            email: email,
            roles: roles,
            employee_id: lecturer.employeeId || undefined,
            department_id: lecturer.department || undefined,
            status: lecturer.accountStatus || 'active',
            created_at: lecturer.createdAt,
            updated_at: lecturer.updatedAt,
            metadata: {
              type: 'lecturer',
              specialization: lecturer.specialization,
              qualification: lecturer.qualification,
              experienceYears: lecturer.experienceYears,
              dateOfJoining: lecturer.dateOfJoining,
              credentials_email_attempted_at: lecturer.credentials_email_attempted_at,
              credentials_email_status: lecturer.credentials_email_status,
            },
          };

          users.push(user);
        }
      }

      // NOTE: Learners are NOT included in User Management
      // Learners should be managed through the Learner Admission module

      let filteredUsers = users;

      // Apply status filter (active / inactive)
      if (filters.status) {
        if (filters.status === 'active') {
          filteredUsers = filteredUsers.filter(user => user.status === 'active');
        } else if (filters.status === 'inactive') {
          filteredUsers = filteredUsers.filter(user => user.status !== 'active');
        } else {
          filteredUsers = filteredUsers.filter(user => user.status === filters.status);
        }
      }

      // Apply role filter
      if (filters.role) {
        filteredUsers = filteredUsers.filter(user =>
          user.roles?.some(role => role.toLowerCase().includes(filters.role!.toLowerCase()))
        );
      }

      // Apply search filter
      if (filters.search) {
        const searchLower = filters.search.toLowerCase();
        filteredUsers = filteredUsers.filter(user =>
          (user.name || '').toLowerCase().includes(searchLower) ||
          (user.email || '').toLowerCase().includes(searchLower) ||
          (user.employee_id || '').toLowerCase().includes(searchLower)
        );
      }

      return { success: true, data: filteredUsers };
    } catch (error: any) {
      return {
        success: false,
        error: {
          code: 'FETCH_ERROR',
          message: error.message || 'Failed to fetch users',
        },
      };
    }
  },

  /**
   * Calculate faculty workload
   * Property 4: Faculty workload calculation accuracy
   */
  async calculateFacultyWorkload(facultyId: string): Promise<ApiResponse<number>> {
    try {
      const result = await apiPost('/college-admin/faculty', { action: 'calculate-faculty-workload', faculty_id: facultyId });

      if (!result.success) throw new Error(result.error || 'Failed to calculate workload');

      const totalCredits = result.data?.totalCredits || 0;

      return { success: true, data: totalCredits };
    } catch (error: any) {
      return {
        success: false,
        error: {
          code: 'WORKLOAD_CALCULATION_ERROR',
          message: error.message || 'Failed to calculate workload',
        },
      };
    }
  },
};
