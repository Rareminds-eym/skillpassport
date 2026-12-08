import { Link } from 'react-router-dom';
import { startCourseForGap } from '../lib/gapToCourse';
const labels:Record<string,string>={eligible:'Required learning approved',not_yet_eligible:'Reviewer approval required',unknown:'Learning verification unavailable',subscription_required:'Matching subscription required'};
// TSD-learner-opportunities-lte-eligibility.yml business_logic.execution_flow — the
// 6-state outcome vocabulary, when the backend has supplied one (learning_eligibility.outcome).
// Jobs without a readiness/qualification gate, or display data computed before this
// field existed, fall back to the original 4-state `state` rendering below unchanged.
const outcomeLabels:Record<string,string>={eligible:'Required learning approved',partially_eligible:'Required learning approved — a preferred level is still open',not_eligible:'Learning gap found — you can still apply',pending_evaluation:'Evidence submitted — awaiting reviewer approval',blocked:'This role requires a learning level you haven\'t reached yet',temporarily_unavailable:'Learning verification unavailable'};
export function LearningEligibilityPanel({job,compact=false}:{job:any;compact?:boolean}){
 const result=job?.learning_eligibility;
 if(!job?.learning_requirements?.length&&!result)return null;
 const state=result?.state||'unknown';
 const outcome:string|undefined=result?.outcome;
 const gap=result?.firstGapRequirement;
 const headline=outcome?(outcomeLabels[outcome]||labels[state]||'Learning requirements'):(result?.evaluationPolicy==='ai'?(state==='eligible'?'Required learning evaluated':state==='not_yet_eligible'?'AI evaluation required':labels[state]||'Learning requirements'):labels[state]||'Learning requirements');
 const tone=outcome==='eligible'||outcome==='partially_eligible'||(!outcome&&state==='eligible')?'border-emerald-200 bg-emerald-50 text-emerald-800':outcome==='blocked'?'border-amber-200 bg-amber-50 text-amber-900':'border-slate-200 bg-slate-50 text-slate-700';
 return <section aria-label="Learning eligibility" className={`rounded-md border px-3 py-2 text-sm ${tone}`}>
  <p className="text-sm leading-5 font-medium">{headline}</p>
  {!compact&&<>
   {(result?.criteria||job.learning_requirements||[]).map((r:any)=><p key={r.levelId} className="mt-1 text-sm leading-5">{r.capabilityName} · Level {r.levelNumber}{!r.mandatory?' (preferred)':''} — {r.status==='eligible'?r.reason?.startsWith('AI_')?'AI evaluated':'Reviewer approved':r.status==='unknown'?'Content changed; employer update needed':result?.evaluationPolicy==='ai'?'AI evaluation or equivalent evidence needed':'Approval or equivalent evidence needed'}</p>)}
   <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
    {outcome==='blocked'&&gap?.levelId?(
     <button type="button" onClick={()=>startCourseForGap(gap)} className="font-medium text-blue-700 underline underline-offset-2">
      Start {gap.capabilityName} · Level {gap.levelNumber}{gap.title?` — ${gap.title}`:''}
     </button>
    ):(
     <Link to="/learner/my-learning" className="underline underline-offset-2">Continue learning</Link>
    )}
    <Link to="/learner/learning-evidence" className="underline underline-offset-2">Submit equivalent evidence</Link>
   </div>
  </>}
 </section>;
}
