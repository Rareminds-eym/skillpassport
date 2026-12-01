import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

vi.mock('@/shared/model/authStore', () => ({
  useUser: () => ({ email: 'learner@example.com', id: 'learner-1' }),
}));

vi.mock('@/shared/model/themeStore', () => ({
  useTheme: () => ({ theme: 'light' }),
}));

vi.mock('@/features/subscription/model/useFeatureGate', () => ({
  useFeatureGate: () => true,
}));

vi.mock('@/entities/learner', () => ({
  useLearnerDataByEmail: () => ({
    learnerData: { id: 'l-1', technicalSkills: ['React'], softSkills: ['Leadership'] },
    updateTechnicalSkills: vi.fn(),
    updateSoftSkills: vi.fn(),
  }),
  useLearnerMessageNotifications: vi.fn(),
  useLearnerUnreadCount: () => ({ unreadCount: 0 }),
}));

vi.mock('@/entities/learner/model/useLearnerRealtimeActivities', () => ({
  useLearnerRealtimeActivities: () => ({}),
}));

vi.mock('@/features/opportunities', () => ({
  useAIJobMatching: () => ({ matchedJobs: [], loading: false }),
}));

vi.mock('@/widgets/learner-dashboard', () => ({
  SuggestedNextSteps: () => <div data-testid="suggested-next-steps" />,
  RecentUpdatesCard: () => <div data-testid="recent-updates-card" />,
}));

import MySkills from '../MySkills';

describe('MySkills - SkillsEditModal Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders without ReferenceError when clicking Add Technical Skills or Add Soft Skills', () => {
    render(<MySkills />);

    // Click "Add Skills" button
    const addButtons = screen.getAllByRole('button', { name: /Add Skills/i });
    expect(addButtons.length).toBeGreaterThan(0);

    // Clicking should open SkillsEditModal without throwing ReferenceError: SkillsEditModal is not defined
    expect(() => {
      fireEvent.click(addButtons[0]);
    }).not.toThrow();

    // Verify modal is displayed and opened successfully
    expect(screen.getAllByText('Technical Skills').length).toBeGreaterThanOrEqual(2);
  });
});
