// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../lib/auth', () => ({
  withAuth: () => async () => new Response('full-auth'),
  withAuthAllowUnverified: () => async () => new Response('unverified-auth'),
}));
vi.mock('../handler', () => ({ handleOrganizationPost: vi.fn(), handleOrganizationGet: vi.fn() }));

import { onRequest } from '../[[path]]';

const post = (action: unknown) => onRequest({
  request: new Request('https://app.test/api/organization', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action }),
  }),
  env: {},
});

describe('organization POST authentication', () => {
  it.each(['createLocalOrganization', 'updateOrganization', 'createOrganizationRecruitmentSettings', 'createOrganization', 'acceptInvitation'])(
    'signup-flow action %s still works before email verification', async (action) => {
      expect(await (await post(action)).text()).toBe('unverified-auth');
    });

  it.each(['inviteMember', 'removeMember', 'deleteOrganization', 'assignLicense', 'createPool', 'unknown', 42])(
    'action %s runs the full withAuth chain', async (action) => {
      expect(await (await post(action)).text()).toBe('full-auth');
    });

  it('a body that is not JSON runs the full withAuth chain', async () => {
    const response = await onRequest({
      request: new Request('https://app.test/api/organization', { method: 'POST', body: 'not-json' }), env: {},
    });
    expect(await response.text()).toBe('full-auth');
  });
});
