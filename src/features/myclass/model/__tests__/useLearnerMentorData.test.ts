import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  apiPost: vi.fn(),
}));

vi.mock('@/shared/api/apiClient', () => ({
  apiPost: mocks.apiPost,
}));

import { fetchLearnerMentor, useLearnerMentorData } from '../useLearnerMentorData';

describe('useLearnerMentorData', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('fetches assigned mentor from /learner-pages/actions', async () => {
    const assignments = [
      {
        id: 'alloc-1',
        status: 'active',
        assigned_date: '2026-12-04',
        mentor: {
          id: 'mentor-1',
          employee_id: 'FAC-101',
          first_name: 'Seema',
          last_name: 'Kr',
          email: 'seema@college.edu',
          phone: null,
          department: 'CSE',
          designation: 'Faculty',
          specialization: null,
          qualification: null,
          experience_years: 4,
          date_of_joining: null,
        },
        period: null,
      },
    ];
    mocks.apiPost.mockResolvedValue({ success: true, data: { assignments } });

    const directResult = await fetchLearnerMentor();
    expect(mocks.apiPost).toHaveBeenCalledWith('/learner-pages/actions', {
      action: 'get-assigned-mentor',
    });
    expect(directResult).toEqual(assignments);

    const { result } = renderHook(() => useLearnerMentorData(true));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.assignments).toEqual(assignments);
    expect(result.current.error).toBeNull();
  });

  it('sets error state when request fails', async () => {
    mocks.apiPost.mockRejectedValue(new Error('Network failed'));

    const { result } = renderHook(() => useLearnerMentorData(true));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe('Network failed');
    expect(result.current.assignments).toEqual([]);
  });
});
