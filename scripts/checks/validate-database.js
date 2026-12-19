#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { inspectSql } from './database-safety.mjs';
import { createReadStream, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function sqlFiles(root, relative) {
  let entries;
  try { entries = readdirSync(join(root, relative), { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  return entries.flatMap(entry => {
    const path = `${relative}/${entry.name}`;
    return entry.isDirectory() ? sqlFiles(root, path) : entry.name.endsWith('.sql') ? [path] : [];
  }).sort();
}

export function validTimestamp(timestamp) {
  const parts = [timestamp.slice(0, 4), timestamp.slice(4, 6), timestamp.slice(6, 8),
    timestamp.slice(8, 10), timestamp.slice(10, 12), timestamp.slice(12, 14)].map(Number);
  const date = new Date(Date.UTC(parts[0], parts[1] - 1, ...parts.slice(2)));
  return date.getUTCFullYear() === parts[0] && date.getUTCMonth() + 1 === parts[1]
    && date.getUTCDate() === parts[2] && date.getUTCHours() === parts[3]
    && date.getUTCMinutes() === parts[4] && date.getUTCSeconds() === parts[5];
}

export function seedPaths(paths, environment) {
  if (!['dev','production'].includes(environment)) throw new Error('Unsupported seed environment');
  return paths.filter(path => path.startsWith(`supabase/seed/${environment}/`) && /^supabase\/seed\/(?:dev|production)\/[^/]+\.sql$/.test(path)).sort();
}

export async function validateDatabase({ root = process.cwd(), base = 'origin/dev', candidate = null, staged = false, now = Date.now(), scope = 'all' } = {}) {
  const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trimEnd();
  const reference = git(['rev-parse', '--verify', `${base}^{commit}`]);
  const list = ref => git(['ls-tree', '-r', '--name-only', ref, '--', 'supabase/migrations', 'supabase/seed']).split('\n').filter(Boolean);
  const baseline = new Set(list(reference));
  const files = staged ? git(['ls-files', '--cached', '--', 'supabase/migrations', 'supabase/seed']).split('\n').filter(Boolean)
    : candidate ? list(candidate) : [...sqlFiles(root, 'supabase/migrations'), ...sqlFiles(root, 'supabase/seed')];
  const contents = (path, ref) => ref || staged ? execFileSync('git',['show',`${ref || ''}:${path}`],{cwd:root,encoding:'utf8',maxBuffer:256*1024*1024}) : readFileSync(join(root,path),'utf8');
  const hashes = new Map();
  const digest = (path, ref) => {
    const key=`${ref || (staged ? ':' : 'worktree')}:${path}`;
    if(hashes.has(key))return hashes.get(key);
    const promise=new Promise((resolve,reject)=>{
      const h=createHash('sha256');
      const child=ref || staged ? spawn('git',['show',`${ref || ''}:${path}`],{cwd:root,stdio:['ignore','pipe','pipe']}) : null;
      const stream=child ? child.stdout : createReadStream(join(root,path));
      let pending='';
      stream.on('data',chunk=>{const text=pending+chunk.toString('latin1');pending=text.endsWith('\r')?'\r':'';h.update((pending?text.slice(0,-1):text).replace(/\r\n/g,'\n'),'latin1');});
      stream.on('end',()=>{if(pending)h.update(pending);});stream.on('error',reject);
      if(child){child.stderr.resume();child.on('error',reject);child.on('close',code=>code===0?resolve(h.digest('hex')):reject(new Error(`Cannot hash ${path}`)));}
      else stream.on('end',()=>resolve(h.digest('hex')));
    });hashes.set(key,promise);return promise;
  };
  const errors = [], legacy = [], timestamps = new Map();
  let approvals={};
  if(git(['ls-tree','--name-only',reference,'--','scripts/checks/database-reviewed-sql.json'])) try { const stored=JSON.parse(git(['show',`${reference}:scripts/checks/database-reviewed-sql.json`])); if(stored.schemaVersion!==1)throw new Error('Unsupported approval schema'); approvals=stored.approvals; }
  catch(error) { if(!String(error.message).includes('does not exist') && !String(error.message).includes('exists on disk') && !String(error.message).includes('exists, but not')) throw error; }

  let changed = 0;
  const selected = path => scope === 'all' || (scope === 'migration' ? path.startsWith('supabase/migrations/') : path.startsWith('supabase/seed/'));
  const latest = [...baseline].filter(p => p.startsWith('supabase/migrations/')).map(p => basename(p).match(/^(\d{14})_/)?.[1]).filter(Boolean).sort().at(-1);
  const unsafe = new Set();
  for(const path of files.filter(p=>p.endsWith('.sql'))){
    if(candidate || staged){
      const mode=staged ? git(['ls-files','--stage','--',path]).split(' ')[0] : git(['ls-tree',candidate,'--',path]).split(' ')[0];
      if(!['100644','100755'].includes(mode))unsafe.add(path);
    }else{
      let current=root;
      for(const component of path.split('/')){current=join(current,component);if(lstatSync(current).isSymbolicLink()){unsafe.add(path);break;}}
    }
  }
  for(const path of unsafe)errors.push(`SQL_FILE_TYPE: ${path}: SQL must be a regular file inside the repository`);
  for (const path of baseline) {
    if (!selected(path) || !path.endsWith('.sql') || unsafe.has(path)) continue;
    if (!files.includes(path)) errors.push(`IMMUTABLE_SQL: ${path}: existing migration/seed deleted or renamed. Restore it and add a new file.`);
    else if (await digest(path,reference) !== await digest(path,candidate)) errors.push(`IMMUTABLE_SQL: ${path}: SHA-256 differs from target. Restore it and add a new file.`);
  }
  for (const path of files.filter(p => p.endsWith('.sql') && selected(p))) {
    if(unsafe.has(path))continue;
    const old = baseline.has(path);
    const identical = old && await digest(path,candidate) === await digest(path,reference);
    const migration = path.startsWith('supabase/migrations/');
    if (!/^supabase\/(?:migrations|seed\/(?:dev|production))\/[^/]+\.sql$/.test(path)) {
      if (!identical) errors.push(`SQL_DIRECTORY: ${path}: automated SQL must be directly in migrations, seed/dev or seed/production`);
      continue;
    }
    const match = basename(path).match(/^(\d{14})_[a-z0-9]+(?:_[a-z0-9]+)*\.sql$/);
    if (!match || !validTimestamp(match[1])) {
      if (identical) legacy.push(path); else errors.push(`SQL_FILENAME: ${path}: expected valid UTC YYYYMMDDHHMMSS_description.sql`);
    } else {
      const key = `${dirname(path)}/${match[1]}`;
      if (timestamps.has(key) && !(identical && baseline.has(timestamps.get(key)))) errors.push(`DUPLICATE_TIMESTAMP: ${path}: duplicates ${timestamps.get(key)}`);
      timestamps.set(key,path);
      if (!identical && Number(match[1]) > Number(new Date(now + 86400000).toISOString().replace(/[-:T]/g,'').slice(0,14))) errors.push(`FUTURE_TIMESTAMP: ${path}: timestamp is over 24 hours ahead of UTC`);
      if (migration && !old && latest && match[1] <= latest) errors.push(`MIGRATION_TIMESTAMP_ORDER: ${path}: must sort after latest target migration ${latest}`);
    }
    if (!identical) {
      changed++;
      const approval=approvals[path];
      const reviewed=approval && approval.sha256===await digest(path,candidate) && ['gokulrajrz','gokulrajr-r'].includes(approval.reviewer) && typeof approval.reason==='string' && approval.reason.length>=20;
      for (const error of await inspectSql(contents(path,candidate),{seed:!migration})) {
        if(error.startsWith('REVIEW_REQUIRED:') && reviewed)continue;
        errors.push(`${path}: ${error}`);
      }
    }
  }
  return { errors, legacy, ancestor:reference, checked:files.length, changed };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    const option = name => { const i=args.indexOf(name); if(i<0)return undefined; if(!args[i+1] || args[i+1].startsWith('--'))throw new Error(`${name} requires a value`); return args[i+1]; };
    const result = await validateDatabase({root:option('--root'), base:option('--base') || process.env.DB_BASE_REF || 'origin/dev', candidate:option('--candidate'), staged:args.includes('--staged'), scope:option('--scope') || 'all'});
    for (const error of result.errors) console.error(`[FAIL] ${error}`);
    console.log(result.changed ? `Validated ${result.changed} changed SQL files against ${result.ancestor}.` : 'No database content changes detected. Migration and seed integrity checked.');
    if(result.legacy.length)console.log(`Preserved ${result.legacy.length} legacy filenames.`);
    process.exitCode = result.errors.length ? 1 : 0;
  } catch (error) { console.error(`Database validation failed: ${error.message}`); process.exitCode = 1; }
}
