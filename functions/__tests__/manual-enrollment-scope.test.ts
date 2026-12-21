// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ create: vi.fn(), gate: vi.fn(), type: 'college', classes: vi.fn(), filters: [] as unknown[][] }));
vi.mock('../lib/supabase', () => ({ createSupabaseAdminClient: () => ({ from: (table: string) => {
  const q = { select: () => q, eq: (...args: unknown[]) => { f.filters.push([table, ...args]); return q; }, then: (resolve: (value: unknown) => unknown) => Promise.resolve(f.classes()).then(resolve), maybeSingle: async () => ({ data: { id: 'org', organization_type: f.type }, error: null }) };
  return q;
} }) }));
vi.mock('../lib/admin-gate', () => ({
  requireAdminRequestFeature: f.gate,
  resolveAdminOrganizationId: vi.fn(async () => 'org'),
}));
import { handleCreateLearner } from '../api/user/handlers/authenticated';
const actor = { id: 'verified-admin', org_id: 'org', roles: ['college_admin'] };
const body = { userEmail: 'spoofed@example.test', collegeId: 'org', learner: { name: 'Learner', email: 'learner@example.test', contactNumber: '1234567890', rollNumber: '12', district: 'District' } };
const post = (value: unknown = body, caller = actor, env: Record<string, unknown> = { CLOUDFLARE_R2_PUBLIC_URL: 'https://files.example.test' }) => handleCreateLearner(new Request('https://app.test/api/user/create-learner', { method: 'POST', body: JSON.stringify(value) }), { SSO_SERVICE: { createLearnerUser: f.create }, ...env } as never, caller);
beforeEach(() => { vi.clearAllMocks(); f.type = 'college'; f.filters = []; f.gate.mockResolvedValue(null); f.create.mockResolvedValue({ success: true, user_id: 'learner' }); });
it('uses verified actor and tenant, ignoring the client-supplied admin email', async () => {
  expect((await post()).status).toBe(200);
  expect(f.create).toHaveBeenCalledWith(expect.objectContaining({ organization_id: 'org', metadata: expect.objectContaining({ addedBy: 'verified-admin', college_id: 'org', roll_number: '12', district_name: 'District' }) }));
});
it('rejects another tenant before provisioning', async () => {
  expect((await post({ ...body, collegeId: 'other' })).status).toBe(403);
  expect(f.create).not.toHaveBeenCalled();
});
it('preserves the admission entitlement denial', async () => {
  f.gate.mockResolvedValue(new Response('Denied', { status: 403 }));
  expect((await post()).status).toBe(403);
  expect(f.create).not.toHaveBeenCalled();
});
it('rejects an authenticated learner claiming to be an admin through body email', async () => {
  expect((await post(body, { ...actor, roles: ['learner'] })).status).toBe(403);
  expect(f.create).not.toHaveBeenCalled();
});

it('preserves enrollment by an authorized college educator in the verified college', async () => {
  expect((await post(body, { ...actor, roles: ['college_educator'] })).status).toBe(200);
  expect(f.create).toHaveBeenCalledWith(expect.objectContaining({ organization_id: 'org' }));
});
it('preserves the existing school educator flow without trusting a body email', async () => {
  f.type = 'school';
  expect((await post({ ...body, collegeId: undefined, schoolId: 'org' }, { ...actor, roles: ['educator'] })).status).toBe(200);
  expect(f.create).toHaveBeenCalledWith(expect.objectContaining({ organization_id: 'org', metadata: expect.objectContaining({ school_id: 'org', college_id: null }) }));
});

it('rejects an educator targeting another institution', async () => {
  expect((await post({ ...body, collegeId: 'other' }, { ...actor, roles: ['college_educator'] })).status).toBe(403);
  expect(f.create).not.toHaveBeenCalled();
});

it('rejects an invalid guardian email before any account is created', async () => {
  const response = await post({ ...body, learner: { ...body.learner, guardianEmail: 'not-an-email' } });
  expect(response.status).toBe(400);
  expect((await response.json() as { error: unknown }).error).toMatchObject({ code: 'VALIDATION_ERROR', message: 'Invalid guardian email format' });
  expect(f.create).not.toHaveBeenCalled();
});
it.each([{}, { guardianEmail: '' }, { guardianEmail: null }])('accepts a learner without a guardian email (%j)', async (guardian) => {
  expect((await post({ ...body, learner: { ...body.learner, ...guardian } })).status).toBe(200);
});

describe('school class', () => {
  const schoolActor = { ...actor, roles: ['school_admin'] };
  const add = (learner: Record<string, unknown>, caller = schoolActor) =>
    post({ userEmail: 'admin@example.test', schoolId: 'org', learner: { ...body.learner, ...learner } }, caller);
  const class5A = { id: '5A', grade: '5', section: 'A', academic_year: '2026-2027', max_learners: 30, current_learners: 29 };
  const metadata = () => f.create.mock.calls[0][0].metadata;
  beforeEach(() => { f.type = 'school'; f.classes.mockReturnValue({ data: [class5A], error: null }); });

  it("sends the matched class's own values and the guardian details to SSO", async () => {
    const guardian = { guardianEmail: 'parent@example.test', guardianRelation: 'Father' };
    expect((await add({ grade: '5', section: 'a', academicYear: '2026-27', ...guardian })).status).toBe(200);
    expect(metadata()).toMatchObject({ grade: '5', section: 'A', admission_academic_year: '2026-2027', ...guardian });
    expect(f.filters).toContainEqual(['school_classes', 'school_id', 'org']);
  });

  it.each([
    ['unknown class', { grade: '6', section: 'A' }, 'Class 6-A does not exist. Please create the class first.', [class5A]],
    ['other year', { grade: '5', section: 'A', academicYear: '2027-2028' }, 'Class 5-A does not exist for academic year 2027-2028', [class5A]],
    ['full class', { grade: '5', section: 'A' }, 'Class 5-A (2026-2027) is full', [{ ...class5A, current_learners: 30 }]],
    ['duplicate class', { grade: '5', section: 'A' }, 'More than one class 5-A exists for academic year 2026-2027', [class5A, { ...class5A, id: 'copy' }]],
    ['no section', { grade: '5' }, 'Section is required when grade is provided', [class5A]],
    ['no grade', { section: 'A' }, 'Grade is required when section is provided', [class5A]],
    ['unreadable year', { grade: '5', section: 'A', academicYear: '2026' }, 'Invalid academic year. Use YYYY-YYYY, for example 2026-2027', [class5A]],
    ['year only', {}, 'Grade, section and academic year are required', [class5A]],
  ])('rejects %s before any account is created', async (_case, learner, message, classes) => {
    f.classes.mockReturnValue({ data: classes, error: null });
    const response = await add({ academicYear: '2026-2027', ...learner });
    expect(response.status).toBe(400);
    expect((await response.json() as { error: unknown }).error).toMatchObject({ code: 'VALIDATION_ERROR', message });
    expect(f.create).not.toHaveBeenCalled();
  });

  it('sends the profile picture, which is optional, to SSO', async () => {
    const picture = 'https://files.example.test/uploads/admin/photo.png';
    expect((await add({ profilePicture: picture })).status).toBe(200);
    expect(metadata().profilePicture).toBe(picture);
    f.create.mockClear();
    expect((await add({})).status).toBe(200);
    expect(metadata().profilePicture).toBeUndefined();
  });

  it.each([
    'https://i.pravatar.cc/150?img=12', // sample link in the educator CSV template
    'http://files.example.test/photo.png',
    'https://files.example.test.evil.test/photo.png',
    'https://files.example.test@evil.test/photo.png',
    'javascript:alert(1)',
    'photo.png',
    `https://files.example.test/${'a'.repeat(500)}`,
    5,
  ])('adds the learner without the picture link %s, which is not from our storage', async (profilePicture) => {
    expect((await add({ profilePicture })).status).toBe(200);
    expect(metadata().profilePicture).toBeUndefined();
  });

  it('accepts the link the upload returns when no public storage address is set', async () => {
    const picture = 'https://app.test/api/storage/document-access?key=uploads%2Fphoto.png&mode=inline';
    const send = (profilePicture: string) =>
      post({ schoolId: 'org', learner: { ...body.learner, profilePicture } }, schoolActor, {});
    expect((await send(picture)).status).toBe(200);
    expect(metadata().profilePicture).toBe(picture);
    f.create.mockClear();
    expect((await send('https://i.pravatar.cc/150?img=12')).status).toBe(200);
    expect(metadata().profilePicture).toBeUndefined();
  });

  it('creates no account when the classes cannot be read', async () => {
    f.classes.mockReturnValue({ data: null, error: { code: 'XX000', message: 'boom' } });
    expect((await add({ grade: '5', section: 'A', academicYear: '2026-2027' })).status).toBe(500);
    expect(f.create).not.toHaveBeenCalled();
  });

  it.each([
    ['without a class', {}],
    ['with an unknown class', { grade: '9', section: 'Z', academicYear: '2026-27' }],
    ['with only an academic year', { academicYear: '2026-27' }],
    ['with a picture', { profilePicture: 'from-csv.png' }],
  ])('keeps educator requests %s working as before', async (_case, learner) => {
    expect((await add(learner, { ...actor, roles: ['educator'] })).status).toBe(200);
    expect(metadata().profilePicture).toBeUndefined();
    expect(f.classes).not.toHaveBeenCalled();
    expect(metadata()).toMatchObject('grade' in learner ? { grade: '9', section: 'Z' } : {});
    expect(metadata().admission_academic_year).toBeUndefined();
  });

  it.each([
    [{ success: false, errorCode: 'SEAT_LIMIT_EXCEEDED' }, 403, 'SEAT_LIMIT_EXCEEDED'],
    [{ success: false, error: 'User already exists' }, 409, 'LEARNER_ALREADY_EXISTS'],
    [{ success: false, error: 'down' }, 500, 'SSO_ERROR'],
  ])('keeps the existing SSO errors (%#)', async (result, status, code) => {
    f.create.mockResolvedValue(result);
    const response = await add({ grade: '5', section: 'A', academicYear: '2026-2027' });
    expect(response.status).toBe(status);
    expect((await response.json() as { error: unknown }).error).toMatchObject({ code });
  });
});
