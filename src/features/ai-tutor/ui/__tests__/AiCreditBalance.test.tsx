import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import AiCreditBalance from '../AiCreditBalance';

const { fetch } = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('@/shared/api/ssoClient', () => ({ ssoClient: { fetch } }));
const response = (available = '30.000000000000', reserved = '0.000000000000') => Response.json({ success: true,
  data: { accounts: [{ scope: 'ai_shared', available_credits: available, reserved_credits: reserved }], facilitator_billing: 'shared' } });
function show(userId: string | undefined, busy = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const view = render(<QueryClientProvider client={client}><AiCreditBalance userId={userId} busy={busy} /></QueryClientProvider>);
  return { ...view, change: (id: string | undefined, nextBusy = false) => view.rerender(<QueryClientProvider client={client}><AiCreditBalance userId={id} busy={nextBusy} /></QueryClientProvider>) };
}
beforeEach(() => { fetch.mockReset(); fetch.mockResolvedValue(response()); });
afterEach(cleanup);
it('loads the canonical shared balance without rounding or inventing a value', async () => {
  show('educator');
  expect(await screen.findByText('30')).toBeInTheDocument();
  expect(screen.getByLabelText('AI credit balance')).toHaveTextContent('30 shared credits');
  expect(screen.getByText('Shared wallet')).toBeInTheDocument();
  expect(fetch.mock.calls[0][0]).toContain('/ai-tutor/credits');
});
it('shows loading and unavailable states without claiming a zero balance', async () => {
  let resolve!: (value: Response) => void;
  fetch.mockReturnValue(new Promise<Response>(r => { resolve = r; }));
  show('educator');
  expect(screen.getByText('Loading credits…')).toBeInTheDocument();
  resolve(new Response('', { status: 503 }));
  expect(await screen.findByText('Credits unavailable')).toBeInTheDocument();
  expect(screen.queryByText('0')).not.toBeInTheDocument();
});
it('refreshes after an error and displays pending funds separately', async () => {
  fetch.mockResolvedValueOnce(new Response('', { status: 503 })).mockResolvedValueOnce(response('24.123456789012', '5.876543210988'));
  show('educator');
  await screen.findByText('Credits unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh AI credits' }));
  expect(await screen.findByText('24.123456789012')).toBeInTheDocument();
  expect(screen.getByLabelText('AI credit balance')).toHaveTextContent('5.876543210988 pending');
});
it('refreshes when generation finishes and never carries one user balance into another', async () => {
  const view = show('educator', true);
  await screen.findByText('30');
  fetch.mockResolvedValue(response('29'));
  view.change('educator', false);
  await screen.findByText('29');
  fetch.mockResolvedValue(response('8'));
  view.change('another-user');
  expect(screen.queryByText('29')).not.toBeInTheDocument();
  await screen.findByText('8');
});
it('does not fetch for a signed-out user', async () => {
  show(undefined);
  await waitFor(() => expect(screen.queryByLabelText('AI credit balance')).not.toBeInTheDocument());
  expect(fetch).not.toHaveBeenCalled();
});

it('shows unallocated and exhausted wallets as distinct states', async () => {
  fetch.mockResolvedValueOnce(Response.json({ success: true, data: { accounts: [], facilitator_billing: 'shared' } }));
  const view = show('unallocated');
  await screen.findByText('No shared credits allocated');
  fetch.mockResolvedValue(response('0'));
  view.change('exhausted');
  expect(await screen.findByText('0')).toBeInTheDocument();
});
