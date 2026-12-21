import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiPost = vi.hoisted(() => vi.fn());
vi.mock('@/shared/api/apiClient', () => ({ apiPost }));

import { collegeEventRegistrationsService } from '../collegeEventRegistrationsService';

beforeEach(() => {
  apiPost.mockReset();
  apiPost.mockResolvedValue({ success: true, data: {} });
});

// The server (functions/api/college-admin/events.ts) reads the registration as `id`.
describe('collegeEventRegistrationsService', () => {
  it('removes a registration by sending its id', async () => {
    await collegeEventRegistrationsService.deleteRegistration('R1');
    expect(apiPost).toHaveBeenCalledWith('/college-admin/events', { action: 'cancel-registration', id: 'R1' });
  });

  it('marks attendance by sending the registration id', async () => {
    await collegeEventRegistrationsService.updateAttendance('R1', true);
    expect(apiPost).toHaveBeenCalledWith('/college-admin/events', { action: 'mark-attendance', id: 'R1', attended: true });
  });

  it('passes a server failure on to the caller', async () => {
    apiPost.mockRejectedValue(new Error('Missing id'));
    await expect(collegeEventRegistrationsService.deleteRegistration('R1')).rejects.toThrow('Missing id');
  });
});
