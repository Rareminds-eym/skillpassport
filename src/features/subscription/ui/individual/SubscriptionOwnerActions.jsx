import { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useSubscriptionExecution } from '../../model/useSubscriptionExecution';
import { CreditPool, SubscriptionActivity } from '../SubscriptionWorkspace';
import styles from './SubscriptionOwnerActions.module.css';

export default function SubscriptionOwnerActions({ owner, onRefresh }) {
  const execution = useSubscriptionExecution(owner.status === 'ready' ? owner.discovery : null);
  const [reason, setReason] = useState('');
  const refreshed = useRef(null);
  useEffect(() => {
    if (execution.state.status === 'committed' && refreshed.current !== execution.state.operationId) {
      refreshed.current = execution.state.operationId;
      toast.success('Subscription change confirmed.');
      void onRefresh();
    }
  }, [execution.state, onRefresh]);
  const errorShown = useRef(null);
  useEffect(() => {
    const message = execution.state.status === 'error' || execution.state.status === 'blocked' ? execution.state.message : null;
    if (message && errorShown.current !== message) { errorShown.current = message; toast.error(message); }
    if (!message) errorShown.current = null;
  }, [execution.state.status === 'error' || execution.state.status === 'blocked' ? execution.state.message : null]);
  const ownerErrorShown = useRef(null);
  useEffect(() => {
    if (owner.status === 'error' && ownerErrorShown.current !== owner.message) { ownerErrorShown.current = owner.message; toast.error(owner.message); }
    if (owner.status !== 'error') ownerErrorShown.current = null;
  }, [owner.status === 'error' ? owner.message : null]);
  if (owner.status === 'loading') return <p role="status">Loading subscription actions…</p>;
  if (owner.status === 'error') return <div role="alert"><p>Couldn't load subscription actions.</p><button onClick={onRefresh} className="mt-3 underline">Try again</button></div>;
  const { current, row } = owner;
  if (!current || !row) return null;
  const cancellable = row.lifecycleOperations.includes('cancel') && current.state.status !== 'cancelled';
  const reactivatable = current.state.status === 'cancelled' && row.lifecycleOperations.includes('reactivate');
  return <div className={styles.controls}>
    {cancellable && <form onSubmit={event => {
      event.preventDefault();
      if (!reason.trim() || !window.confirm('Cancel this subscription? Access will follow the terms of your plan.')) return;
      void execution.submit({ operation: 'cancel', subscriptionId: current.state.id, subject: current.state.subject,
        expectedVersion: current.state.version, expectedRevisionId: current.state.revisionId, reason: reason.trim() }, current);
    }}>
      <label>Cancellation reason<textarea value={reason} onChange={event => setReason(event.target.value)} required maxLength={2000} /></label>
      <button disabled={!execution.canSubmit}>Cancel Subscription</button>
    </form>}
    {reactivatable && <form onSubmit={event => {
      event.preventDefault();
      if (!reason.trim() || !window.confirm('Reactivate this subscription? Access will follow the terms of your plan.')) return;
      void execution.submit({ operation: 'reactivate', subscriptionId: current.state.id, subject: current.state.subject,
        expectedVersion: current.state.version, expectedRevisionId: current.state.revisionId, reason: reason.trim() }, current);
    }}>
      <label>Reactivation reason<textarea value={reason} onChange={event => setReason(event.target.value)} required maxLength={2000} /></label>
      <button disabled={!execution.canSubmit}>Reactivate Subscription</button>
    </form>}
    {execution.state.status === 'pending' && <p role="status">Saving your subscription change…</p>}
    {(execution.state.status === 'error' || execution.state.status === 'blocked') && <div role="alert"><p>{execution.state.message}</p><p>{execution.state.status === 'error' && execution.state.uncertain === false ? 'Nothing was changed. You can try again.' : 'Contact support before submitting another change.'}</p></div>}
  </div>;
}

export function SubscriptionOwnerUsage({ owner }) {
  const [activityOpen, setActivityOpen] = useState(false);
  if (owner.status !== 'ready') return <p>{owner.status === 'error' ? 'Usage is temporarily unavailable.' : 'Loading usage…'}</p>;
  if (!owner.current) return null;
  const { current } = owner;
  return <div className={styles.controls}>{current.pools.length ? current.pools.map(pool => <CreditPool key={pool.key} current={current} pool={pool} />) : <p>This plan does not include any credits, so there is nothing to show here yet.</p>}
    <details onToggle={event => setActivityOpen(event.currentTarget.open)}><summary>Subscription activity</summary>{activityOpen && <SubscriptionActivity current={current} />}</details>
  </div>;
}
