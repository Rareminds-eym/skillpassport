import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  apiPost: vi.fn(),
}));

vi.mock('@/shared/api/apiClient', () => ({
  apiPost: mocks.apiPost,
}));

import { createMentorPeriod } from '../mentorAllocationService';

describe('mentorAllocationService.createMentorPeriod', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sends college_id and created_by alongside period to /college-admin/mentors', async () => {
    const periodInput = {
      college_id: 'org-111',
      name: 'Mentoring Period 2026-2027',
      academic_year: '2026-2027',
      start_date: '2026-12-04',
      end_date: '2027-02-02',
      default_mentor_capacity: 15,
      default_office_location: 'library',
      default_available_hours: 'tue-3.00pm',
      is_active: true,
      created_by: 'lecturer-222',
    };
    const createdPeriod = {
      id: 'period-333',
      created_at: '2026-12-04T06:00:00Z',
      ...periodInput,
    };

    mocks.apiPost.mockResolvedValue({ success: true, data: createdPeriod });

    const result = await createMentorPeriod(periodInput);

    expect(mocks.apiPost).toHaveBeenCalledWith('/college-admin/mentors', {
      action: 'create-period',
      period: periodInput,
      college_id: 'org-111',
      created_by: 'lecturer-222',
    });
    expect(result).toEqual(createdPeriod);
  });
});
