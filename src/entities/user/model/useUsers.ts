/**
 * User management hook for college admin
 */

import { useState, useEffect } from 'react';
import type { User } from '@/shared/types/college';
import { userManagementService } from '@/features/college-admin/api/userManagementService';

interface UseUsersOptions {
  role?: string;
  department_id?: string;
  status?: 'active' | 'inactive';
  search?: string;
}

export const useUsers = (options: UseUsersOptions = {}) => {
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchUsers = async () => {
    setLoading(true);
    setError(null);

    try {
      const res = await userManagementService.getUsers(options);
      if (res.success && res.data) {
        setUsers(res.data);
      } else {
        setError(res.error?.message || 'Failed to fetch users');
        setUsers([]);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to fetch users');
      setUsers([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchUsers();
  }, [options.role, options.department_id, options.status, options.search]);

  const createUser = async (userData: Partial<User>) => {
    try {
      const result = await userManagementService.createUser(userData);
      if (result.success) {
        await fetchUsers();
      }
      return result;
    } catch (err: any) {
      return { success: false, error: { message: err?.message || 'Failed to create user' } };
    }
  };

  const updateUser = async (userId: string, updates: Partial<User>) => {
    try {
      const result = await userManagementService.updateUser(userId, updates);
      if (result.success) {
        await fetchUsers();
      }
      return result;
    } catch (err: any) {
      return { success: false, error: { message: err?.message || 'Failed to update user' } };
    }
  };

  const deactivateUser = async (userId: string) => {
    try {
      const result = await userManagementService.deactivateUser(userId);
      if (result.success) {
        await fetchUsers();
      }
      return result;
    } catch (err: any) {
      return { success: false, error: { message: err?.message || 'Failed to deactivate user' } };
    }
  };

  const resendCredentials = async (userId: string) => {
    try {
      const result = await userManagementService.resendCredentials(userId);
      return result;
    } catch (err: any) {
      return { 
        success: false, 
        error: { 
          code: err?.code,
          message: err?.message || 'Failed to resend credentials' 
        } 
      };
    }
  };

  return {
    users,
    loading,
    error,
    createUser,
    updateUser,
    deactivateUser,
    resendCredentials,
    refetch: fetchUsers,
  };
};
