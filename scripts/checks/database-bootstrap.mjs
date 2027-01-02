import { lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

// The complete runtime and test contract, not just two entrypoint markers.
export const TRUSTED_FILES = [
  'package.json', '.github/workflows/ci.yml', '.squawk.toml',
  'database-ci/integrity.json', 'database-ci/historical-exceptions.json', 'database-ci/reviewed-exceptions.json',
  'database-ci/audit.mjs', 'database-ci/consumer-workflow.yml',
  'scripts/checks/database-bootstrap.mjs', 'scripts/checks/database-ci.mjs', 'scripts/checks/database-ci.test.mjs',
  'scripts/checks/database-concurrency.mjs', 'scripts/checks/database-container.mjs', 'scripts/checks/database-data-changes.mjs',
  'scripts/checks/database-execution.test.mjs', 'scripts/checks/database-historical-policy.mjs', 'scripts/checks/database-hook.mjs',
  'scripts/checks/database-integrity.mjs', 'scripts/checks/database-policy.mjs', 'scripts/checks/database-review-policy.mjs',
  'scripts/checks/database-seed-metrics.mjs', 'scripts/checks/database-state.mjs',
  'scripts/checks/database-tools/package.json', 'scripts/checks/database-tools/package-lock.json',
  'scripts/checks/validate-database.js', 'scripts/checks/validate-database.test.mjs', 'scripts/checks/validate-sql-encoding.js',
];

export function inspectTrustedBootstrap(root) {
  const missing = TRUSTED_FILES.filter(path => {
    try {
      if (!lstatSync(root).isDirectory()) return true;
      const parts = path.split('/');
      for (let i=1;i<parts.length;i++) if (!lstatSync(join(root,...parts.slice(0,i))).isDirectory()) return true;
      return !lstatSync(join(root,path)).isFile();
    } catch { return true; }
  });
  return { status: missing.length ? 'BLOCKED' : 'PASS', missing, required: TRUSTED_FILES };
}

export function inspectBootstrapRef(root, ref) {
  const tree = execFileSync('git',['ls-tree','-r',ref],{cwd:root,encoding:'utf8',maxBuffer:20*1024*1024});
  const files = new Set(tree.split('\n').filter(line=>/^100(?:644|755) blob /.test(line)).map(line=>line.split('\t')[1]));
  const missing = TRUSTED_FILES.filter(path=>!files.has(path));
  return { ref, status: missing.length ? 'BLOCKED' : 'PASS', missing, required: TRUSTED_FILES };
}

export function inspectLockedDependencies(root) {
  const errors=[];
  try {
    const manifest=JSON.parse(readFileSync(join(root,'scripts/checks/database-tools/package.json'),'utf8'));
    const lock=JSON.parse(readFileSync(join(root,'scripts/checks/database-tools/package-lock.json'),'utf8'));
    if(lock.lockfileVersion!==3 || !lock.packages?.['']) errors.push('Trusted validator lockfile v3 is required.');
    for(const [name,version] of Object.entries(manifest.dependencies ?? {})) {
      if(!/^\d+\.\d+\.\d+$/.test(version) || lock.packages?.['']?.dependencies?.[name]!==version || lock.packages?.[`node_modules/${name}`]?.version!==version) errors.push(`Trusted dependency must have one matching exact version: ${name}.`);
    }
    for(const name of ['libpg-query','squawk-cli']) if(!manifest.dependencies?.[name]) errors.push(`Required trusted dependency is missing: ${name}.`);
    for(const [name,entry] of Object.entries(lock.packages ?? {})) if(name && (!/^https:\/\/registry\.npmjs\.org\//.test(entry.resolved ?? '') || !/^sha512-/.test(entry.integrity ?? '') || entry.link)) errors.push(`Dependency lacks a registry-pinned integrity record: ${name}.`);
  } catch { errors.push('Trusted dependency manifest/lockfile is missing or invalid JSON.'); }
  return {status:errors.length?'BLOCKED':'PASS',errors};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = inspectTrustedBootstrap(resolve(process.argv[2] ?? '.'));
  if(result.status==='PASS') {
    result.dependencies=inspectLockedDependencies(resolve(process.argv[2] ?? '.'));
    if(result.dependencies.status!=='PASS')result.status='BLOCKED';
  }
  console.log(JSON.stringify(result,null,2));
  if (result.status !== 'PASS') process.exitCode=1;
}
