export function historicalIssuesAllowed(environment, manifest, issues, policy) {
  const approval = policy.environments?.[environment];
  if (policy.version !== 1 || !approval) return false;
  if (Object.entries(approval.snapshots).some(([path, hash]) => manifest.files[path]?.sha256 !== hash)) return false;
  // Each original snapshot must be covered. Incremental seeds are checked with
  // constraints enabled and cannot claim a snapshot's historical exception.
  const initial = Object.entries(manifest.files).filter(([, entry]) => entry.kind === 'initial' && entry.environment === environment);
  if (initial.some(([path]) => !approval.snapshots[path])) return false;
  return issues.foreignKeys.every(issue => approval.foreignKeys.some(known => known.relation === issue.relation && known.constraint === issue.constraint && known.sqlstate === issue.sqlstate && known.violations === issue.violations))
    && issues.sequences.every(issue => approval.sequences.some(known => JSON.stringify(known) === JSON.stringify(issue)));
}
