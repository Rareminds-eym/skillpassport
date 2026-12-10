import { useRef, useState } from 'react';
import { OpportunityDialog } from './OpportunityDialog';

interface GapCriterion { levelId: string; capabilityName: string; levelNumber: number; title?: string; mandatory: boolean; status: string }
interface AdvisoryOpportunity { job_title?: string; title?: string; learning_eligibility?: { criteria?: GapCriterion[] } }

/**
 * TSD-learner-opportunities-lte-eligibility.yml technical_design.business_logic decision
 * matrix: "policy=advisory -> not_eligible -> Apply behind an explicit non-generic
 * confirmation (never the banned generic 'Apply Anyway', FR-031)". Open gets only the
 * informational banner (LearningEligibilityPanel); Advisory additionally requires this
 * gap-naming confirmation gate before the apply flow is allowed to proceed.
 *
 * Rendered as its own dialog, sequenced strictly after any caller-owned "confirm" dialog
 * has already closed (never stacked on top of one still open) - see
 * OpportunityPreview.jsx's confirmApplication, which closes its own dialog before invoking
 * onApply. Three independently-controlled dialogs mounted open at once was found to make
 * the next one in the chain dismiss itself immediately on open.
 */
export function useAdvisoryGapConfirmation() {
  const [opportunity, setOpportunity] = useState<AdvisoryOpportunity | null>(null);
  const resolver = useRef<((confirmed: boolean) => void) | null>(null);

  const confirmGap = (job: AdvisoryOpportunity) => new Promise<boolean>(resolve => {
    resolver.current?.(false);
    resolver.current = resolve;
    setOpportunity(job);
  });

  const close = (confirmed: boolean) => {
    resolver.current?.(confirmed);
    resolver.current = null;
    setOpportunity(null);
  };

  const gaps = (opportunity?.learning_eligibility?.criteria || []).filter(c => c.mandatory && c.status !== 'eligible');

  const gapConfirmationDialog = (
    <OpportunityDialog open={Boolean(opportunity)} onOpenChange={open => { if (!open) close(false); }}
      variant="confirmation" title="This role has a learning gap" description={opportunity?.job_title || opportunity?.title}>
      <div className="space-y-3 text-sm">
        <p>You haven&apos;t yet reached the required level for:</p>
        <ul className="list-disc space-y-1 pl-5">
          {gaps.map(gap => <li key={gap.levelId}>{gap.capabilityName} · Level {gap.levelNumber}{gap.title ? ` — ${gap.title}` : ''}</li>)}
        </ul>
        <p className="text-slate-600">This recruiter allows applications with this gap on record. Your eligibility outcome and this gap will be visible to the recruiter.</p>
        <div className="flex justify-end gap-3 pt-2">
          <button type="button" onClick={() => close(false)} className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">Cancel</button>
          <button type="button" onClick={() => close(true)} className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700">
            I understand the gap above — continue applying
          </button>
        </div>
      </div>
    </OpportunityDialog>
  );

  return { confirmGap, gapConfirmationDialog };
}
