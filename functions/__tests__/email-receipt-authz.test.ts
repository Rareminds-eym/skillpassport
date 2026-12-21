// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({
  sendEmail: vi.fn(),
  lookup: vi.fn(),
}));

vi.mock('../lib/auth', () => ({
  withAuth: (handler: (context: never) => Promise<Response>) => handler,
  getContextUser: (context: { data: { user: unknown } }) => context.data.user,
}));
vi.mock('../lib/email-service', () => ({ sendEmail: f.sendEmail }));
vi.mock('../api/email/services/database', () => ({ getPreRegistrationByOrderId: f.lookup }));
vi.mock('../lib/supabase', () => ({ createSupabaseClient: () => ({}) }));

import { onRequest as emailMiddleware } from '../api/email/_middleware';
import { onRequestPost as eventConfirmationPost } from '../api/email/event/confirmation';
import { handlePDFReceipt } from '../api/email/handlers/pdf-receipt';

function middlewareContext(path: string, method: string, roles: string[]) {
  const next = vi.fn(async () => new Response('next'));
  return {
    next,
    context: {
      request: new Request(`https://example.test/api/email${path}`, { method }),
      env: {},
      next,
      data: { user: { id: 'u1', roles } },
    } as never,
  };
}

describe('email middleware generic relay gate', () => {
  it.each([['/send'], ['']])('POST %s requires a platform administrator', async (path) => {
    const { context, next } = middlewareContext(path, 'POST', ['learner']);
    const response = await emailMiddleware(context);
    expect(response.status).toBe(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('POST /send allows platform administrators', async () => {
    const { context, next } = middlewareContext('/send', 'POST', ['super_admin']);
    const response = await emailMiddleware(context);
    expect(response.status).toBe(200);
    expect(next).toHaveBeenCalledOnce();
  });

  it('other authenticated POST routes still pass withAuth through', async () => {
    const { context, next } = middlewareContext('/event-confirmation', 'POST', ['learner']);
    const response = await emailMiddleware(context);
    expect(response.status).toBe(200);
    expect(next).toHaveBeenCalledOnce();
  });
});

describe('event confirmation derives terms from the registration record', () => {
  const env = { ADMIN_EMAIL: 'admin@example.com' };

  beforeEach(() => {
    vi.clearAllMocks();
    f.sendEmail.mockResolvedValue({ success: true, messageId: 'm1' });
    f.lookup.mockResolvedValue({
      data: {
        full_name: 'Real Person', email: 'real@example.com', phone: '9999999999',
        amount: 499, payment_status: 'completed',
      },
      error: null,
    });
  });

  const confirm = (body: Record<string, unknown>) => eventConfirmationPost({
    request: new Request('https://example.test/api/email/event-confirmation', {
      method: 'POST', body: JSON.stringify(body),
    }),
    env,
  } as never);

  it('ignores client-supplied identity/amount and uses the registration row', async () => {
    const response = await confirm({
      name: 'Fake Name', email: 'victim@example.com', phone: '111', amount: 1, orderId: 'order_1',
    });
    expect(response.status).toBe(200);
    const [userCall, adminCall] = f.sendEmail.mock.calls;
    expect(userCall[1]).toMatchObject({ to: 'real@example.com' });
    expect(String(userCall[1].html)).toContain('499');
    expect(String(userCall[1].html)).not.toContain('victim@example.com');
    expect(adminCall[1]).toMatchObject({ to: 'admin@example.com' });
  });

  it('refuses orders whose payment is not completed', async () => {
    f.lookup.mockResolvedValue({
      data: { full_name: 'Real Person', email: 'real@example.com', phone: '999', amount: 499, payment_status: 'pending' },
      error: null,
    });
    const response = await confirm({ orderId: 'order_1' });
    expect(response.status).toBe(409);
    expect(f.sendEmail).not.toHaveBeenCalled();
  });

  it('returns 404 for unknown orders without sending mail', async () => {
    f.lookup.mockResolvedValue({ data: null, error: null });
    const response = await confirm({ orderId: 'order_missing' });
    expect(response.status).toBe(404);
    expect(f.sendEmail).not.toHaveBeenCalled();
  });

  it('requires orderId', async () => {
    const response = await confirm({ email: 'victim@example.com', amount: 1 });
    expect(response.status).toBe(400);
    expect(f.lookup).not.toHaveBeenCalled();
    expect(f.sendEmail).not.toHaveBeenCalled();
  });
});

describe('PDF receipt ownership', () => {
  const registration = {
    full_name: 'Real Person', email: 'real@example.com', phone: '999',
    amount: 499, payment_status: 'completed', created_at: '2026-01-01T00:00:00Z', razorpay_payment_id: 'pay_1',
  };
  const supabase = {} as never;

  beforeEach(() => {
    vi.clearAllMocks();
    f.lookup.mockResolvedValue({ data: registration, error: null });
  });

  it('allows the registration owner by matching account email', async () => {
    const response = await handlePDFReceipt('order_1', {} as never, supabase, { id: 'u1', email: 'Real@Example.com', roles: ['learner'] });
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/pdf');
  });

  it('denies other authenticated users who know the order id', async () => {
    const response = await handlePDFReceipt('order_1', {} as never, supabase, { id: 'u2', email: 'other@example.com', roles: ['learner'] });
    expect(response.status).toBe(403);
  });

  it('allows platform administrators', async () => {
    const response = await handlePDFReceipt('order_1', {} as never, supabase, { id: 'boss', email: 'boss@example.com', roles: ['super_admin'] });
    expect(response.status).toBe(200);
  });

  it('denies unauthenticated requests', async () => {
    const response = await handlePDFReceipt('order_1', {} as never, supabase, undefined);
    expect(response.status).toBe(403);
  });
});
