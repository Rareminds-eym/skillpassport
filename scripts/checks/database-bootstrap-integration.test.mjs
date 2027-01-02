// Initialization-only checks. The consumer fixture is not an active workflow.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { inspectTrustedBootstrap, inspectLockedDependencies } from './database-bootstrap.mjs';
import { validateDatabase } from './validate-database.js';
import { sqlPolicy } from './database-policy.mjs';
import { migrationDataPlan } from './database-data-changes.mjs';

const root=fileURLToPath(new URL('../..',import.meta.url));
const qaBase="1c3f0d35f68c126008054ed6f7a61bc23e0251ca";
const requestedFiles=[
  ".squawk.toml",
  "database-ci/integrity.json",
  "database-ci/historical-exceptions.json",
  "database-ci/reviewed-exceptions.json",
  "scripts/checks/database-bootstrap.mjs",
  "scripts/checks/database-ci.mjs",
  "scripts/checks/database-ci.test.mjs",
  "scripts/checks/database-concurrency.mjs",
  "scripts/checks/database-container.mjs",
  "scripts/checks/database-data-changes.mjs",
  "scripts/checks/database-execution.test.mjs",
  "scripts/checks/database-historical-policy.mjs",
  "scripts/checks/database-hook.mjs",
  "scripts/checks/database-integrity.mjs",
  "scripts/checks/database-policy.mjs",
  "scripts/checks/database-review-policy.mjs",
  "scripts/checks/database-seed-metrics.mjs",
  "scripts/checks/database-state.mjs",
  "scripts/checks/database-tools/package.json",
  "scripts/checks/database-tools/package-lock.json"
];

test('QA initializer retains the active workflow, SQL and root package dependency tree',()=>{
  const original=execFileSync('git',['show',`${qaBase}:.github/workflows/ci.yml`],{cwd:root});
  assert.equal(readFileSync(join(root,'.github/workflows/ci.yml'),'utf8').replaceAll('\r\n','\n'),original.toString('utf8').replaceAll('\r\n','\n'));
  const changed=execFileSync('git',['diff','--name-only',qaBase,'--','supabase','src','functions','package.json','package-lock.json','.githooks'],{cwd:root,encoding:'utf8'}).trim();
  assert.equal(changed,'');
  assert.doesNotMatch(readFileSync(join(root,'.github/workflows/ci.yml'),'utf8'),/database-ci\.mjs|database-bootstrap\.mjs/);
});

test('all 20 requested files and relative runtime/test imports exist in the clean QA worktree',()=>{
  assert.equal(requestedFiles.length,20);
  for(const path of requestedFiles)assert.ok(existsSync(join(root,path)),path);
  assert.equal(inspectTrustedBootstrap(root).status,'PASS');
  assert.equal(inspectLockedDependencies(root).status,'PASS');
  for(const filename of readdirSync(join(root,'scripts/checks')).filter(name=>/^database-.*\.mjs$/.test(name))){
    const path=join(root,'scripts/checks',filename),text=readFileSync(path,'utf8');
    for(const match of text.matchAll(/from\s+['"]([^'"]+)['"]/g))if(match[1].startsWith('.'))assert.ok(existsSync(join(root,'scripts/checks',match[1])),`${filename}: ${match[1]}`);
  }
});

test('consumer fixture retains target provenance, deterministic install and an independent PASS gate',()=>{
  const workflow=readFileSync(join(root,'database-ci/consumer-workflow.yml'),'utf8');
  assert.match(workflow,/ref: \$\{\{ steps.target.outputs.sha \}\}/);
  assert.match(workflow,/working-directory: trusted\/scripts\/checks\/database-tools/);
  assert.match(workflow,/npm ci --ignore-scripts --no-audit --no-fund --userconfig \/dev\/null/);
  assert.match(workflow,/node trusted\/scripts\/checks\/database-ci.mjs/);
  assert.match(workflow,/name: Require verified validation PASS/);
  assert.doesNotMatch(workflow,/node candidate\/|continue-on-error:|pull_request_target:|secrets\./);
});

test('standalone QA keeps its schema-only guard while trusted incremental validation remains available',async t=>{
  const temporary=mkdtempSync(join(tmpdir(),'sp-qa-legacy-'));t.after(()=>rmSync(temporary,{recursive:true,force:true}));
  const git=args=>execFileSync('git',args,{cwd:temporary,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  git(['init','-q','-b','main']);git(['config','user.email','ci@example.invalid']);git(['config','user.name','CI']);git(['config','core.hooksPath','.unused-hooks']);
  mkdirSync(join(temporary,'supabase/migrations'),{recursive:true});writeFileSync(join(temporary,'supabase/migrations/20200101010101_initial.sql'),'CREATE TABLE public.records(id bigint PRIMARY KEY,name text);');
  git(['add','.']);git(['commit','-qm','trusted initial schema']);const base=git(['rev-parse','HEAD']);
  const sql="UPDATE public.records SET name='backfill' WHERE id=1;";
  writeFileSync(join(temporary,'supabase/migrations/20200101010102_backfill.sql'),sql);
  assert.ok(validateDatabase({root:temporary,base,exactBase:true}).errors.some(error=>error.includes('schema-only')));
  assert.deepEqual(validateDatabase({root:temporary,base,exactBase:true,allowDataMigrations:true}).errors,[]);
  assert.deepEqual(await sqlPolicy(sql),[]);
  assert.deepEqual((await migrationDataPlan(sql,[{table:'public.records',operation:'update',columns:['name'],maxRows:1,reason:'Backfill a selected reference row for the schema upgrade.'}])).errors,[]);
  assert.ok((await migrationDataPlan(sql)).errors.length);
});
