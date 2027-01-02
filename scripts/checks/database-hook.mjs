import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sqlPolicy } from './database-policy.mjs';
import { badLines } from './validate-sql-encoding.js';
import { validTimestamp, cliTimestampProblem, sameSnapshotParts } from './validate-database.js';
import { sqlSha256, MANIFEST } from './database-integrity.mjs';
import { reviewedErrors } from './database-review-policy.mjs';
import { migrationDataPlan } from './database-data-changes.mjs';
import { squawkSql } from './database-ci.mjs';

const git = args => execFileSync('git',args,{maxBuffer:256*1024*1024,stdio:['ignore','pipe','pipe']});
const text = args => git(args).toString('utf8').trim();
const tracked = (ref, path) => text(['ls-tree','-r','--name-only',ref,'--',path]).split('\n').filter(p=>p.endsWith('.sql'));
export async function check(ref, base) {
  git(['rev-parse','--verify',`${base}^{commit}`]);
  const old = tracked(base,'supabase');
  const paths = ref === ':' ? text(['ls-files','--cached']).split('\n').filter(p=>p.endsWith('.sql')) : tracked(ref,'supabase');
  const sqlPaths=paths.filter(p=>/^supabase\/(migrations|seed)\//.test(p));
  const read = path => git(['show',ref===':'?`:${path}`:`${ref}:${path}`]);
  const errors=[];
  const versions = new Map();
  const latest = old.filter(p=>p.startsWith('supabase/migrations/')).map(p=>basename(p).match(/^(\d{14})_/)?.[1]).filter(Boolean).sort().at(-1);
  for(const path of old.filter(p=>/^supabase\/(migrations|seed)\//.test(p))) {
    if(!sqlPaths.includes(path)) errors.push(`${path}: approved SQL deleted/renamed.`);
    else if(sqlSha256(read(path))!==sqlSha256(git(['show',`${base}:${path}`]))) errors.push(`${path}: approved SQL modified.`);
  }
  let manifest;
  try { manifest=JSON.parse(read(MANIFEST)); } catch { errors.push('Stage the reviewed database-ci/integrity.json with SQL changes.'); }
  try {
    const trusted=JSON.parse(git(['show',`${base}:${MANIFEST}`]));
    for(const [path,entry] of Object.entries(trusted.files)) if(JSON.stringify(entry)!==JSON.stringify(manifest?.files[path])) errors.push(`${path}: approved checksum or execution policy changed.`);
  } catch { /* A first reviewed bootstrap still verifies SQL against target Git history. */ }
  let reviewPolicy={version:1,files:{}};
  try { reviewPolicy=JSON.parse(git(['show',`${base}:database-ci/reviewed-exceptions.json`])); } catch { /* No target exceptions. */ }
  for(const path of sqlPaths) {
    const migration=path.startsWith('supabase/migrations/');
    const match=basename(path).match(migration?/^(\d{14})_[a-z0-9]+(?:_[a-z0-9]+)*\.sql$/:/^(\d{14})_seed_[a-z0-9]+(?:_[a-z0-9]+)*\.sql$/);
    const added=!old.includes(path);
    if(!added && !match) continue;
    if(!match || !validTimestamp(match[1])) {errors.push(`${path}: invalid timestamp or filename.`);continue;}
    const scope=migration?'migrations':dirname(path); const key=`${scope}/${match[1]}`;
    if(versions.has(key) && (migration || !sameSnapshotParts(path,versions.get(key)))) errors.push(`${path}: duplicate timestamp.`);versions.set(key,path);
    if(!added) continue;
    if(migration && latest && match[1]<=latest) errors.push(`${path}: timestamp must exceed target ${latest}.`);
    if(migration && cliTimestampProblem(match[1],Date.now())) errors.push(`${path}: invalid creation timestamp.`);
    let sql;const bytes=read(path);
    try {sql=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch {errors.push(`${path}: invalid UTF-8.`);continue;}
    if(badLines(sql).length) errors.push(`${path}: SQL encoding check failed.`);
    for(const error of reviewedErrors(path,bytes,await sqlPolicy(sql,{seed:!migration}),reviewPolicy)) errors.push(`${path}: ${error}`);
    if(migration) {
      for(const error of (await migrationDataPlan(sql,manifest?.files[path]?.dataChanges)).errors) errors.push(`${path}: ${error}`);
      try { squawkSql(sql,path); } catch { errors.push(`${path}: pinned Squawk validation failed; use the shared local/CI configuration.`); }
    }
    if(manifest?.files[path]?.sha256!==sqlSha256(bytes)) errors.push(`${path}: staged checksum missing or stale.`);
  }
  return errors;
}
async function main() {
 const mode=process.argv[2];const errors=[];
 if(mode==='pre-commit') {
   const staged=text(['diff','--cached','--name-only','--','supabase/migrations','supabase/seed',MANIFEST]);
   if(!staged) return;
   const base=process.env.DB_BASE_REF||'origin/dev';
   console.log(`Database staged-content check against ${base}; set DB_BASE_REF to the intended PR target.`);
   errors.push(...await check(':',base));
 } else if(mode==='pre-push') {
   for(const line of readFileSync(0,'utf8').trim().split('\n').filter(Boolean)) {
     const [,head,remoteRef]=line.split(/\s+/);if(/^0+$/.test(head))continue;
     const name=remoteRef.replace('refs/heads/','');
     const base=process.env.DB_BASE_REF||(['dev','qa-environment','production','main'].includes(name)?`origin/${name}`:'origin/dev');
     console.log(`Database outgoing-history check ${head.slice(0,8)} against ${base}.`);
     errors.push(...await check(head,base));
   }
 } else throw new Error('Expected pre-commit or pre-push.');
 if(errors.length) throw new Error([...new Set(errors)].join('\n')+'\nAdd a new timestamped file; fetch/rebase the intended target and stage its checksum. CI independently repeats validation.');
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) main().catch(error=>{console.error(`Database hook failed: ${error.message}`);process.exitCode=1;});
