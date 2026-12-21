import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('proof versions are explicit, historical records remain intact, and tampered evidence fails', t => {
  const root = mkdtempSync(join(tmpdir(), 'qa-proof-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts/checks/fixtures'), { recursive: true });
  cpSync(new URL('../checks/qa-proof-followups.mjs', import.meta.url), join(root, 'scripts/checks/qa-proof-followups.mjs'));
  const sha = source => createHash('sha256').update(source).digest('hex');
  const record = { historical: 'old source', historicalSha256: sha('old source'), qaSource: 'new source',
    sourceSha256: sha('new source'), runtimeSha256: sha('compiled'), qaRevision: 'a'.repeat(40), edits: [], removedReports: [] };
  writeFileSync(join(root, 'owner.ts'), 'live source');
  const save = value => writeFileSync(join(root, 'scripts/checks/fixtures/qa-proof-followups.json'), JSON.stringify({ 'owner.ts': value }));
  const execute = mode => spawnSync(process.execPath, ['--input-type=module', '-e',
    `import assert from 'node:assert/strict'; import {proofSource,proofRecords} from './scripts/checks/qa-proof-followups.mjs';
    const original={sourceSha256:'original',edits:[{before:'original'}]};
    const snapshot=JSON.stringify(original);const records=proofRecords({'owner.ts':original,'unaffected.ts':original});
    assert.equal(JSON.stringify(original),snapshot);assert.deepEqual(records['unaffected.ts'],original);
    assert.equal(proofSource('owner.ts'),${JSON.stringify(mode === '--historical' ? 'old source' : 'live source')});
    assert.equal(records['owner.ts'].sourceSha256,${JSON.stringify(mode === '--historical' ? 'original' : sha('new source'))});`,
    '--', ...(mode ? [mode] : [])], { cwd: root, encoding: 'utf8' });
  save(record);
  for (const mode of [undefined, '--historical']) {
    const result = execute(mode); assert.equal(result.status, 0, result.stderr);
  }
  for (const field of ['historical', 'qaSource']) {
    save({ ...record, [field]: record[field] + ' corrupt' });
    for (const mode of [undefined, '--historical']) assert.notEqual(execute(mode).status, 0);
  }
});
