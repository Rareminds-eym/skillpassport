import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const role = vi.hoisted(() => ({ canAdd: true }));
vi.mock('@/entities/user', () => ({
  useUserRole: () => ({
    role: 'school_admin', canAddTeacher: () => role.canAdd, canApproveTeacher: () => true,
    isPrincipal: false, isSchoolAdmin: true, loading: false,
  }),
}));
vi.mock('@/entities/user/lib/teacherValidation', () => ({ validateDocument: () => ({ isValid: true }) }));
vi.mock('@/shared/model/authStore', () => ({ useUser: () => ({ id: 'admin' }), useAuthStore: { getState: () => ({ user: { id: 'admin' } }) } }));
vi.mock('@/shared/api/apiClient', () => ({ apiPost: vi.fn() }));
vi.mock('@/shared/api', () => ({ storageService: {} }));
vi.mock('@/features/debug/ui/RoleDebugger', () => ({ default: () => null }));
vi.mock('../TeacherBulkImport', () => ({ default: () => <div data-testid="teacher-bulk-import">bulk view</div> }));

import TeacherOnboarding from '../TeacherOnboarding';

afterEach(() => { cleanup(); role.canAdd = true; });

describe('Teacher Onboarding: manual vs bulk import', () => {
  it('shows the manual form by default', () => {
    render(<TeacherOnboarding />);
    expect(screen.getByRole('button', { name: 'Add manually' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Personal Information')).toBeInTheDocument();
    expect(screen.queryByTestId('teacher-bulk-import')).toBeNull();
  });

  it('lazy-loads the bulk import and can switch back', async () => {
    render(<TeacherOnboarding />);
    fireEvent.click(screen.getByRole('button', { name: 'Bulk import (CSV)' }));
    expect(await screen.findByTestId('teacher-bulk-import')).toBeInTheDocument();
    expect(screen.queryByText('Personal Information')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Add manually' }));
    expect(screen.getByText('Personal Information')).toBeInTheDocument();
  });

  it('hides both options from users who cannot add teachers', () => {
    role.canAdd = false;
    render(<TeacherOnboarding />);
    expect(screen.getByText('Access Denied')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Bulk import (CSV)' })).toBeNull();
  });
});
