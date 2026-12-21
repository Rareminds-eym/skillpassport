// Explicit evidence versions: certify the original fix and its QA integration.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const evidence = JSON.parse(readFileSync(new URL('./fixtures/qa-proof-followups.json', import.meta.url), 'utf8'));
const historical = process.argv.includes('--historical');
const sha = value => createHash('sha256').update(value).digest('hex');
for (const record of Object.values(evidence)) {
  assert.equal(sha(record.historical), record.historicalSha256, 'Historical evidence changed');
  assert.equal(sha(record.qaSource), record.sourceSha256, 'QA source evidence changed');
  assert.match(record.qaRevision, /^[a-f0-9]{40}$/);
}
export function proofRecords(records) {
  return Object.fromEntries(Object.entries(records).map(([path, record]) => {
    if (historical || !Object.hasOwn(evidence, path)) return [path, record];
    const next = evidence[path];
    return [path, { ...record, sourceSha256: next.sourceSha256, runtimeSha256: next.runtimeSha256,
      ...(record.edits ? { edits: next.edits, removedReports: next.removedReports } : { source: next.qaSource }) }];
  }));
}
export function proofSource(path) {
  if (historical && Object.hasOwn(evidence, path)) return evidence[path].historical;
  return readFileSync(resolve(root, path), 'utf8');
}
export function verifyHistorical(script) {
  if (historical) return;
  const result = spawnSync(process.execPath, [script, '--historical'], {
    cwd: root, encoding: 'utf8', timeout: 300000, maxBuffer: 4 * 1024 * 1024,
  });
  assert.equal(result.status, 0, `Historical verification failed: ${result.stderr}`);
  console.log('Historical proof independently reverified');
}
