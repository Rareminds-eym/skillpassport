import { useCallback, useEffect, useState } from 'react';
import { apiGet } from '@/shared/api/apiClient';

export interface LearnerLibraryBook {
  id: string;
  title: string;
  author: string;
  isbn: string | null;
  category: string | null;
  publisher: string | null;
  publication_year: number | null;
  description: string | null;
  location_shelf: string | null;
}

export interface LearnerLibraryIssue {
  id: string;
  book_id: string;
  issue_date: string;
  due_date: string;
  return_date: string | null;
  status: 'issued' | 'overdue' | 'returned';
  is_overdue: boolean;
  days_remaining: number | null;
  days_overdue: number;
  fine_amount: number;
  estimated_fine: number;
  fine_paid: boolean;
  remarks: string | null;
  issued_by: string | null;
  returned_by: string | null;
  book: LearnerLibraryBook | null;
}

export interface LearnerLibraryRules {
  max_books_per_learner: number;
  default_loan_period_days: number;
  fine_per_day: number;
}

export interface LearnerLibrarySummary {
  currently_issued: number;
  overdue_count: number;
  returned_count: number;
  pending_fine_total: number;
  remaining_quota: number;
}

export interface LearnerLibraryResponse {
  issues: LearnerLibraryIssue[];
  rules: LearnerLibraryRules;
  summary: LearnerLibrarySummary;
  message: string | null;
}

export const DEFAULT_LIBRARY_RULES: LearnerLibraryRules = {
  max_books_per_learner: 3,
  default_loan_period_days: 14,
  fine_per_day: 10,
};

export const DEFAULT_LIBRARY_SUMMARY: LearnerLibrarySummary = {
  currently_issued: 0,
  overdue_count: 0,
  returned_count: 0,
  pending_fine_total: 0,
  remaining_quota: DEFAULT_LIBRARY_RULES.max_books_per_learner,
};

export async function fetchLearnerLibrary(): Promise<LearnerLibraryResponse> {
  const response = await apiGet<{ data: LearnerLibraryResponse }>('/school-library/learner');
  return response.data;
}

export function useLearnerLibraryData(enabled = true) {
  const [data, setData] = useState<LearnerLibraryResponse>({
    issues: [],
    rules: DEFAULT_LIBRARY_RULES,
    summary: DEFAULT_LIBRARY_SUMMARY,
    message: null,
  });
  const [loading, setLoading] = useState<boolean>(enabled);
  const [error, setError] = useState<string>('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await fetchLearnerLibrary();
      setData({
        issues: Array.isArray(result?.issues) ? result.issues : [],
        rules: result?.rules || DEFAULT_LIBRARY_RULES,
        summary: result?.summary || DEFAULT_LIBRARY_SUMMARY,
        message: result?.message || null,
      });
    } catch (err: any) {
      setError(err?.message || 'Could not load your library books.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (enabled) {
      void load();
    }
  }, [enabled, load]);

  return {
    ...data,
    loading,
    error,
    refetch: load,
  };
}
