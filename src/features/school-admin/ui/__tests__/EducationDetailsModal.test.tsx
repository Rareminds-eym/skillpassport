import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  approveEducation: vi.fn(),
  rejectEducation: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('@/shared/api/verificationService', () => ({
  approveEducation: mocks.approveEducation,
  rejectEducation: mocks.rejectEducation,
}));

vi.mock('react-hot-toast', () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
  },
}));

import EducationDetailsModal from '../EducationDetailsModal';
import type { PendingEducation } from '../../model/types';

const sampleEducation: PendingEducation = {
  id: 'edu-1',
  learner_id: 'learner-1',
  learner_name: 'Vasu',
  learner_email: 'vasu@example.com',
  degree: 'Class 10',
  level: 'Secondary',
  university: 'ABC High School',
  department: 'Science',
  year_of_passing: '2026',
  cgpa: '9.2',
  approval_status: 'pending',
  created_at: new Date().toISOString(),
};

describe('EducationDetailsModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.approveEducation.mockResolvedValue({ success: true, message: 'Education approved' });
    mocks.rejectEducation.mockResolvedValue({ success: true, message: 'Education rejected' });
  });

  afterEach(cleanup);

  it('renders education details and approves pending submission for school admin', async () => {
    const onAction = vi.fn();
    const onClose = vi.fn();

    render(
      <EducationDetailsModal
        education={sampleEducation}
        isOpen
        onClose={onClose}
        onAction={onAction}
        currentUserId="admin-1"
      />,
    );

    expect(screen.getByText('Education Verification Details')).toBeInTheDocument();
    expect(screen.getByText('Class 10')).toBeInTheDocument();
    expect(screen.getByText('ABC High School')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Approve Education/i }));

    await waitFor(() => {
      expect(mocks.approveEducation).toHaveBeenCalledWith('edu-1', 'admin-1', 'Approved by School Admin', 'school_admin');
      expect(onAction).toHaveBeenCalledWith('approved', sampleEducation);
      expect(onClose).toHaveBeenCalledOnce();
    });
  });

  it('approves and rejects using college_admin authority when specified', async () => {
    const onAction = vi.fn();
    const onClose = vi.fn();

    render(
      <EducationDetailsModal
        education={sampleEducation}
        isOpen
        onClose={onClose}
        onAction={onAction}
        currentUserId="college-admin-1"
        approvalAuthority="college_admin"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /^Reject$/i }));

    const textarea = screen.getByPlaceholderText(/Please provide a reason/i);
    fireEvent.change(textarea, { target: { value: 'Incomplete document' } });
    fireEvent.click(screen.getByRole('button', { name: /Confirm Rejection/i }));

    await waitFor(() => {
      expect(mocks.rejectEducation).toHaveBeenCalledWith('edu-1', 'college-admin-1', 'Incomplete document', 'college_admin');
      expect(onAction).toHaveBeenCalledWith('rejected', sampleEducation);
      expect(onClose).toHaveBeenCalledOnce();
    });
  });
});
