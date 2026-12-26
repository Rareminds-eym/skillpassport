import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { sqlFiles } from './validate-database.js';

export const MANIFEST = 'database-ci/integrity.json';
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
// Git's Windows checkout conversion may add CRLF. Checksums cover canonical LF
// SQL bytes, preserving every other byte (including invalid UTF-8 for rejection).
export const sqlSha256 = bytes => sha256(Buffer.from(Buffer.from(bytes).toString('latin1').replace(/\r\n/g, '\n'), 'latin1'));
export const databaseFiles = root => [...sqlFiles(root, 'supabase/migrations'), ...sqlFiles(root, 'supabase/seed')].sort();
export const gitAt = root => args => execFileSync('git', args, { cwd: root, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });

// No regeneration mode: approved entries must be copied unchanged, new entries appended for review.
export function verifyIntegrity(root, base, { requireTrusted = true } = {}) {
  const git = gitAt(root);
  const errors = [];
  const manifest = JSON.parse(readFileSync(join(root, MANIFEST), 'utf8'));
  let trusted;
  try { trusted = JSON.parse(git(['show', `${base}:${MANIFEST}`]).toString('utf8')); }
  catch { if (requireTrusted) errors.push('Trusted target has no integrity manifest: reviewed branch-specific bootstrap is required.'); }
  const paths = databaseFiles(root);
  const basePaths = git(['ls-tree', '-r', '--name-only', base, '--', 'supabase/migrations', 'supabase/seed']).toString('utf8').trim().split('\n').filter(p => p.endsWith('.sql'));
  if (manifest.version !== 1) errors.push('Unsupported integrity manifest version.');
  for (const path of new Set([...paths, ...basePaths, ...Object.keys(manifest.files), ...Object.keys(trusted?.files ?? {})])) {
    if (!basePaths.includes(path) && !/^supabase\/(?:migrations\/[^/]+|seed\/(?:dev|production)\/[^/]+)\.sql$/.test(path)) errors.push(`${path}: unsupported nested or cross-environment SQL location.`);
    const entry = manifest.files[path];
    if (!paths.includes(path)) { errors.push(`${path}: deleted, renamed, or stale checksum entry.`); continue; }
    if (!entry || !/^[a-f0-9]{64}$/.test(entry.sha256 ?? '')) { errors.push(`${path}: missing SHA-256 record.`); continue; }
    if (!lstatSync(join(root, path)).isFile()) { errors.push(`${path}: SQL must be a regular file, not a symlink.`); continue; }
    const bytes = readFileSync(join(root, path));
    if (sqlSha256(bytes) !== entry.sha256) errors.push(`${path}: checksum mismatch.`);
    if (basePaths.includes(path) && sqlSha256(git(['show', `${base}:${path}`])) !== sqlSha256(bytes)) errors.push(`${path}: approved target content changed.`);
    if (trusted?.files[path] && JSON.stringify(trusted.files[path]) !== JSON.stringify(entry)) errors.push(`${path}: approved checksum or execution policy changed.`);
    if (basePaths.includes(path) && trusted && !trusted.files[path]) errors.push(`${path}: trusted manifest is incomplete.`);
    if (path.startsWith('supabase/seed/')) {
      const env = path.split('/')[2];
      if (env === 'manual' && basePaths.includes(path) && entry.kind === 'manual' && entry.rerun === 'manual' && entry.environment === 'manual') continue;
      if (!['dev', 'production'].includes(env) || entry.environment !== env) errors.push(`${path}: seed environment mismatch.`);
      if (!['initial', 'incremental'].includes(entry.kind) || !['once', 'repeatable'].includes(entry.rerun)) errors.push(`${path}: explicit seed kind and rerun policy required.`);
      if (entry.kind === 'initial' && entry.rerun !== 'once') errors.push(`${path}: initial snapshots are one-time imports.`);
    } else if (entry.kind !== 'migration' || entry.rerun !== 'engine-noop') errors.push(`${path}: migration engine-noop policy required.`);
  }
  return { errors, manifest, paths, basePaths };
}

export function seedPlan(manifest, environment) {
  if (!['dev', 'production'].includes(environment)) throw new Error('Explicit dev or production environment required.');
  const plan = Object.entries(manifest.files).filter(([path]) => path.startsWith(`supabase/seed/${environment}/`)).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  let incremental = false;
  const versions = new Set();
  const parts = new Map();
  for (const [path, entry] of plan) {
    if (entry.environment !== environment) throw new Error('Cross-environment seed policy.');
    if (entry.kind === 'incremental') incremental = true;
    else if (incremental) throw new Error('Initial seed must precede incremental seeds.');
    // Initial dumps intentionally share a version across numbered parts.
    const version = path.split('/').at(-1).slice(0, 14);
    const part = path.match(/^(.*)_part_(\d+)\.sql$/);
    if (entry.kind === 'initial' && part) {
      const group = parts.get(part[1]) ?? []; group.push(Number(part[2])); parts.set(part[1], group);
    }
    if (entry.kind === 'incremental' && versions.has(version)) throw new Error('Duplicate incremental seed version.');
    versions.add(version);
  }
  for (const group of parts.values()) if (group.some((part, index) => part !== index + 1)) throw new Error('Initial snapshot parts must be contiguous and start at 01.');
  return plan.map(([path]) => path);
}
