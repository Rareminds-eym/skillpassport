// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../../../lib/auth', () => ({ withAuth: (handler: unknown) => handler }));
vi.mock('../../../lib/supabase', () => ({ getServiceClient: () => ({ from: mocks.from }) }));
import { onRequestPost } from '../../../api/college-admin/actions';

beforeEach(() => vi.clearAllMocks());

it('uses lecturer names before email and resolves assignments by lecturer or user ID', async () => {
  const faculty = [
    { id: 'lecturer', user_id: 'user', first_name: ' Anu ', last_name: ' Rao ', users: { firstName: null, lastName: null, email: 'anu@example.test' } },
    { id: 'linked', user_id: 'linked-user', first_name: ' ', last_name: null, users: { firstName: 'Hari', lastName: 'Shah', email: 'hari@example.test' } },
    { id: 'last-only', user_id: 'last-user', first_name: null, last_name: 'Raman', users: { email: 'raman@example.test' } },
    { id: 'nameless', user_id: 'nameless-user', first_name: null, last_name: null, users: { email: 'faculty@example.test' } },
  ];
  const assignments = ['lecturer', 'user', 'linked', 'last-only', 'nameless', null];
  mocks.from.mockImplementation((table: string) => {
    const data = table === 'college_lecturers' ? faculty : table === 'program_sections'
      ? assignments.map((faculty_id, index) => ({ id: String(index), faculty_id })) : [];
    const result = Promise.resolve({ data, error: null });
    const query = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
      then: result.then.bind(result) };
    return query;
  });
  const response = await onRequestPost({
    request: new Request('https://fixture.invalid/api/college-admin/actions', { method: 'POST', body: JSON.stringify({ action: 'get-program-sections-data', college_id: 'college' }) }),
    env: {}, data: { user: { sub: 'admin' } },
  } as Parameters<typeof onRequestPost>[0]);
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.data.sectionsData.map((section: { faculty_name: string | null }) => section.faculty_name))
    .toEqual(['Anu Rao', 'Anu Rao', 'Hari Shah', 'Raman', 'faculty@example.test', null]);
});
