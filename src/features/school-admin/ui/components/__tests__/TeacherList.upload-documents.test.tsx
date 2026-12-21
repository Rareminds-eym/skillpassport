import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ api: vi.fn(), canAdd: true }));
vi.mock('@/shared/api/apiClient', () => ({ apiPost: m.api }));
vi.mock('@/shared/model/authStore', () => {
  const user = { id: 'admin', email: 'admin@example.com', role: 'school_admin' };
  return { useUser: () => user };
});
vi.mock('@/entities/user', () => ({ useUserRole: () => ({ canAddTeacher: () => m.canAdd }) }));
vi.mock('@/features/analytics', () => ({ KPICard: ({ title }: { title: string }) => <div>{title}</div> }));
vi.mock('@/features/school-admin', () => ({ DocumentViewerModal: () => <div>document viewer</div> }));
vi.mock('../../modals/UploadTeacherDocumentsModal', () => ({
  default: ({ teacher, onClose }: { teacher: { first_name: string }; onClose: () => void }) => (
    <div role="dialog" aria-label="upload modal">
      uploading for {teacher.first_name}
      <button type="button" onClick={onClose}>close modal</button>
    </div>
  ),
}));

import TeacherList from '../TeacherList';

const base = {
  teacher_id: 'T', email: 'x@example.com', phone_number: '9876543210', onboarding_status: 'active', subject_expertise: [],
  role: 'subject_teacher', school_id: 's1', created_at: '2026-12-01', experience_years: 0,
};
const bulkNoDocs = { ...base, id: 't1', first_name: 'Bulk', last_name: 'NoDocs', metadata: { source: 'bulk_teacher_import' } };
const bulkWithDocs = { ...base, id: 't2', first_name: 'Bulk', last_name: 'Done', metadata: { source: 'bulk_teacher_import' }, degree_certificate_url: 'd', id_proof_url: 'i' };
const manual = { ...base, id: 't3', first_name: 'Manual', last_name: 'Teacher', metadata: { source: 'school_admin_added' } };

beforeEach(() => {
  vi.clearAllMocks();
  m.canAdd = true;
  m.api.mockImplementation(async (_path: string, body: { action: string }) =>
    body.action === 'get-school-id' ? { data: { school_id: 's1' } } : { data: [bulkNoDocs, bulkWithDocs, manual] });
});
afterEach(cleanup);

function rowFor(name: string) {
  return screen.getByText(name).closest('tr') as HTMLElement;
}

describe('Teachers list: Upload documents for bulk-imported teachers', () => {
  it('shows the button only for bulk-imported teachers who still miss documents', async () => {
    render(<TeacherList />);
    await screen.findByText('Bulk NoDocs');
    expect(within(rowFor('Bulk NoDocs')).getByRole('button', { name: /Upload documents/ })).toBeInTheDocument();
    expect(within(rowFor('Bulk Done')).queryByRole('button', { name: /Upload documents/ })).toBeNull();
    expect(within(rowFor('Bulk Done')).getByRole('button', { name: /Docs/ })).toBeInTheDocument();
    expect(within(rowFor('Manual Teacher')).queryByRole('button', { name: /Upload documents/ })).toBeNull();
  });

  it('opens the lazy upload modal for that teacher', async () => {
    render(<TeacherList />);
    await screen.findByText('Bulk NoDocs');
    fireEvent.click(within(rowFor('Bulk NoDocs')).getByRole('button', { name: /Upload documents/ }));
    expect(await screen.findByRole('dialog', { name: 'upload modal' })).toHaveTextContent('uploading for Bulk');
    fireEvent.click(screen.getByRole('button', { name: 'close modal' }));
    expect(screen.queryByRole('dialog', { name: 'upload modal' })).toBeNull();
  });

  it('hides the button from users who cannot add teachers', async () => {
    m.canAdd = false;
    render(<TeacherList />);
    await screen.findByText('Bulk NoDocs');
    expect(screen.queryByRole('button', { name: /Upload documents/ })).toBeNull();
  });
});
