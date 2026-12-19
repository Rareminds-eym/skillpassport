import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateDatabase } from './validate-database.js';

const git = args => execFileSync('git', args, { encoding:'utf8', maxBuffer:64*1024*1024 }).trim();
const config = key => { try { return git(['config','--get',key]); } catch { return ''; } };
export function resolveTarget(branch, configured) {
  const target = configured || (['dev','qa-environment'].includes(branch) ? branch : '');
  if (!['dev','qa-environment'].includes(target)) throw new Error(`Set the intended target: git config branch.${branch}.databaseTarget dev (or qa-environment). Target cannot be inferred safely.`);
  return target;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) try {
  console.log('Running SkillPassport database validation...');
  const mode = process.argv[2];
  if (mode === 'pre-commit' && !git(['diff','--cached','--name-only','--no-renames','-z']).split('\0').some(path=>/^supabase\/(?:migrations|seed)\/.*\.sql$/.test(path))) {
    console.log('No staged migration or seed SQL changes. Database commit validation is not needed.');
    process.exit(0);
  }
  const entries = mode === 'pre-push' ? readFileSync(0,'utf8').trim().split('\n').filter(Boolean).map(line => {
    const parts=line.trim().split(/\s+/); if(parts.length!==4)throw new Error('Invalid pre-push ref update'); return parts;
  }) : [[`refs/heads/${git(['branch','--show-current'])}`, 'HEAD']];
  if (!['pre-commit','pre-push'].includes(mode)) throw new Error('Expected pre-commit or pre-push');
  for (const [ref,head] of entries) {
    if (/^0+$/.test(head)) continue;
    if (!ref.startsWith('refs/heads/')) throw new Error('Non-branch pushes require a separately reviewed release workflow');
    const branch=ref.slice('refs/heads/'.length);
    const target=resolveTarget(branch, config(`branch.${branch}.databaseTarget`));
    if (mode === 'pre-push') {
      // Always refresh the intended target; never trust stale local tracking refs.
      execFileSync('git',['fetch','--no-tags','origin',`+refs/heads/${target}:refs/remotes/origin/${target}`],{stdio:'inherit'});
      try {git(['merge-base','--is-ancestor',`origin/${target}`,head]);}
      catch {throw new Error(`${branch} is behind origin/${target}. Merge or rebase the latest target before pushing.`);}
    }
    const revisions = mode==='pre-push' ? [...new Set([...git(['rev-list','--reverse',`origin/${target}..${head}`]).split('\n').filter(Boolean),head])] : [null];
    let failed=false;
    for(const revision of revisions){
      // Earlier feature snapshots never contained target migrations merged later.
      // Protect their own shared ancestor; check the final tree against latest target.
      const comparisonBase=mode==='pre-push' && revision!==head ? git(['merge-base',`origin/${target}`,revision]) : `origin/${target}`;
      const result=await validateDatabase({base:comparisonBase, staged:mode==='pre-commit', candidate:revision});
      for(const error of result.errors)console.error(`[FAIL] ${ref} ${revision || 'index'}: ${error}`);
      failed ||= result.errors.length>0;
    }
    if(failed)throw new Error('Restore immutable SQL; correct new SQL before retrying');
    console.log(`[PASS] ${ref}: migration/seed safety and integrity (${revisions.length} snapshots)`);
  }
} catch(error) {console.error(`Validation blocked: ${error.message}`);process.exitCode=1;}
