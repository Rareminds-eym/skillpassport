import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { z } from 'zod';
import { ssoClient } from '@/shared/api/ssoClient';
import { getApiUrl } from '@/shared/api/apiUtils';

const decimal = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,12})?$/;
const walletResponse = z.object({ success: z.literal(true), data: z.object({
  accounts: z.array(z.object({ scope: z.string(), available_credits: z.string().regex(decimal), reserved_credits: z.string().regex(decimal) })),
  facilitator_billing: z.literal('shared'),
}) });
type Wallet = z.infer<typeof walletResponse>['data'];
function display(value: string) { return value.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, ''); }

export default function AiCreditBalance({ userId, busy = false }: { userId?: string; busy?: boolean }) {
  const wasBusy = useRef(busy);
  const wallet = useQuery({
    queryKey: ['ai-wallet', userId], enabled: !!userId, retry: false, staleTime: 15000,
    queryFn: async ({ signal }): Promise<Wallet> => {
      const response = await ssoClient.fetch(`${getApiUrl('ai-tutor')}/credits`, { signal });
      if (!response.ok) throw new Error('Credit balance unavailable');
      const body = walletResponse.parse(await response.json());
      return body.data;
    },
    refetchInterval: query => busy || query.state.data?.accounts.some(a => Number(a.reserved_credits) > 0) ? 5000 : 15000,
  });
  useEffect(() => {
    if (wasBusy.current && !busy && userId) void wallet.refetch();
    wasBusy.current = busy;
  }, [busy, userId, wallet.refetch]);
  if (!userId) return null;
  const shared = wallet.data?.accounts.find(a => a.scope === 'ai_shared');
  return <div className="flex min-h-8 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-slate-200/70 bg-white/70 px-4 py-1.5 text-[11px] text-slate-500" aria-label="AI credit balance">
    <span role="status" aria-live="polite">
      {wallet.isError ? 'Credits unavailable' : shared ? <><span className="font-medium tabular-nums text-slate-800">{display(shared.available_credits)}</span> shared credits{Number(shared.reserved_credits) > 0 && <span> · {display(shared.reserved_credits)} pending</span>}</> : wallet.data ? 'No shared credits allocated' : 'Loading credits…'}
    </span>
    <div className="flex items-center gap-1.5"><span title="Verified AI usage is deducted from your shared wallet after settlement.">Shared wallet</span>
      <button type="button" aria-label="Refresh AI credits" disabled={wallet.isFetching} onClick={() => void wallet.refetch()} className="flex h-7 w-7 items-center justify-center rounded text-slate-500 transition-colors hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-40 motion-reduce:transition-none"><RefreshCw className="h-3 w-3" aria-hidden="true" /></button>
    </div>
  </div>;
}
