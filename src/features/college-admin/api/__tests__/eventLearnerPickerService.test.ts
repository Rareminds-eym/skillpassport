import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => vi.fn());
vi.mock('@/shared/api/apiClient', () => ({ apiPost: api }));

import { eventLearnerPickerService } from '../eventLearnerPickerService';

const learner = { id: 'L1', name: 'Aditya', email: 'a@x.test', program_name: null, department_name: null, semester: 3, section: 'A', is_registered: false };

beforeEach(() => api.mockReset());

describe('eventLearnerPickerService', () => {
  it('loads filters without sending any college id', async () => {
    const data = { departments: [{ id: 'D1', name: 'CS' }], programs: [{ id: 'P1', name: 'B.Tech', department_id: 'D1' }] };
    api.mockResolvedValue({ data });
    await expect(eventLearnerPickerService.getFilters()).resolves.toEqual(data);
    expect(api).toHaveBeenCalledWith('/college-admin/events', { action: 'get-event-learner-filters' });
  });

  it('lists a page with only the filters that are set', async () => {
    api.mockResolvedValue({ data: { learners: [learner], total: 1, page: 2, page_size: 20 } });
    await eventLearnerPickerService.listCandidates({ eventId: 'E1', search: '  riya ', departmentId: 'D1', programId: null }, 2);
    expect(api).toHaveBeenCalledWith('/college-admin/events', {
      action: 'list-event-candidates', event_id: 'E1', search: 'riya', department_id: 'D1', page: 2, page_size: 20,
    });
  });

  it('sends the specialization, semester and section filters when set', async () => {
    api.mockResolvedValue({ data: { learner_ids: [], total: 0 } });
    await eventLearnerPickerService.listCandidateIds({ eventId: 'E1', specialization: 'hr', semester: 3, section: 'A' });
    expect(api.mock.calls[0][1]).toEqual({
      action: 'list-event-candidate-ids', event_id: 'E1', specialization: 'hr', semester: 3, section: 'A',
    });
  });

  it('loads facets with only the filters that are set', async () => {
    const data = { specializations: ['hr'], semesters: [3], sections: ['A'] };
    api.mockResolvedValue({ data });
    await expect(eventLearnerPickerService.getFacets({ departmentId: 'D1', programId: null, semester: 3 })).resolves.toEqual(data);
    expect(api).toHaveBeenCalledWith('/college-admin/events', { action: 'get-event-learner-facets', department_id: 'D1', semester: 3 });
  });

  it('rejects facets with an unexpected shape', async () => {
    api.mockResolvedValue({ data: { specializations: 'hr' } });
    await expect(eventLearnerPickerService.getFacets({})).rejects.toThrow('Unexpected response');
  });

  it('omits an empty search', async () => {
    api.mockResolvedValue({ data: { learner_ids: ['L1', 'L2'], total: 2 } });
    await expect(eventLearnerPickerService.listCandidateIds({ eventId: 'E1', search: '   ' })).resolves.toEqual(['L1', 'L2']);
    expect(api.mock.calls[0][1]).toEqual({ action: 'list-event-candidate-ids', event_id: 'E1' });
  });

  it('bulk registers the selected ids', async () => {
    api.mockResolvedValue({ data: { added: 2, already_registered: 0, remaining_capacity: null } });
    await expect(eventLearnerPickerService.bulkRegister('E1', ['L1', 'L2'])).resolves.toEqual({ added: 2, already_registered: 0, remaining_capacity: null });
    expect(api.mock.calls[0][1]).toEqual({ action: 'bulk-register-for-event', event_id: 'E1', learner_ids: ['L1', 'L2'] });
  });

  it('rejects an unexpected response shape', async () => {
    api.mockResolvedValue({ data: { learners: 'nope' } });
    await expect(eventLearnerPickerService.listCandidates({ eventId: 'E1' }, 1)).rejects.toThrow('Unexpected response');
  });

  it('passes API errors through (e.g. CAPACITY_EXCEEDED)', async () => {
    api.mockImplementationOnce(async () => {
      throw Object.assign(new Error('Only 2 seats left'), { code: 'CAPACITY_EXCEEDED' });
    });
    await expect(eventLearnerPickerService.bulkRegister('E1', ['L1'])).rejects.toMatchObject({
      message: 'Only 2 seats left', code: 'CAPACITY_EXCEEDED',
    });
  });
});
