import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import toast from 'react-hot-toast';
import UnifiedProfileEditModal from '../UnifiedProfileEditModal';

vi.mock('react-hot-toast', () => ({
  default: {
    success: vi.fn(),
    error: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  },
}));

vi.mock('@/shared/api/apiClient', () => ({
  apiPost: vi.fn(),
}));

describe('UnifiedProfileEditModal - single toast notification', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('shows only one success toast when adding an item via ProfileItemModal', async () => {
    const onSave = vi.fn().mockResolvedValue({ success: true });

    render(
      <UnifiedProfileEditModal
        isOpen={true}
        onClose={vi.fn()}
        type="skills"
        data={[]}
        onSave={onSave}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Add Skill/i }));

    const skillInput = await screen.findByPlaceholderText('e.g., JavaScript');
    fireEvent.change(skillInput, { target: { value: 'TypeScript' } });
    fireEvent.click(screen.getByRole('button', { name: /^Add Skills$/i }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith('Skills added successfully.');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('shows only one success toast when updating an item via ProfileItemModal', async () => {
    const onSave = vi.fn().mockResolvedValue({ success: true });

    render(
      <UnifiedProfileEditModal
        isOpen={true}
        onClose={vi.fn()}
        type="skills"
        data={[{ id: 'skill-1', name: 'React', level: 3, proficiency_level: 'Intermediate', enabled: true }]}
        onSave={onSave}
      />
    );

    const row = screen.getByText('React').closest('.flex.justify-between');
    const actionButtons = row?.querySelectorAll('button') || [];
    expect(actionButtons.length).toBeGreaterThan(0);
    fireEvent.click(actionButtons[0]);

    const skillInput = await screen.findByPlaceholderText('e.g., JavaScript');
    fireEvent.change(skillInput, { target: { value: 'React 19' } });
    fireEvent.click(screen.getByRole('button', { name: /^Update Skills$/i }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith('Skills updated successfully.');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('does not show a success toast when parent onSave returns { success: false }', async () => {
    const onSave = vi.fn().mockResolvedValue({ success: false, error: 'Database error' });

    render(
      <UnifiedProfileEditModal
        isOpen={true}
        onClose={vi.fn()}
        type="skills"
        data={[]}
        onSave={onSave}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Add Skill/i }));

    const skillInput = await screen.findByPlaceholderText('e.g., JavaScript');
    fireEvent.change(skillInput, { target: { value: 'GraphQL' } });
    fireEvent.click(screen.getByRole('button', { name: /^Add Skills$/i }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
    expect(toast.success).not.toHaveBeenCalled();
  });
});
