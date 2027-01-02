import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Club, Competition, CompetitionRegistration } from '@/features/college-admin';
import { updateClub, updateCompetitionRegistration } from '@/features/college-admin';
import { COMPETITION_STATUSES } from '../../../../../shared/curricular';
import { competitionToday } from '../../../../../shared/competitionSchedule';

const mocks = vi.hoisted(() => ({ post: vi.fn(), error: vi.fn(), success: vi.fn(), notice: vi.fn(),
  actor: { id: 'admin-fixture', email: 'admin@example.test', orgId: 'school-fixture' } as { id: string; email: string; orgId: string } | null }));
vi.mock('@/shared/api/apiClient', () => ({ apiPost: mocks.post }));
vi.mock('@/shared/model/authStore', () => ({ useAuthStore: (selector: (state: { user: typeof mocks.actor }) => unknown) => selector({ user: mocks.actor }) }));
vi.mock('@/shared/config/logging', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock('react-hot-toast', () => ({ default: Object.assign(mocks.notice, { error: mocks.error, success: mocks.success }) }));
vi.mock('@/features/college-admin', async () => ({
  ...await import('../../../../features/college-admin/api/clubsService'),
  ...await import('../../../../features/college-admin/api/competitionsService'),
}));
import SkillCurricular from '../SkillCurricular';

const club: Club = {
  club_id: 'club-fixture', school_id: 'school-fixture', name: 'Science club', category: 'science',
  description: 'Explore scientific questions', capacity: 10, meeting_day: null, meeting_time: null,
  location: null, members: ['learner@example.test'], is_active: true,
  created_at: '2026-01-01', updated_at: '2026-01-01',
};
const competition: Competition = {
  comp_id: 'competition-fixture', school_id: club.school_id, name: 'Science challenge', level: 'district',
  competition_date: competitionToday(),
  status: 'ongoing', team_size_min: 1, team_size_max: 1, created_at: club.created_at, updated_at: club.updated_at,
};
const registration: CompetitionRegistration = {
  registration_id: 'registration-fixture', comp_id: competition.comp_id, learner_email: club.members[0],
  status: 'registered', registration_date: club.created_at, team_members: null,
};
let showCompetition = false;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.actor = { id: 'admin-fixture', email: 'admin@example.test', orgId: club.school_id };
  showCompetition = false;
  mocks.post.mockImplementation(async (path: string, body: Record<string, unknown>) => {
    if (path === '/college-admin/clubs') {
      if (body.action === 'get-clubs') return { data: [club] };
      if (body.action === 'update-club') return { data: { ...club, ...body } };
      if (body.action === 'mark-attendance') return { data: null };
      if (body.action === 'get-club-attendance') return { data: { session_topic: null, records: [] } };
    }
    if (path === '/college-admin/competitions') {
      if (body.action === 'get-all') return { data: showCompetition ? [competition] : [] };
      if (body.action === 'get-registrations') return { data: [registration] };
      if (body.action === 'update-registration') return { data: registration };
      if (body.action === 'register') return { data: registration };
      if (body.action === 'update') return { data: null };
    }
    if (path === '/school-admin/actions') {
      if (body.action === 'fetchSchoolId') return { data: { schoolId: club.school_id } };
      if (body.action === 'getCurricularLearners') return { data: [{ email: club.members[0], name: 'Fixture learner', grade: '10' }] };
    }
    throw new Error('Unexpected curricular fixture request');
  });
});
afterEach(cleanup);

async function editClub() {
  await screen.findByText(club.name);
  fireEvent.click(screen.getByRole('button', { name: 'Club actions' }));
  fireEvent.click(screen.getByRole('button', { name: /^Edit$/ }));
  return screen.getByRole('heading', { name: /Edit Club/ }).parentElement?.parentElement;
}

it('lists a canonical club and edits capacity without changing its identity', async () => {
  render(<SkillCurricular />);
  const modal = await editClub();
  if (!modal) throw new Error('Edit modal missing');
  const capacity = within(modal).getByRole('spinbutton');
  fireEvent.change(capacity, { target: { value: '12' } });
  fireEvent.click(within(modal).getByRole('button', { name: 'Update Club' }));
  await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/college-admin/clubs', expect.objectContaining({
    action: 'update-club', club_id: club.club_id, capacity: 12,
  })));
  expect(mocks.success).toHaveBeenCalledWith(expect.stringContaining('updated successfully'));
});

it('rejects empty and fractional capacity without sending a mutation', async () => {
  render(<SkillCurricular />);
  const modal = await editClub();
  if (!modal) throw new Error('Edit modal missing');
  for (const value of ['', '1.5']) {
    fireEvent.change(within(modal).getByRole('spinbutton'), { target: { value } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Update Club' }));
  }
  expect(mocks.error).toHaveBeenCalledTimes(2);
  expect(mocks.post.mock.calls.some(([, body]) => body.action === 'update-club')).toBe(false);
});

it('requires a session topic and sends attendance for the selected club members', async () => {
  render(<SkillCurricular />);
  await screen.findByText(club.name);
  expect(screen.queryByRole('button', { name: 'Save Attendance' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Update Club' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /View Details/ }));
  fireEvent.click(screen.getByRole('button', { name: /Mark Attendance/ }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save Attendance' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Save Attendance' }));
  expect(mocks.error).toHaveBeenCalledWith('Please enter a session topic');
  const topic = screen.getByPlaceholderText('e.g., Robot Assembly Workshop');
  fireEvent.change(topic, { target: { value: 'Synthetic session' } });
  fireEvent.click(screen.getByRole('button', { name: /^Present$/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Save Attendance' }));
  await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/college-admin/clubs', expect.objectContaining({
    action: 'mark-attendance', club_id: club.club_id, session_topic: 'Synthetic session',
    attendance_records: [{ learner_email: club.members[0], status: 'present' }],
  })));
});

it('editing a registration preserves competition status instead of copying registration status', async () => {
  showCompetition = true;
  render(<SkillCurricular />);
  await screen.findByText(club.name);
  fireEvent.click(screen.getByRole('tab', { name: /Competitions/ }));
  await screen.findByText(competition.name);
  fireEvent.click(screen.getByRole('button', { name: /^Register/ }));
  await screen.findByText('Registered Learners (1)');
  fireEvent.click(screen.getByRole('button', { name: /^Edit$/ }));
  fireEvent.change(screen.getByPlaceholderText('Any special requirements or notes'), { target: { value: 'Updated note' } });
  fireEvent.click(screen.getByRole('button', { name: 'Update Registration' }));
  await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/college-admin/competitions', expect.objectContaining({
    action: 'update-registration', registration_id: registration.registration_id, notes: 'Updated note',
  })));
  expect(mocks.post.mock.calls.some(([, body]) => body.action === 'update')).toBe(false);
  expect(mocks.error).not.toHaveBeenCalled();
});

it('uses the persisted competition status, ignores legacy browser overrides, and saves only supported statuses', async () => {
  const legacyKey = `sp:comp:${competition.comp_id}:manual_past`;
  localStorage.setItem(legacyKey, '1');
  try {
    showCompetition = true;
    render(<SkillCurricular />);
    await screen.findByText(club.name);
    fireEvent.click(screen.getByRole('tab', { name: /Competitions/ }));
    const card = (await screen.findByText(competition.name)).closest('article');
    if (!card) throw new Error('Competition card missing');
    expect(within(card).getByText('Ongoing')).toBeTruthy();
    expect(within(card).queryByText('Past')).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: 'Competition actions' }));
    fireEvent.click(within(card).getByRole('button', { name: /^Edit$/ }));
    const status = screen.getByRole('combobox', { name: 'Competition Status' });
    expect(status).toHaveValue(competition.status);
    expect(within(status).getAllByRole('option').map(option => (option as HTMLOptionElement).value)).toEqual([...COMPETITION_STATUSES]);
    fireEvent.change(status, { target: { value: 'completed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update Competition' }));
    await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/college-admin/competitions', expect.objectContaining({
      action: 'update', comp_id: competition.comp_id, status: 'completed',
    })));
    await waitFor(() => expect(within(card).getByText('Completed')).toBeTruthy());
    expect(localStorage.getItem(legacyKey)).toBe('1');
  } finally {
    localStorage.removeItem(legacyKey);
  }
});

it('blocks saving attendance when its existing session cannot be loaded', async () => {
  const original = mocks.post.getMockImplementation();
  mocks.post.mockImplementation((path: string, body: Record<string, unknown>) => {
    if (body.action === 'get-club-attendance') return Promise.reject(new Error('Synthetic attendance read failure'));
    if (!original) throw new Error('Missing fixture transport');
    return original(path, body);
  });
  render(<SkillCurricular />);
  await screen.findByText(club.name);
  fireEvent.click(screen.getByRole('button', { name: /View Details/ }));
  fireEvent.click(screen.getByRole('button', { name: /Mark Attendance/ }));
  await waitFor(() => expect(mocks.error).toHaveBeenCalledWith(expect.stringContaining('Failed to load attendance')));
  expect(screen.getByRole('button', { name: 'Save Attendance' })).toBeDisabled();
  expect(mocks.post.mock.calls.some(([, body]) => body.action === 'mark-attendance')).toBe(false);
});

async function openRegistration() {
  showCompetition = true;
  render(<SkillCurricular />);
  await screen.findByText(club.name);
  fireEvent.click(screen.getByRole('tab', { name: /Competitions/ }));
  await screen.findByText(competition.name);
  fireEvent.click(screen.getByRole('button', { name: /^Register/ }));
  await screen.findByText('Registered Learners (1)');
}

it('preserves current status across new registrations and cancelling an edit', async () => {
  await openRegistration();
  expect(screen.queryByRole('combobox', { name: 'Competition Status' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /^Edit$/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel Edit' }));
  for (let count = 1; count <= 2; count++) {
    fireEvent.change(screen.getByRole('combobox', { name: 'Learner Email' }), { target: { value: club.members[0] } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit Registration' }));
    await waitFor(() => expect(mocks.post.mock.calls.filter(([, body]) => body.action === 'register')).toHaveLength(count));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Learner Email' })).toHaveValue(''));
    expect(screen.queryByRole('combobox', { name: 'Competition Status' })).toBeNull();
  }
  expect(mocks.post.mock.calls.some(([, body]) => body.action === 'update')).toBe(false);
});

it('sends explicit club and team clears while preserving omitted fields', async () => {
  await updateClub(club.club_id, { meeting_day: null, meeting_time: null, location: '' });
  expect(mocks.post).toHaveBeenLastCalledWith('/college-admin/clubs', {
    action: 'update-club', club_id: club.club_id, meeting_day: null, meeting_time: null, location: null,
  });
  await updateClub(club.club_id, { name: 'Renamed fixture' });
  expect(mocks.post).toHaveBeenLastCalledWith('/college-admin/clubs', { action: 'update-club', club_id: club.club_id, name: 'Renamed fixture' });
  await updateCompetitionRegistration(registration.registration_id, { teamMembers: '' });
  expect(JSON.parse(JSON.stringify(mocks.post.mock.calls[mocks.post.mock.calls.length - 1]?.[1]))).toEqual({
    action: 'update-registration', registration_id: registration.registration_id, team_members: null,
  });
  await updateCompetitionRegistration(registration.registration_id, { notes: 'Only notes' });
  expect(JSON.parse(JSON.stringify(mocks.post.mock.calls[mocks.post.mock.calls.length - 1]?.[1]))).toEqual({
    action: 'update-registration', registration_id: registration.registration_id, notes: 'Only notes',
  });
});

function deferred<T>() {
  let resolveResult: (value: T) => void = () => { throw new Error('Fixture not initialized'); };
  let rejectResult: (reason: Error) => void = () => { throw new Error('Fixture not initialized'); };
  const promise = new Promise<T>((resolve, reject) => { resolveResult = resolve; rejectResult = reject; });
  return { promise, resolve: resolveResult, reject: rejectResult };
}

it('ignores an attendance request failure after its modal closes', async () => {
  const pending = deferred<{ data: { session_topic: string | null; records: [] } }>();
  const original = mocks.post.getMockImplementation();
  mocks.post.mockImplementation((path: string, body: Record<string, unknown>) => {
    if (body.action === 'get-club-attendance') return pending.promise;
    if (!original) throw new Error('Missing fixture transport');
    return original(path, body);
  });
  render(<SkillCurricular />);
  await screen.findByText(club.name);
  fireEvent.click(screen.getByRole('button', { name: /View Details/ }));
  fireEvent.click(screen.getByRole('button', { name: /Mark Attendance/ }));
  fireEvent.click(screen.getByRole('button', { name: /^Cancel$/ }));
  await act(async () => { pending.reject(new Error('Closed attendance fixture request')); });
  expect(mocks.error).not.toHaveBeenCalled();
});

it('keeps the current competition registrations when an older response arrives later', async () => {
  const older = deferred<{ data: CompetitionRegistration[] }>();
  const newer = deferred<{ data: CompetitionRegistration[] }>();
  const second = { ...competition, comp_id: 'second-fixture', name: 'Second fixture competition' };
  const original = mocks.post.getMockImplementation();
  mocks.post.mockImplementation((path: string, body: Record<string, unknown>) => {
    if (body.action === 'get-all') return Promise.resolve({ data: [competition, second] });
    if (body.action === 'get-registrations') return body.comp_id === competition.comp_id ? older.promise : newer.promise;
    if (!original) throw new Error('Missing fixture transport');
    return original(path, body);
  });
  render(<SkillCurricular />);
  await screen.findByText(club.name);
  fireEvent.click(screen.getByRole('tab', { name: /Competitions/ }));
  const open = (name: string) => {
    const card = screen.getByText(name).closest('article');
    if (!card) throw new Error('Competition card missing');
    fireEvent.click(within(card).getByRole('button', { name: /^Register/ }));
  };
  await screen.findByText(competition.name);
  open(competition.name);
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  open(second.name);
  await act(async () => { newer.resolve({ data: [{ ...registration, learner_email: 'newer@example.test' }] }); });
  expect(screen.getAllByText('newer@example.test').length).toBeGreaterThan(0);
  await act(async () => { older.resolve({ data: [{ ...registration, learner_email: 'older@example.test' }] }); });
  expect(screen.queryByText('older@example.test')).toBeNull();
  expect(screen.getAllByText('newer@example.test').length).toBeGreaterThan(0);
});

it('requires an authenticated identity and does not expose learner self-membership controls', async () => {
  mocks.actor = null;
  localStorage.setItem('userEmail', 'untrusted@example.test');
  const view = render(<SkillCurricular />);
  expect(screen.getByRole('alert')).toHaveTextContent('Sign in');
  expect(mocks.post).not.toHaveBeenCalled();
  mocks.actor = { id: 'admin-fixture', email: 'admin@example.test', orgId: club.school_id };
  view.rerender(<SkillCurricular />);
  await screen.findByText(club.name);
  expect(screen.queryByText('My Clubs Only')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Leave' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Manage' })).toBeEnabled();
  expect(mocks.post).toHaveBeenCalledWith('/school-admin/actions', { action: 'getCurricularLearners' });
  localStorage.removeItem('userEmail');
});

it('ignores a closed registration request failure and surfaces the active request failure', async () => {
  showCompetition = true;
  let pending = deferred<{ data: CompetitionRegistration[] }>();
  const original = mocks.post.getMockImplementation();
  mocks.post.mockImplementation((path: string, body: Record<string, unknown>) => {
    if (body.action === 'get-registrations') return pending.promise;
    if (!original) throw new Error('Missing fixture transport');
    return original(path, body);
  });
  render(<SkillCurricular />);
  await screen.findByText(club.name);
  fireEvent.click(screen.getByRole('tab', { name: /Competitions/ }));
  fireEvent.click(screen.getByRole('button', { name: /^Register/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await act(async () => { pending.reject(new Error('Closed fixture request')); });
  expect(mocks.error).not.toHaveBeenCalled();
  pending = deferred<{ data: CompetitionRegistration[] }>();
  fireEvent.click(screen.getByRole('button', { name: /^Register/ }));
  await act(async () => { pending.reject(new Error('Active fixture request')); });
  expect(mocks.error).toHaveBeenCalledWith('Failed to load competition registrations');
});

it('unmounts old account state and ignores its late club response', async () => {
  const old = deferred<{ data: Club[] }>();
  const current = { ...club, club_id: 'current-club-fixture', name: 'Current account club' };
  let reads = 0;
  const original = mocks.post.getMockImplementation();
  mocks.post.mockImplementation((path: string, body: Record<string, unknown>) => {
    if (body.action === 'get-clubs') return ++reads === 1 ? old.promise : Promise.resolve({ data: [current] });
    if (!original) throw new Error('Missing fixture transport');
    return original(path, body);
  });
  const view = render(<SkillCurricular />);
  mocks.actor = { id: 'other-admin-fixture', email: 'other@example.test', orgId: club.school_id };
  view.rerender(<SkillCurricular />);
  await screen.findByText(current.name);
  await act(async () => { old.resolve({ data: [club] }); });
  expect(screen.queryByText(club.name)).toBeNull();
  expect(screen.getByText(current.name)).toBeTruthy();
});

it('does not send a follow-up status mutation after the registration view closes', async () => {
  const pending = deferred<{ data: CompetitionRegistration }>();
  const original = mocks.post.getMockImplementation();
  mocks.post.mockImplementation((path: string, body: Record<string, unknown>) => {
    if (body.action === 'register') return pending.promise;
    if (!original) throw new Error('Missing fixture transport');
    return original(path, body);
  });
  await openRegistration();
  fireEvent.change(screen.getByRole('combobox', { name: 'Learner Email' }), { target: { value: club.members[0] } });
  fireEvent.click(screen.getByRole('button', { name: 'Submit Registration' }));
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await act(async () => { pending.resolve({ data: registration }); });
  expect(mocks.post.mock.calls.some(([, body]) => body.action === 'update')).toBe(false);
  expect(mocks.success).not.toHaveBeenCalled();
});
