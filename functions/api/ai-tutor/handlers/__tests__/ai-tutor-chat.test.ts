// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  teaching: vi.fn(), service: vi.fn(() => ({})), roles: ['learner'],
}));
vi.mock('../teaching-chat', () => ({ handleTeachingChat: mocks.teaching }));
vi.mock('../../../../lib/auth', () => ({
  getContextUser: () => ({ id: 'user-1', roles: mocks.roles }),
  getServiceClient: mocks.service,
}));
import { handleAiTutorChat } from '../ai-tutor-chat';
const request = (body: unknown) => ({
  request: new Request('https://fixture.invalid/chat', { method: 'POST', body: JSON.stringify(body) }),
  env: { SUPABASE_URL: 'https://fixture.invalid', SUPABASE_SERVICE_ROLE_KEY: 'fixture' },
}) as Parameters<typeof handleAiTutorChat>[0];
beforeEach(() => {
  vi.clearAllMocks(); mocks.roles = ['learner'];
  mocks.teaching.mockResolvedValue(new Response('teaching'));
});
describe('tutor merge routing', () => {
  it.each([
    { inputMode: 'voice' }, { facilitatorMode: 'auto' },
    { contextScope: 'lesson' }, { guideSubmissionId: 'submission-1' },
    { worksheetConfig: { difficultyLevels: ['medium'] } },
  ])('preserves an explicit QA teaching request without consuming its body: %j', async flags => {
    const context = request({ courseId: 'course-1', message: 'Explain', ...flags });
    expect(await (await handleAiTutorChat(context)).text()).toBe('teaching');
    expect(mocks.teaching).toHaveBeenCalledOnce();
    expect(context.request.bodyUsed).toBe(false);
    expect(mocks.service).not.toHaveBeenCalled();
  });
  it('keeps educator discussion on the QA teaching path', async () => {
    mocks.roles = ['learner', 'college_educator'];
    await handleAiTutorChat(request({ courseId: 'course-1', message: 'Discuss this lesson' }));
    expect(mocks.teaching).toHaveBeenCalledOnce();
  });
  it('does not fall back to a second provider after teaching fails', async () => {
    mocks.teaching.mockResolvedValue(new Response('unavailable', { status: 503 }));
    expect((await handleAiTutorChat(request({ facilitatorMode: 'auto' }))).status).toBe(503);
    expect(mocks.service).not.toHaveBeenCalled();
  });
  it('retains legacy worker-path validation for requests without teaching flags', async () => {
    expect((await handleAiTutorChat(request({}))).status).toBe(400);
    expect(mocks.teaching).not.toHaveBeenCalled();
  });
});
