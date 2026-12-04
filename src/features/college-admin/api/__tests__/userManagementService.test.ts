import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ post: vi.fn(), staff: vi.fn() }));
vi.mock('@/shared/api/apiClient', () => ({ apiPost: mocks.post }));
vi.mock('@/entities/user/api/userApiService', () => ({ default: { createCollegeStaff: mocks.staff } }));
vi.mock('@/shared/model/authStore', () => ({ useAuthStore: { getState: () => ({ user: { id: 'actor', email: 'actor@example.invalid' } }) } }));
vi.mock('@/shared/api/ssoClient', () => ({ ssoClient: { isAuthenticated: () => true } }));
import { userManagementService } from '../userManagementService';
const staff = { name: 'Synthetic Staff', email: 'staff@example.invalid', roles: ['Lecturer'] };
beforeEach(() => {
  mocks.staff.mockReset(); mocks.post.mockReset();
  mocks.post.mockImplementation(async (_path, body) => {
    if (body.action === 'check-duplicate-email') return { success: true, data: null };
    if (body.action === 'get-lecturer-college') return { success: true, data: { collegeId: 'college' } };
    throw new Error('Unexpected test request');
  });
});
describe('persisted staff identity contract', () => {
  it.each([undefined, {}, { success: false }, { success: true },
    { success: true, data: { userId: 'legacy' } },
    { success: true, data: { lecturerId: 'legacy' } },
    { success: true, data: { authUserId: 'identity' } },
    { success: true, data: { authUserId: ' ', staffId: 'profile' } },
    { success: false, data: { authUserId: 'identity', staffId: 'profile' } },
  ])('rejects malformed or unsuccessful creation response %#', async response => {
    mocks.staff.mockResolvedValue(response);
    const result = await userManagementService.createUser(staff);
    expect(result.success).toBe(false);
    expect(result).not.toHaveProperty('data');
  });
  it('uses the authoritative auth identity returned with a persisted staff profile', async () => {
    mocks.staff.mockResolvedValue({ success: true, data: { authUserId: 'identity', staffId: 'profile' } });
    const result = await userManagementService.createUser(staff);
    expect(result).toMatchObject({ success: true, data: { id: 'identity' } });
    expect(result).not.toHaveProperty('data.metadata.temporary_password');
    expect(mocks.staff).toHaveBeenCalledWith(expect.objectContaining({ collegeId: 'college', staff }));
  });
  it('surfaces a rejected creation request', async () => {
    mocks.staff.mockRejectedValue(new Error('Synthetic creation failure'));
    expect(await userManagementService.createUser(staff)).toMatchObject({ success: false });
  });
});
describe('update response contract', () => {
  it.each([null, {}, { first_name: 'Synthetic' }])('rejects a success envelope without a saved record %#', async data => {
    mocks.post.mockResolvedValue({ success: true, data });
    expect(await userManagementService.updateUser('identity', { name: 'Synthetic' })).toMatchObject({ success: false });
  });
  it('returns the persisted row identity', async () => {
    mocks.post.mockResolvedValue({ success: true, data: { id: 'profile', first_name: 'Saved' } });
    expect(await userManagementService.updateUser('identity', { name: 'Requested' })).toMatchObject({ success: true, data: { id: 'profile', name: 'Saved' } });
  });
});
