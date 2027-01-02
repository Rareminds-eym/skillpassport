import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ available: vi.fn(), openModal: vi.fn(), apiGet: vi.fn(), apiPost: vi.fn(), viewCertificate: vi.fn() }));
vi.mock('@/features/certificate-generation', () => ({
  useCertificateModal: () => ({ openModal: m.openModal }),
  useCertificateAvailability: () => m.available,
}));
vi.mock('@/shared/ui', () => ({ CertificateNameModal: () => null }));
vi.mock('@/shared/model/authStore', () => ({ useUser: () => ({ id: 'user-1', email: 'a@example.invalid' }) }));
vi.mock('@/entities/learner', () => ({ useLearnerDataById: () => ({ learnerData: { id: 'learner-1' } }) }));
vi.mock('@/shared/api/apiClient', () => ({ apiGet: m.apiGet, apiPost: m.apiPost }));
vi.mock('@/shared/lib/certificateUtils', () => ({
  downloadCertificate: vi.fn(),
  getCertificateViewUrl: (link, name) => `${link}#${name}`,
  viewCertificate: m.viewCertificate,
}));
import ModernLearningCard from '../ModernLearningCard';

const item = {
  id: 'enrollment-1', type: 'course_enrollment', source: 'course_enrollment', course_id: 'course-1', title: 'Maths',
  course: 'Maths', status: 'completed', completedModules: 1, totalModules: 1, skills: [], certificateUrl: '',
};
const show = (viewMode, overrides = {}) =>
  render(<MemoryRouter><ModernLearningCard item={{ ...item, ...overrides }} viewMode={viewMode} /></MemoryRouter>);

describe.each(['grid', 'list'])('ModernLearningCard certificate button (%s view)', viewMode => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.apiPost.mockResolvedValue({ data: null });
    m.apiGet.mockResolvedValue({ data: { id: 'learner-1', name: 'Asha', learner_type: 'teacher' } });
  });

  it('is hidden when no design is set up for this course and learner', () => {
    m.available.mockReturnValue(false);
    show(viewMode);
    expect(screen.queryByText('Get Certificate')).toBeNull();
    expect(screen.getByText('Course Completed')).toBeTruthy();
    expect(m.available).toHaveBeenCalledWith('course-1');
  });

  it('is shown and opens the popup when a design is set up', async () => {
    m.available.mockReturnValue(true);
    show(viewMode);
    fireEvent.click(screen.getByText('Get Certificate'));
    await waitFor(() => expect(m.openModal).toHaveBeenCalledWith(expect.objectContaining({ courseId: 'course-1', learnerId: 'learner-1' })));
  });

  it('opens an issued certificate with the course name', () => {
    show(viewMode, { certificateUrl: '/cert' });
    fireEvent.click(screen.getByTitle('More options'));
    fireEvent.click(screen.getByText('View Certificate'));
    expect(m.viewCertificate).toHaveBeenCalledWith('/cert', 'Maths');
  });
});
