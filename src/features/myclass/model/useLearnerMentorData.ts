import { useCallback, useEffect, useState } from 'react';
import { apiPost } from '@/shared/api/apiClient';

export interface AssignedMentorProfile {
  id: string;
  employee_id?: string | null;
  first_name: string;
  last_name: string;
  email: string;
  phone: string | null;
  department: string;
  designation: string | null;
  specialization: string | null;
  qualification: string | null;
  experience_years: number | null;
  date_of_joining?: string | null;
}

export interface AssignedMentorPeriod {
  id: string;
  name: string;
  academic_year: string;
  start_date: string;
  end_date: string;
  office_location: string | null;
  available_hours: string | null;
  is_active: boolean;
}

export interface LearnerMentorAssignment {
  id: string;
  status: string;
  assigned_date: string;
  mentor: AssignedMentorProfile | null;
  period: AssignedMentorPeriod | null;
}

/**
 * Fetches active/pending mentor assignments for the authenticated learner.
 */
export async function fetchLearnerMentor(): Promise<LearnerMentorAssignment[]> {
  const response = await apiPost<{ success?: boolean; data?: { assignments?: LearnerMentorAssignment[] } }>(
    '/learner-pages/actions',
    { action: 'get-assigned-mentor' },
  );
  return response?.data?.assignments || [];
}

/**
 * React hook managing assigned mentor loading, error, and refresh state.
 */
export function useLearnerMentorData(enabled = true) {
  const [assignments, setAssignments] = useState<LearnerMentorAssignment[]>([]);
  const [loading, setLoading] = useState<boolean>(enabled);
  const [error, setError] = useState<string | null>(null);

  const refetch = useCallback(async () => {
    if (!enabled) return;
    try {
      setLoading(true);
      setError(null);
      const data = await fetchLearnerMentor();
      setAssignments(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load assigned mentor');
    } finally {
      setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    if (enabled) {
      refetch();
    } else {
      setLoading(false);
    }
  }, [enabled, refetch]);

  return { assignments, loading, error, refetch };
}
