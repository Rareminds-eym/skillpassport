import {afterEach, expect, it, vi} from 'vitest';
import {cleanup, fireEvent, render, screen} from '@testing-library/react';

const fixture = vi.hoisted(() => ({pages: [] as number[]}));
vi.mock('@/entities/learner/model/useAdminLearners', () => ({
  useLearners: ({page = 1, loadAll = false}: {page?: number; loadAll?: boolean}) => {
    if (!loadAll) fixture.pages.push(page);
    const learners = Array.from({length: 12}, (_, i) => ({id: `p${page}-${i}`, name: `Learner ${page}-${i}`, email: `l${page}-${i}@example.invalid`, subjects: [], skills: [], admission_status: 'approved'}));
    return {learners, loading: false, error: null, totalCount: 60, refetch: vi.fn()};
  },
}));
vi.mock('@/shared/ui', () => ({SearchBar: () => null}));
vi.mock('@/features/learner-profile', () => ({LearnerProfileDrawer: () => null, SchoolAdmissionNoteModal: () => null}));
vi.mock('@/features/college-admin', () => ({AddLearnerModal: () => null}));
vi.mock('@/features/assessment', () => ({AssessmentReportDrawer: () => null, getLatestResult: vi.fn()}));
vi.mock('@/shared/config/logging', () => ({getLogger: () => ({info: vi.fn(), warn: vi.fn(), error: vi.fn()})}));
import LearnerAdmissions from '../LearnerAdmissions';

afterEach(cleanup);

it('shows page buttons for more learners than fit on one page and loads the chosen page', () => {
  render(<LearnerAdmissions/>);
  // 60 learners, 12 per page -> pages 1 to 5
  for (const page of ['1', '2', '3', '4', '5']) expect(screen.getByRole('button', {name: page})).toBeVisible();
  expect(screen.getByRole('button', {name: /Previous/})).toBeDisabled();

  fireEvent.click(screen.getByRole('button', {name: '2'}));

  expect(fixture.pages.at(-1)).toBe(2);
  expect(screen.getByText('Learner 2-0')).toBeInTheDocument();
});
