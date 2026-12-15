import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import AiCreditBalance from '../AiCreditBalance';

const { fetch } = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('@/shared/api/ssoClient', () => ({ ssoClient: { fetch } }));
const response = (remaining = 98, reserved = 0, revision = 1, account_id='shared-account') => Response.json({ success: true,
  data: { accounts: [{ account_id, scope: 'ai_shared', granted_credits: '100', spent_credits: String(100-remaining), available_credits: String(Math.max(0,remaining-reserved)), reserved_credits: String(reserved),revision }], facilitator_billing: 'shared' } });
function show(userId: string | undefined, busy = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const view = render(<QueryClientProvider client={client}><AiCreditBalance userId={userId} busy={busy} /></QueryClientProvider>);
  return { ...view, change: (id: string | undefined, nextBusy = false) => view.rerender(<QueryClientProvider client={client}><AiCreditBalance userId={id} busy={nextBusy} /></QueryClientProvider>) };
}
const open=()=>fireEvent.click(screen.getByRole('button',{name:'AI credits'}));
const refresh=()=>fireEvent.click(screen.getByRole('button',{name:'Refresh AI credits'}));
beforeEach(() => { fetch.mockReset(); fetch.mockResolvedValue(response()); });
afterEach(cleanup);
it('shows remaining and used credits without presenting holds as spending', async () => {
  fetch.mockResolvedValue(response(98,7));show('educator');open();
  expect(await screen.findByText('98')).toBeInTheDocument();
  expect(screen.getByText('2')).toBeInTheDocument();
  expect(screen.queryByText('91')).not.toBeInTheDocument();
  expect(screen.getByText('Remaining')).toBeInTheDocument();expect(screen.getByText('Used')).toBeInTheDocument();
  expect(screen.queryByText('Temporarily held')).not.toBeInTheDocument();expect(screen.getByRole('dialog',{name:'AI credit details'})).toBeInTheDocument();
});
it('rejects older wallet revisions on refresh',async()=>{
  fetch.mockResolvedValueOnce(response(97,0,5)).mockResolvedValueOnce(response(98,0,4));
  show('educator');open();await screen.findByText('97');refresh();
  await waitFor(()=>expect(fetch).toHaveBeenCalledTimes(2));
  await waitFor(()=>expect(screen.getByRole('button',{name:'Refresh AI credits'})).not.toBeDisabled());
  expect(screen.getByText('97')).toBeInTheDocument();expect(screen.queryByText('98')).not.toBeInTheDocument();
});
it('keeps last balance visible when refresh fails',async()=>{
  fetch.mockResolvedValueOnce(response()).mockResolvedValueOnce(new Response('',{status:503}));
  show('educator');open();await screen.findByText('98');refresh();
  expect(await screen.findByRole('alert')).toHaveTextContent('Balance update unavailable');expect(screen.getByText('98')).toBeInTheDocument();
});
it('refreshes after generation and isolates user balances',async()=>{
  const view=show('educator',true);open();await screen.findByText('98');
  fetch.mockResolvedValue(response(97,0,2));view.change('educator',false);await screen.findByText('97');
  fetch.mockResolvedValue(response(8,0,1,'another-account'));view.change('another-user');
  expect(screen.queryByText('97')).not.toBeInTheDocument();await screen.findByText('8');
});
it('does not fetch when signed out',()=>{show(undefined);expect(screen.queryByRole('button')).not.toBeInTheDocument();expect(fetch).not.toHaveBeenCalled();});
