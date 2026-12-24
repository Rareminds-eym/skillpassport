import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gitAt } from './database-integrity.mjs';

export function migrationVersions(files) {
  return new Set(files.filter(f=>f.status==='added' && /^supabase\/migrations\/\d{14}_.*\.sql$/.test(f.filename)).map(f=>f.filename.split('/').at(-1).slice(0,14)));
}
export function conflicts(ours, others) { return [...ours].filter(v=>others.has(v)); }
export async function parallelConflicts({ request, repository, baseBranch, current, versions }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('Invalid repository.');
  const pulls = await request(`/repos/${repository}/pulls?state=open&base=${encodeURIComponent(baseBranch)}&per_page=100`);
  const found=[];
  for(const pr of pulls.filter(pr=>pr.number!==current)) {
    const files=await request(`/repos/${repository}/pulls/${pr.number}/files?per_page=100`);
    if(files.length>=3000) throw new Error('PR file limit prevents complete parallel-conflict audit.');
    const duplicates=conflicts(versions,migrationVersions(files));
    if(duplicates.length) found.push({pr:pr.number,versions:duplicates});
  }
  return found;
}
async function main() {
  const [root,base] = process.argv.slice(2);
  if(!root || !/^[a-f0-9]{40}$/.test(base??'')) throw new Error('Candidate root and target SHA required.');
  const git=gitAt(root);
  const names=git(['diff','--name-only','--diff-filter=A',base,'HEAD','--','supabase/migrations']).toString('utf8').trim().split('\n');
  const versions=migrationVersions(names.map(filename=>({filename,status:'added'})));
  if(!versions.size) { console.log('No new migration timestamps to compare.');return; }
  if(!process.env.GITHUB_TOKEN) throw new Error('Read-only GitHub token required for parallel PR audit.');
  const request=async path=>{
    let next=`https://api.github.com${path}`;const all=[];
    while(next) {
      const response=await fetch(next,{signal: AbortSignal.timeout(15000),headers:{Authorization:`Bearer ${process.env.GITHUB_TOKEN}`,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'}});
      if(!response.ok)throw new Error(`Parallel PR audit HTTP ${response.status}.`);
      all.push(...await response.json());
      next=response.headers.get('link')?.match(/<([^>]+)>; rel="next"/)?.[1];
      if(next && !next.startsWith('https://api.github.com/'))throw new Error('Untrusted pagination URL.');
    }
    return all;
  };
  const found=await parallelConflicts({request,repository:process.env.GITHUB_REPOSITORY,baseBranch:process.env.DB_TARGET_BRANCH,current:Number(process.env.DB_PR_NUMBER),versions});
  if(found.length)throw new Error(`Concurrent migration timestamps: ${JSON.stringify(found)}. Recreate one migration after refreshing the target branch.`);
  console.log('Parallel PR timestamp audit passed; merge-queue revalidation remains required.');
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{console.error(error.message);process.exitCode=1;});
