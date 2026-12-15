import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/popover';
import { ssoClient } from '@/shared/api/ssoClient';
import { getApiUrl } from '@/shared/api/apiUtils';
import { confirmedCredits, creditDisplay, latestWallet, walletResponseSchema, type CreditWallet } from '@/features/ai-tutor/model/creditBalance';

export default function AiCreditBalance({ userId, busy = false }: { userId?: string; busy?: boolean }) {
  const wasBusy = useRef(busy);
  const client=useQueryClient();
  const queryKey=['ai-wallet',userId,'confirmed-v1'];
  const wallet = useQuery({
    queryKey, enabled: !!userId, retry: false, staleTime: 15000,
    queryFn: async ({ signal }): Promise<CreditWallet> => {
      const response = await ssoClient.fetch(`${getApiUrl('ai-tutor')}/credits`, { signal });
      if (!response.ok) throw new Error('Credit balance unavailable');
      const incoming = walletResponseSchema.parse(await response.json()).data;
      return latestWallet(client.getQueryData<CreditWallet>(queryKey),incoming);
    },
    refetchInterval: query => busy || query.state.data?.accounts.some(a => Number(a.reserved_credits) > 0) ? 5000 : 15000,
  });
  useEffect(() => {
    if (wasBusy.current && !busy && userId) void wallet.refetch();
    wasBusy.current = busy;
  }, [busy, userId, wallet.refetch]);
  if (!userId) return null;
  const shared = wallet.data?.accounts.find(a => a.scope === 'ai_shared');
  const display = shared ? creditDisplay(shared) : null;
  return <div className="inline-flex items-center">
    <button type="button" aria-label="Refresh AI credits" title="Refresh credits" disabled={wallet.isFetching} onClick={()=>void wallet.refetch()}
      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-blue-50 hover:text-blue-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-40 motion-reduce:transition-none">
      <RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 ${wallet.isFetching?'animate-spin motion-reduce:animate-none':''}`}/>
    </button>
    <Popover>
    <PopoverTrigger asChild>
      <button type="button" aria-label="AI credits" className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 text-[11px] font-medium text-slate-500 transition-colors hover:bg-blue-50 hover:text-blue-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 motion-reduce:transition-none">
        <span>Credits</span>
      </button>
    </PopoverTrigger>
    <PopoverContent side="top" align="end" sideOffset={8} aria-label="AI credit details" className="z-[80] w-56 max-w-[calc(100vw-2rem)] rounded-xl border-slate-200 bg-white p-3 shadow-lg">
    <div className="flex items-center justify-between gap-3 text-[11px] leading-4 text-slate-500">
    {shared ? <dl className="flex-1 space-y-2 tabular-nums">
      <div className="flex items-baseline justify-between gap-4"><dt>Remaining</dt><dd className="font-medium text-slate-700" title={confirmedCredits(shared)}>{display?.remaining}</dd></div>
      <div className="flex items-baseline justify-between gap-4"><dt>Used</dt><dd title={shared.spent_credits}>{display?.used}</dd></div>
    </dl> : <span>{wallet.isError ? 'Credits unavailable' : wallet.data ? 'No credits allocated' : 'Loading credits...'}</span>}
    {wallet.isError && shared && <span role="alert">Balance update unavailable</span>}

  </div>
    </PopoverContent>
  </Popover>
  </div>;
}
