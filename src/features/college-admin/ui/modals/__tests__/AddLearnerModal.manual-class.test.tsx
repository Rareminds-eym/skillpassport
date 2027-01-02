import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import AddLearnerModal from '../AddLearnerModal';

const f = vi.hoisted(() => ({ post: vi.fn(), create: vi.fn(), update: vi.fn(), upload: vi.fn(), classes: vi.fn(), context: vi.fn() }));
vi.mock('@/shared/api/apiClient', () => ({ apiPost: f.post }));
vi.mock('@/shared/api/storageApiService', () => ({ uploadFile: f.upload }));
vi.mock('@/entities/user/api/userApiService', () => ({ default: { createLearner: f.create, updatelearnerDocuments: f.update } }));
vi.mock('@/shared/model/authStore', () => ({ useAuthStore: { getState: () => ({ user: { email: 'admin@example.test' } }) } }));

const cls = (grade: string, section: string | null, academic_year = '2026-2027', max: number | null = 30, current = 0) =>
  ({ id: `${grade}${section}${academic_year}`, grade, section, academic_year, max_learners: max, current_learners: current });
const CLASSES = [cls('10', 'A'), cls('5', 'B', '2026-27', 2, 2), cls('5', 'A'), cls('5', 'C', '2026-2027', null, 99), cls('6', 'A', '2027-2028'), cls('7', 'A', '2026'), cls('8', null)];

beforeEach(() => {
  vi.clearAllMocks();
  // jsdom has no object URLs.
  URL.createObjectURL = vi.fn(() => 'blob:photo');
  URL.revokeObjectURL = vi.fn();
  f.context.mockResolvedValue({ data: { id: 'school-id', organization_type: 'school' } });
  f.classes.mockResolvedValue({ data: CLASSES });
  f.post.mockImplementation((_path: string, body: { action: string }) =>
    body.action === 'get-admission-classes' ? f.classes() : f.context());
  f.create.mockResolvedValue({ data: { data: { authUserId: 'sso-user-id' } } });
  f.upload.mockResolvedValue({ success: true, url: 'https://storage.example.test/document.pdf' });
  f.update.mockResolvedValue({ success: true });
});
afterEach(cleanup);

const field = (label: RegExp) => screen.getByLabelText(label) as unknown as HTMLSelectElement;
const year = () => field(/^Academic Year/);
const grade = () => field(/^Grade/);
const section = () => field(/^Section/);
const choices = (select: HTMLSelectElement) => [...select.options].slice(1).map(option => option.text);
const choose = (select: HTMLSelectElement, value: string) => fireEvent.change(select, { target: { value } });

function open(props = { showSchoolClass: true }) {
  const view = render(<AddLearnerModal isOpen onClose={() => {}} {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Manual Entry' }));
  return view.container;
}
async function openReady() {
  const container = open();
  await waitFor(() => expect(year()).toBeEnabled());
  return container;
}
function fillOthers(container: HTMLElement) {
  const values: Record<string, string> = {
    "Enter learner's full name": 'QA Learner', 'learner@example.com': 'learner@example.test',
    ENR2024001: 'ENR-QA-1', ROLL2024001: 'ROLL-QA-1', "Guardian's full name": 'QA Guardian',
    'guardian@example.com': 'guardian@example.test', 'Street address, building, etc.': 'QA Street',
    'City name': 'QA City', 'State/Province': 'QA State', '123456': '600001', 'District name': 'QA District',
  };
  for (const [placeholder, value] of Object.entries(values)) fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value } });
  for (const input of container.querySelectorAll('input[type=tel]')) fireEvent.change(input, { target: { value: '9876543210' } });
  fireEvent.change(container.querySelector('input[type=date]')!, { target: { value: '2015-01-01' } });
  for (const select of container.querySelectorAll('select')) {
    const option = [...select.options].find(({ value }) => ['General', 'Merit', 'Male', 'A+', 'Father'].includes(value));
    if (option) choose(select, option.value);
  }
  const file = new File(['%PDF-1.4 synthetic'], 'document.pdf', { type: 'application/pdf' });
  fireEvent.change(container.querySelector('input[type=file][multiple]')!, { target: { files: [file] } });
}
const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Add Learner' }));

it('offers only the classes that exist for the choice before them', async () => {
  await openReady();
  expect(choices(year())).toEqual(['2027-2028', '2026-2027']);
  expect(grade()).toBeDisabled();
  expect(section()).toBeDisabled();
  choose(year(), '2026-2027');
  expect(choices(grade())).toEqual(['5', '10']);
  choose(grade(), '5');
  expect(choices(section())).toEqual(['A', 'B (Full)', 'C']);
  expect([...section().options].map(option => option.disabled)).toEqual([false, false, true, false]);
});

it('marks a duplicated class as full only when every copy is full', async () => {
  f.classes.mockResolvedValue({ data: [cls('5', 'A', '2026-2027', 1, 1), cls('5', 'a', '2026-27', 1, 0)] });
  await openReady();
  choose(year(), '2026-2027');
  choose(grade(), '5');
  expect(choices(section())).toEqual(['A']);
});

it('clears the later choices when the year or the grade changes', async () => {
  await openReady();
  choose(year(), '2026-2027'); choose(grade(), '5'); choose(section(), 'A');
  choose(grade(), '10');
  expect(section()).toHaveValue('');
  choose(section(), 'A');
  choose(year(), '2027-2028');
  expect(grade()).toHaveValue('');
  expect(section()).toHaveValue('');
});

it('requires the class and sends it to the server', async () => {
  const container = await openReady();
  fillOthers(container);
  for (const [message, select, value] of [
    ['Academic Year is required', year, '2026-2027'], ['Grade is required', grade, '5'], ['Section is required', section, 'A'],
  ] as const) {
    submit();
    expect(await screen.findByText(message)).toBeVisible();
    choose(select(), value);
  }
  expect(f.create).not.toHaveBeenCalled();
  submit();
  await waitFor(() => expect(f.create).toHaveBeenCalledWith(expect.objectContaining({
    schoolId: 'school-id', learner: expect.objectContaining({ grade: '5', section: 'A', academicYear: '2026-2027' }),
  })));
});

it('asks for a class to be created when none can be used', async () => {
  f.classes.mockResolvedValue({ data: [cls('7', 'A', '2026'), cls('8', null)] });
  await openReady();
  expect(screen.getByText(/Please create a class first/)).toBeVisible();
});

it('lets the admin retry when the classes cannot be loaded', async () => {
  f.classes.mockRejectedValueOnce(new Error('offline'));
  open();
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the classes.');
  expect(year()).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(year()).toBeEnabled());
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps the entered data and refreshes the classes when the server rejects the class', async () => {
  f.create.mockRejectedValueOnce(new Error('Class 5-A (2026-2027) is full'));
  const container = await openReady();
  fillOthers(container);
  choose(year(), '2026-2027'); choose(grade(), '5'); choose(section(), 'A');
  f.classes.mockResolvedValue({ data: [cls('5', 'A', '2026-2027', 30, 30)] });
  submit();
  expect(await screen.findByText('Class 5-A (2026-2027) is full')).toBeVisible();
  await waitFor(() => expect(choices(section())).toEqual(['A (Full)']));
  expect(f.classes).toHaveBeenCalledTimes(2);
  expect(screen.getByText('Class 5-A (2026-2027) is full')).toBeVisible();
  expect(screen.getByPlaceholderText("Enter learner's full name")).toHaveValue('QA Learner');
  expect(f.upload).not.toHaveBeenCalled();
});

it('clears a chosen class that no longer exists after the refresh', async () => {
  f.create.mockRejectedValueOnce(new Error('Class 5-A does not exist. Please create the class first.'));
  const container = await openReady();
  fillOthers(container);
  choose(year(), '2026-2027'); choose(grade(), '5'); choose(section(), 'A');
  f.classes.mockResolvedValue({ data: [cls('10', 'A')] });
  submit();
  await waitFor(() => expect(year()).toHaveValue(''));
  expect(grade()).toHaveValue('');
});

const PHOTO = new File(['image'], 'photo.png', { type: 'image/png' });
const choosePhoto = (file: File) => fireEvent.change(screen.getByLabelText(/^Profile Picture/), { target: { files: [file] } });
const chooseClass = () => { choose(year(), '2026-2027'); choose(grade(), '5'); choose(section(), 'A'); };
const photoUploads = () => f.upload.mock.calls.filter(([, options]) => options.context === 'profile_photo');

it('adds a learner without a profile picture', async () => {
  const container = await openReady();
  fillOthers(container);
  chooseClass();
  submit();
  await waitFor(() => expect(f.create).toHaveBeenCalledTimes(1));
  expect(photoUploads()).toEqual([]);
  expect(f.create.mock.calls[0][0].learner).not.toHaveProperty('profilePicture');
});

it('previews the profile picture, uploads it first and sends its link', async () => {
  f.upload.mockResolvedValue({ success: true, url: 'https://storage.example.test/photo.png' });
  const container = await openReady();
  fillOthers(container);
  chooseClass();
  choosePhoto(PHOTO);
  expect(screen.getByAltText('Selected profile picture')).toHaveAttribute('src', 'blob:photo');
  submit();
  await waitFor(() => expect(f.create).toHaveBeenCalledTimes(1));
  expect(photoUploads()).toEqual([[PHOTO, { filename: 'photo.png', context: 'profile_photo' }]]);
  expect(f.create.mock.calls[0][0].learner.profilePicture).toBe('https://storage.example.test/photo.png');
});

it('does not send a picture that was removed', async () => {
  const container = await openReady();
  fillOthers(container);
  chooseClass();
  choosePhoto(PHOTO);
  fireEvent.click(screen.getByRole('button', { name: 'Remove picture' }));
  expect(screen.queryByAltText('Selected profile picture')).toBeNull();
  submit();
  await waitFor(() => expect(f.create).toHaveBeenCalledTimes(1));
  expect(photoUploads()).toEqual([]);
});

it.each([
  [new File(['x'], 'cv.pdf', { type: 'application/pdf' }), 'The profile picture must be a JPG, PNG or WebP image.'],
  [Object.defineProperty(new File(['x'], 'big.png', { type: 'image/png' }), 'size', { value: 6 * 1024 * 1024 }), /too large/],
])('refuses a file that cannot be a profile picture (%#)', async (file, message) => {
  await openReady();
  choosePhoto(file);
  expect(screen.getByRole('alert')).toHaveTextContent(message);
  expect(screen.queryByAltText('Selected profile picture')).toBeNull();
});

it('creates no account when the picture upload fails, and uploads it only once after that', async () => {
  f.upload.mockRejectedValueOnce(new Error('offline'));
  f.create.mockRejectedValueOnce(new Error('Try later'));
  const container = await openReady();
  fillOthers(container);
  chooseClass();
  choosePhoto(PHOTO);
  submit();
  expect(await screen.findByText(/profile picture could not be uploaded/)).toBeVisible();
  expect(f.create).not.toHaveBeenCalled();
  submit();
  expect(await screen.findByText('Try later')).toBeVisible();
  await waitFor(() => expect(year()).toBeEnabled());
  submit();
  await waitFor(() => expect(f.create).toHaveBeenCalledTimes(2));
  expect(photoUploads()).toHaveLength(2); // the failed one and the one that worked
});

it('does not change the college form', async () => {
  f.context.mockResolvedValue({ data: { id: 'college-id', organization_type: 'college' } });
  const container = open({ showSchoolClass: false });
  for (const label of [/^Academic Year/, /^Grade/, /^Section/, /^Profile Picture/]) expect(screen.queryByLabelText(label)).toBeNull();
  fillOthers(container);
  submit();
  await waitFor(() => expect(f.create).toHaveBeenCalledTimes(1));
  expect(f.classes).not.toHaveBeenCalled();
  for (const key of ['grade', 'section', 'academicYear']) expect(f.create.mock.calls[0][0].learner).not.toHaveProperty(key);
});
