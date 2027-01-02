import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, renameSync, rmdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sqlPolicy, timeoutMs } from './database-policy.mjs';
import { atomicSql, squawk, squawkSql } from './database-ci.mjs';
import { migrationDataPlan } from './database-data-changes.mjs';
import { inspectTrustedBootstrap, inspectLockedDependencies, TRUSTED_FILES } from './database-bootstrap.mjs';
import { verifyIntegrity, sqlSha256, seedPlan, MANIFEST } from './database-integrity.mjs';
import { validateDatabase } from './validate-database.js';
import { parallelConflicts, migrationVersions } from './database-concurrency.mjs';
import { checkEncoding, BASELINE, badLines } from './validate-sql-encoding.js';
import { reviewedErrors } from './database-review-policy.mjs';
import { historicalIssuesAllowed } from './database-historical-policy.mjs';

for (const sql of [
  'CREATE TABLE public.test(id bigint PRIMARY KEY);',
  "SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='120s'; CREATE TABLE public.test(id bigint);",
  "-- DROP DATABASE hidden\nCREATE TABLE public.test (description text DEFAULT 'TRUNCATE public.users');",
  'CREATE VIEW public.v AS SELECT id FROM public.test;',
  "CREATE FUNCTION public.f() RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$;",
  "CREATE FUNCTION public.f(value text) RETURNS text LANGUAGE sql AS $$ SELECT lower(value) $$;",
]) test(`valid migration: ${sql.slice(0, 65)}`, async () => assert.deepEqual(await sqlPolicy(sql), []));
for (const [rule, sql] of [
  ['syntax', 'CREAT TABL bad;'], ['empty', '/* comment */'],
  ['database deletion', 'DROP DATABASE example;'], ['schema deletion', 'DROP SCHEMA public;'],
  ['truncate', 'TRUNCATE public.test;'], ['system setting', "ALTER SYSTEM SET work_mem='1GB';"],
  ['COPY PROGRAM', "COPY public.test FROM PROGRAM 'echo test';"],
  ['privilege escalation', 'CREATE ROLE attacker SUPERUSER;'], ['role grant', 'GRANT postgres TO anon;'],
  ['grant', 'GRANT ALL ON public.test TO anon;'],
  ['history', "INSERT INTO supabase_migrations.schema_migrations(version) VALUES ('1');"],
  ['internal schema', 'CREATE TABLE auth.backdoor(id int);'],
  ['internal schema rename', 'ALTER SCHEMA auth RENAME TO hacked;'],
  ['internal function replacement', 'CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$;'],
  ['internal function owner', 'ALTER FUNCTION auth.uid() OWNER TO anon;'],
  ['dynamic execution', "DO $$ BEGIN EXECUTE 'DROP DATABASE x'; END $$;"],
  ['transaction incompatible index', 'CREATE INDEX CONCURRENTLY ix ON public.test(id);'],
  ['vacuum', 'VACUUM public.test;'], ['reindex', 'REINDEX INDEX CONCURRENTLY public.ix;'],
  ['rollback escape', 'ROLLBACK;'], ['savepoint', 'SAVEPOINT unsafe;'],
  ['timeout disabled', 'SET lock_timeout=0;'], ['timeout too long', "SET statement_timeout='121s';"],
  ['timeout reset', 'RESET ALL;'], ['integrity bypass', 'SET session_replication_role=replica;'],
  ['sequence restart', 'ALTER SEQUENCE public.test_id_seq RESTART 1;'],
  ['identity modification', 'ALTER TABLE public.test ALTER COLUMN id SET GENERATED ALWAYS;'],
  ['destructive schema', 'ALTER TABLE public.test DROP COLUMN name;'],
  ['unbounded update', 'UPDATE public.test SET id=1;'],
  ['credential', "INSERT INTO public.test VALUES ('password=\"sensitive-test-value\"');"],
  ['SQL routine body', "CREATE FUNCTION public.f() RETURNS void LANGUAGE sql AS $$ TRUNCATE public.test $$;"],
  ['opaque routine', 'CREATE FUNCTION public.f() RETURNS void LANGUAGE plpgsql AS $$ BEGIN NULL; END $$;'],
  ['opaque existing function', 'SELECT public.reset_tenant();'],
  ['nested privilege grant', 'CREATE SCHEMA example GRANT ALL ON SCHEMA example TO anon;'],
  ['security definer', 'CREATE FUNCTION public.f() RETURNS integer LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$;'],
]) test(`rejects ${rule}`, async () => assert.ok((await sqlPolicy(sql)).length, rule));

test('seeds allow inserts/upserts, deny DDL, opaque calls and personal data', async () => {
  assert.deepEqual(await sqlPolicy("INSERT INTO public.test VALUES (1,'test@example.invalid') ON CONFLICT (id) DO UPDATE SET name=excluded.name;", { seed: true }), []);
  for (const sql of ['CREATE TABLE public.test(id bigint);', 'DELETE FROM public.test;', 'SELECT public.mutate();', "INSERT INTO public.test VALUES ('person@real-company.com');", "INSERT INTO public.users(password) VALUES('a-hardcoded-password');"])
    assert.ok((await sqlPolicy(sql, { seed: true })).length);
  assert.deepEqual(await sqlPolicy("SELECT setval(pg_get_serial_sequence('public.test','id'),(SELECT max(id) FROM public.test),true);",{seed:true}),[]);
  assert.ok((await sqlPolicy("SELECT setval('supabase_functions.hooks_id_seq',1);",{seed:true})).length);
  assert.ok((await sqlPolicy("SELECT public.setval('public.test_id_seq',1);",{seed:true})).length);
  assert.ok((await sqlPolicy("SELECT setval('supabase_functions.hooks_id_seq',1);")).some(error=>error.includes('public table/sequence')));
});
test('bounded timeout conversion', () => { assert.equal(timeoutMs('2min'),120000); assert.equal(timeoutMs('500ms'),500); assert.ok(Number.isNaN(timeoutMs('forever'))); });
test('runner owns transaction, preserving UTF-8 and quoted semicolons', async () => {
  const output = await atomicSql("BEGIN; -- café\nINSERT INTO public.test VALUES ('नमस्ते; hello'); COMMIT;");
  assert.match(output, /नमस्ते; hello/); assert.doesNotMatch(output, /BEGIN;|COMMIT;/);
  await assert.rejects(atomicSql('ROLLBACK;'), /Unsupported/);
});
function repository(t) {
  const root = mkdtempSync(join(tmpdir(), 'sp-integrity-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(['init','-q','-b','main']); git(['config','user.email','ci@example.invalid']); git(['config','user.name','CI']); git(['config','core.autocrlf','false']);
  const migration = 'supabase/migrations/20200101010101_initial.sql'; const seed = 'supabase/seed/dev/20200101010202_seed_initial.sql';
  const files = {};
  for (const path of [migration,seed]) { mkdirSync(join(root,path,'..'),{recursive:true}); writeFileSync(join(root,path),'SELECT 1;\n'); files[path]={sha256:sqlSha256(readFileSync(join(root,path))),kind:path===seed?'initial':'migration',rerun:path===seed?'once':'engine-noop',...(path===seed?{environment:'dev'}:{})}; }
  mkdirSync(join(root,'database-ci')); const manifest={version:1,files};
  const save = () => { mkdirSync(join(root,'database-ci'),{recursive:true}); writeFileSync(join(root,MANIFEST),JSON.stringify(manifest)); }; save(); git(['add','.']); git(['commit','-qm','trusted bootstrap']); const base=git(['rev-parse','HEAD']);
  return {root,git,base,migration,seed,manifest,save,errors:()=>verifyIntegrity(root,base).errors};
}
test('canonical SHA-256 tolerates only checkout CRLF conversion', () => { assert.equal(sqlSha256('SELECT 1;\r\n'),sqlSha256('SELECT 1;\n')); assert.notEqual(sqlSha256('SELECT 2;\n'),sqlSha256('SELECT 1;\n')); });
test('trusted migration/seed manifest passes', t => assert.deepEqual(repository(t).errors(), []));
for (const kind of ['migration','seed']) for (const operation of ['modify','delete','rename','regenerate']) test(`${kind} ${operation} fails integrity`, t => {
  const r=repository(t); const path=r[kind];
  if(operation==='delete') rmSync(join(r.root,path));
  else if(operation==='rename') renameSync(join(r.root,path),join(r.root,path.replace('.sql','_renamed.sql')));
  else { writeFileSync(join(r.root,path),'SELECT 2;\n'); if(operation==='regenerate') {r.manifest.files[path].sha256=sqlSha256('SELECT 2;\n');r.save();} }
  assert.ok(r.errors().length);
});
test('approved execution metadata cannot be changed', t => { const r=repository(t);r.manifest.files[r.seed].rerun='repeatable';r.save();assert.ok(r.errors().some(e=>e.includes('policy changed'))); });
test('missing trusted bootstrap fails closed', t => { const r=repository(t);r.git(['rm',MANIFEST]);r.git(['commit','-qm','remove trusted bootstrap']);r.save();assert.ok(verifyIntegrity(r.root,'HEAD').errors.length); });
test('seed ordering and environment isolation', () => {
 const manifest={files:{'supabase/seed/dev/20200101010101_a.sql':{kind:'initial',environment:'dev'},'supabase/seed/dev/20200101010102_b.sql':{kind:'incremental',environment:'dev'},'supabase/seed/production/20200101010103_c.sql':{kind:'initial',environment:'production'}}};
 assert.equal(seedPlan(manifest,'dev').length,2);assert.equal(seedPlan(manifest,'production').length,1);assert.throws(()=>seedPlan(manifest,'qa'));
 manifest.files['supabase/seed/dev/20200101010101_a.sql'].kind='incremental';manifest.files['supabase/seed/dev/20200101010102_b.sql'].kind='initial';assert.throws(()=>seedPlan(manifest,'dev'),/precede/);
});
test('target-branch timestamp conflicts survive hook bypass', t => {
 const r=repository(t);const path='supabase/migrations/20200101010101_parallel.sql';writeFileSync(join(r.root,path),'CREATE TABLE public.x(id bigint);');
 // No hook was installed or invoked. Server-side target comparison must still reject.
 const errors=validateDatabase({root:r.root,base:r.base,exactBase:true}).errors;
 assert.ok(errors.some(e=>e.includes('duplicates')));assert.ok(errors.some(e=>e.includes('sort after')));
});
test('pinned Squawk allows safe SQL and blocks unsafe index and suppressions', t => {
 const root=mkdtempSync(join(tmpdir(),'sp-squawk-'));t.after(()=>rmSync(root,{recursive:true,force:true}));mkdirSync(join(root,'supabase/migrations'),{recursive:true});
 const path='supabase/migrations/20200101010101_test.sql';
 writeFileSync(join(root,path),'CREATE TABLE public.example (id bigint);');assert.doesNotThrow(()=>squawk(root,[path]));
 writeFileSync(join(root,path),'CREATE INDEX ix ON public.example(id);');assert.throws(()=>squawk(root,[path]));
 writeFileSync(join(root,path),'-- squawk:ignore all\nSELECT 1;');assert.throws(()=>squawk(root,[path]),/suppression/);
});
test('parallel PR audit checks only added migrations on the same target, excluding itself', async()=>{
 const versions=new Set(['20261224010101']);
 const request=async path=>path.includes('/files')?[{filename:'supabase/migrations/20261224010101_parallel.sql',status:'added'}]:[{number:1},{number:2}];
 assert.deepEqual(await parallelConflicts({request,repository:'owner/repo',baseBranch:'dev',current:1,versions}),[{pr:2,versions:['20261224010101']}]);
 assert.deepEqual(await parallelConflicts({request,repository:'owner/repo',baseBranch:'dev',current:1,versions:new Set(['20261224010102'])}),[]);
 assert.equal(migrationVersions([{filename:'supabase/seed/dev/20261224010101_seed_test.sql',status:'added'},{filename:'supabase/migrations/20261224010101_old.sql',status:'modified'}]).size,0);
 await assert.rejects(parallelConflicts({request:async()=>{throw new Error('HTTP 403');},repository:'owner/repo',baseBranch:'dev',current:1,versions}),/403/);
});
test('snapshot parts cannot be missing or start after 01',()=>{
 const path='supabase/seed/dev/20200101010101_initial_seed_part_02.sql';
 assert.throws(()=>seedPlan({files:{[path]:{kind:'initial',environment:'dev'}}},'dev'),/contiguous/);
 assert.equal(seedPlan({files:{[path.replace('02.sql','01.sql')]:{kind:'initial',environment:'dev'},[path]:{kind:'initial',environment:'dev'}}},'dev').length,2);
});
test('duplicate incremental seed versions fail',()=>{
 const files=Object.fromEntries(['a','b'].map(name=>[`supabase/seed/dev/20200101010101_seed_${name}.sql`,{kind:'incremental',environment:'dev'}]));
 assert.throws(()=>seedPlan({files},'dev'),/Duplicate/);
});
test('new file requires a checksum and explicit execution policy',t=>{
 const r=repository(t),path='supabase/seed/dev/20200101010102_seed_next.sql';writeFileSync(join(r.root,path),'SELECT 1;');
 assert.ok(r.errors().some(e=>e.includes('missing SHA-256')));
 r.manifest.files[path]={sha256:sqlSha256('SELECT 1;'),environment:'production',kind:'unknown',rerun:'unknown'};r.save();
 assert.ok(r.errors().some(e=>e.includes('environment mismatch')));assert.ok(r.errors().some(e=>e.includes('explicit seed')));
});
test('new migration cannot be empty or contain invalid UTF-8',t=>{
 const r=repository(t),path='supabase/migrations/20200101010102_next.sql';writeFileSync(join(r.root,path),'');
 assert.ok(validateDatabase({root:r.root,base:r.base,exactBase:true}).errors.some(e=>e.includes('empty SQL')));
 writeFileSync(join(r.root,path),Buffer.from([0xff]));
 assert.ok(validateDatabase({root:r.root,base:r.base,exactBase:true}).errors.some(e=>e.includes('invalid UTF-8')));
});
test('historical encoding exceptions remain bounded and new files have no allowance',t=>{
 const root=mkdtempSync(join(tmpdir(),'sp-encoding-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const path='supabase/seed/dev/20261217161532_initial_seed_part_01.sql';mkdirSync(join(root,path,'..'),{recursive:true});
 writeFileSync(join(root,path),'\uFFFD');assert.equal(checkEncoding(root).errors.length,0);
 writeFileSync(join(root,path),'\uFFFD\n\uFFFD');assert.equal(checkEncoding(root).errors.length,1);
 writeFileSync(join(root,'supabase/seed/dev/new.sql'),'\uFFFD');assert.equal(checkEncoding(root).errors.length,2);
 assert.equal(BASELINE[path],1);assert.equal(badLines('SELECT 1;').length,0);
});
test('workflow contract keeps merge-candidate and trusted-source checks mandatory',()=>{
 const workflow=readFileSync(new URL('../../database-ci/consumer-workflow.yml',import.meta.url),'utf8');
 for(const name of ['migration-validation','seed-validation','squawk-validation','database-execution'])assert.ok(workflow.includes(`check: ${name}`));
 assert.match(workflow,/merge_group:/);assert.match(workflow,/ref: \$\{\{ steps.target.outputs.sha \}\}/);
 assert.match(workflow,/node trusted\/scripts\/checks\/database-ci.mjs/);assert.match(workflow,/run: test "\$RESULT" = success/);
 assert.doesNotMatch(workflow,/pull_request_target:|paths-ignore:|continue-on-error:\s*true/);
});
test('database jobs run for PR and merge queue events without repeating on pushes',()=>{
 const workflow=readFileSync(new URL('../../database-ci/consumer-workflow.yml',import.meta.url),'utf8');
 const validation=workflow.match(/  database-validation:[\s\S]*?(?=\n  database-required:)/)[0];
 const gate=workflow.match(/  database-required:[\s\S]*?(?=\n  [a-z][a-z-]*:|$)/)[0];
 const condition="github.event_name == 'pull_request' || github.event_name == 'merge_group'";
 assert.ok(validation.includes(`    if: ${condition}`));
 assert.ok(gate.includes(`    if: always() && (${condition})`));
 for(const event of ['pull_request','merge_group','push','workflow_dispatch']){
  const evaluate=expression=>Function('github',`return (${expression})`)({event_name:event});
  assert.equal(evaluate(condition),['pull_request','merge_group'].includes(event));
 }
});
test('hooks validate index content and multiple outgoing refs independently of the working tree',t=>{
 const r=repository(t),path='supabase/migrations/20200101010102_next.sql',sql='CREATE TABLE public.next(id bigint);';
 const script=fileURLToPath(new URL('./database-hook.mjs',import.meta.url));
 writeFileSync(join(r.root,path),sql);r.manifest.files[path]={sha256:sqlSha256(sql),kind:'migration',rerun:'engine-noop'};r.save();r.git(['add','.']);
 const run=(mode,input)=>execFileSync(process.execPath,[script,mode],{cwd:r.root,env:{...process.env,DB_BASE_REF:r.base},input,stdio:['pipe','pipe','pipe']});
 writeFileSync(join(r.root,path),'DROP DATABASE unsafe;');
 assert.doesNotThrow(()=>run('pre-commit'));
 r.git(['commit','-qm','valid staged SQL']);const head=r.git(['rev-parse','HEAD']);
 assert.doesNotThrow(()=>run('pre-push',`refs/heads/a ${head} refs/heads/a ${r.base}\nrefs/heads/b ${head} refs/heads/b ${r.base}\n`));
 r.git(['add','.']);assert.throws(()=>run('pre-commit'));
 writeFileSync(join(r.root,r.migration),'SELECT 2;');r.git(['add','.']);r.git(['commit','-qm','tamper bypassing hooks']);
 assert.throws(()=>run('pre-push',`refs/heads/a ${r.git(['rev-parse','HEAD'])} refs/heads/a ${r.base}\n`));
});
test('trusted review exceptions are hash-bound, justified and cannot waive hard failures',()=>{
 const path='supabase/migrations/20261224010101_reviewed.sql',bytes=Buffer.from('SELECT 1;');
 const finding='Destructive schema change requires schema-owner review.';
 const policy={version:1,files:{[path]:{sha256:sqlSha256(bytes),reason:'Reviewed temporary-table cleanup with no application data.',review:'https://github.com/Rareminds-eym/skillpassport/pull/123',allow:[finding]}}};
 assert.deepEqual(reviewedErrors(path,bytes,[finding,'Forbidden operation: DropdbStmt.'],policy),['Forbidden operation: DropdbStmt.']);
 assert.throws(()=>reviewedErrors(path,Buffer.from('SELECT 2;'),[finding],policy),/invalid trusted/);
 policy.files[path].allow.push('Forbidden operation: DropdbStmt.');assert.throws(()=>reviewedErrors(path,bytes,[finding],policy));
 delete policy.files[path];assert.deepEqual(reviewedErrors(path,bytes,[finding],policy),[finding]);
});
test('historical integrity exceptions are environment- and snapshot-bound',()=>{
 const path='supabase/seed/production/20200101010101_initial_seed_part_01.sql';
 const manifest={files:{[path]:{kind:'initial',environment:'production',sha256:'approved'}}};
 const issue={relation:'public.child',constraint:'child_parent_fkey',sqlstate:'23503',violations:1};
 const policy={version:1,environments:{production:{snapshots:{[path]:'approved'},foreignKeys:[issue],sequences:[]}}};
 assert.equal(historicalIssuesAllowed('production',manifest,{foreignKeys:[issue],sequences:[]},policy),true);
 assert.equal(historicalIssuesAllowed('dev',manifest,{foreignKeys:[issue],sequences:[]},policy),false);
 assert.equal(historicalIssuesAllowed('production',manifest,{foreignKeys:[{...issue,constraint:'new_violation'}],sequences:[]},policy),false);
 assert.equal(historicalIssuesAllowed('production',manifest,{foreignKeys:[{...issue,violations:2}],sequences:[]},policy),false);
 assert.equal(historicalIssuesAllowed('production',manifest,{foreignKeys:[],sequences:[{sequence:'unsafe'}]},policy),false);
 manifest.files[path].sha256='tampered';assert.equal(historicalIssuesAllowed('production',manifest,{foreignKeys:[issue],sequences:[]},policy),false);
});
test('new SQL cannot use nested directories to evade Supabase execution order',t=>{
 const r=repository(t),path='supabase/seed/dev/hidden/20200101010102_seed_hidden.sql';mkdirSync(join(r.root,path,'..'),{recursive:true});writeFileSync(join(r.root,path),'SELECT 1;');
 r.manifest.files[path]={sha256:sqlSha256('SELECT 1;'),kind:'incremental',rerun:'once',environment:'dev'};r.save();
 assert.ok(r.errors().some(e=>e.includes('unsupported nested')));
});
test('new seed timestamps permit valid dates and reject future and invalid dates',t=>{
 const r=repository(t);const lint=()=>validateDatabase({root:r.root,base:r.base,exactBase:true}).errors;
 const valid='supabase/seed/dev/20200101010203_seed_valid.sql';writeFileSync(join(r.root,valid),'SELECT 1;');assert.deepEqual(lint(),[]);
 const future='supabase/seed/dev/20990101010101_seed_future.sql';writeFileSync(join(r.root,future),'SELECT 1;');assert.ok(lint().some(e=>e.includes('unreasonably far')));
 const invalid='supabase/seed/dev/20260230010101_seed_invalid.sql';writeFileSync(join(r.root,invalid),'SELECT 1;');assert.ok(lint().some(e=>e.includes('expected a valid')));
});
test('multipart initial snapshots may share a version while incremental duplicates may not',t=>{
 const r=repository(t);for(const part of ['01','02'])writeFileSync(join(r.root,`supabase/seed/dev/20200101010203_seed_initial_part_${part}.sql`),'SELECT 1;');
 assert.deepEqual(validateDatabase({root:r.root,base:r.base,exactBase:true}).errors,[]);
 writeFileSync(join(r.root,'supabase/seed/dev/20200101010203_seed_incremental.sql'),'SELECT 1;');
 assert.ok(validateDatabase({root:r.root,base:r.base,exactBase:true}).errors.some(e=>e.includes('duplicates')));
});
test('workflow report distinguishes PASS FAIL BLOCKED and NOT RUN, with an independent fail-closed gate',t=>{
 const workflow=readFileSync(new URL('../../database-ci/consumer-workflow.yml',import.meta.url),'utf8').replaceAll('\r\n','\n');
 const script=workflow.match(/name: Finalize mandatory validation report[\s\S]*?node --input-type=module -e '([\s\S]*?)'\n/)[1];
 const gate=workflow.match(/name: Require verified validation PASS[\s\S]*?node --input-type=module -e '([\s\S]*?)'\n/)[1];
 const root=mkdtempSync(join(tmpdir(),'sp-report-'));t.after(()=>rmSync(root,{recursive:true,force:true}));const path=join(root,'database-migration-report.json');
 const defaults={MODE:'migration',TARGET_SHA:'a'.repeat(40),CANDIDATE_SHA:'b'.repeat(40),BOOTSTRAP_OUTCOME:'success',DEPENDENCIES_OUTCOME:'success',VALIDATOR_TESTS_OUTCOME:'success',POSTGRES_TESTS_OUTCOME:'skipped',CONFLICTS_OUTCOME:'success',VALIDATION_OUTCOME:'success',EVENT_NAME:'pull_request',REPORT_OUTCOME:'success'};
 const run=(code,env={})=>execFileSync(process.execPath,['--input-type=module','--eval',code],{cwd:root,env:{...process.env,...defaults,...env},stdio:['ignore','pipe','pipe']});
 const source=(overrides={})=>writeFileSync(path,JSON.stringify({mode:'migration',base:defaults.TARGET_SHA,candidate:defaults.CANDIDATE_SHA,status:'PASS',...overrides}));
 const result=()=>JSON.parse(readFileSync(path));
 run(script,{BOOTSTRAP_OUTCOME:'failure',VALIDATION_OUTCOME:'skipped'});assert.equal(result().status,'BLOCKED');assert.equal(result().validationStatus,'NOT RUN');assert.throws(()=>run(gate));
 rmSync(path);run(script,{VALIDATION_OUTCOME:'skipped'});assert.equal(result().status,'NOT RUN');assert.throws(()=>run(gate));
 source();run(script);assert.equal(result().status,'PASS');assert.doesNotThrow(()=>run(gate));
 source({status:'FAIL'});run(script,{VALIDATION_OUTCOME:'failure'});assert.equal(result().status,'FAIL');assert.throws(()=>run(gate));
 source();run(script,{VALIDATION_OUTCOME:'failure'});assert.equal(result().status,'FAIL');assert.throws(()=>run(gate));
 source();run(script,{VALIDATOR_TESTS_OUTCOME:'skipped'});assert.equal(result().status,'BLOCKED');assert.throws(()=>run(gate));
 source();run(script,{CONFLICTS_OUTCOME:'failure'});assert.equal(result().status,'BLOCKED');assert.throws(()=>run(gate));
 for(const content of ['{bad json',JSON.stringify({status:'PASS'}),JSON.stringify({mode:'migration',status:'PASS',base:'c'.repeat(40),candidate:defaults.CANDIDATE_SHA})]){writeFileSync(path,content);run(script);assert.equal(result().status,'FAIL');assert.throws(()=>run(gate));}
 rmSync(path);run(script);assert.equal(result().status,'FAIL');assert.throws(()=>run(gate));
 assert.throws(()=>run(script,{MODE:''}));
 source();run(script);assert.throws(()=>run(gate,{REPORT_OUTCOME:'failure'}));
});
test('seed DML policy also inspects data-changing CTEs',async()=>{
 assert.ok((await sqlPolicy('WITH erased AS (DELETE FROM public.test RETURNING *) SELECT * FROM erased;',{seed:true})).length);
 assert.ok((await sqlPolicy('WITH changed AS (UPDATE public.test SET name=1 RETURNING *) SELECT * FROM changed;',{seed:true})).length);
 assert.deepEqual(await sqlPolicy('WITH changed AS (UPDATE public.test SET name=1 WHERE id=1 RETURNING *) SELECT * FROM changed;',{seed:true}),[]);
});
test('incremental data scopes permit bounded writes and reject undeclared or hidden changes',async()=>{
 const sql="UPDATE public.records SET name='backfilled' WHERE id=1; INSERT INTO public.records(id,name) VALUES(2,'incremental');";
 const declarations=[{table:'public.records',operation:'update',columns:['name'],maxRows:1,reason:'Backfill a specifically selected legacy record.'},{table:'public.records',operation:'insert',columns:['id','name'],maxRows:1,reason:'Insert the reference record needed for this schema change.'}];
 assert.deepEqual((await migrationDataPlan(sql,declarations)).errors,[]);
 assert.ok((await migrationDataPlan(sql)).errors.length);
 assert.ok((await migrationDataPlan(sql,[{...declarations[0],columns:['other']}])).errors.some(e=>e.includes('outside')));
 assert.ok((await migrationDataPlan(sql,[{...declarations[0],maxRows:0}])).errors.length);
 assert.ok((await migrationDataPlan(sql,[...declarations,declarations[0]])).errors.some(e=>e.includes('Duplicate')));
 assert.ok((await migrationDataPlan('DELETE FROM public.records WHERE id=1;',declarations)).errors.length);
 assert.ok((await migrationDataPlan("WITH changed AS (UPDATE public.records SET name='x' WHERE id=1 RETURNING *) SELECT * FROM changed;",[declarations[0]])).errors.some(e=>e.includes('mutating CTEs')));
 assert.ok((await migrationDataPlan('CREATE TABLE public.dump AS SELECT * FROM public.records;')).errors.length);
 assert.deepEqual((await migrationDataPlan('CREATE TABLE public.empty AS SELECT * FROM public.records WITH NO DATA;')).errors,[]);
});
test('Squawk uses canonical PG17 transaction config and blocks real suppression directives',t=>{
 const config=readFileSync(new URL('../../.squawk.toml',import.meta.url),'utf8');
 assert.match(config,/pg_version\s*=\s*"17\.0"/);assert.match(config,/assume_in_transaction\s*=\s*true/);
 assert.match(config,/excluded_rules\s*=\s*\[\]/);assert.match(config,/excluded_paths\s*=\s*\[\]/);
 assert.doesNotThrow(()=>squawkSql('CREATE TABLE public.safe(id bigint);','new.sql'));
 assert.doesNotThrow(()=>squawkSql("CREATE TABLE public.safe(description text DEFAULT '-- squawk-ignore-file');",'new.sql'));
 for(const directive of ['-- squawk-ignore-file','-- squawk-ignore require-concurrent-index-creation','-- squawk-disable-assume-in-transaction'])assert.throws(()=>squawkSql(`${directive}\nCREATE INDEX ix ON public.records(id);`,'new.sql'),/suppression/);
 assert.throws(()=>squawkSql('CREATE INDEX CONCURRENTLY ix ON public.records(id);','new.sql'));
 const root=mkdtempSync(join(tmpdir(),'sp-squawk-config-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 writeFileSync(join(root,'.squawk.toml'),'excluded_rules=["require-concurrent-index-creation"]');mkdirSync(join(root,'supabase/migrations'),{recursive:true});writeFileSync(join(root,'supabase/migrations/unsafe.sql'),'CREATE INDEX ix ON public.records(id);');
 assert.throws(()=>squawk(root,['supabase/migrations/unsafe.sql']),error=>error.status===1);
});
test('trusted bootstrap requires the entire contract and never falls back to candidate files',t=>{
 const root=mkdtempSync(join(tmpdir(),'sp-bootstrap-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 assert.equal(inspectTrustedBootstrap(root).status,'BLOCKED');
 for(const path of TRUSTED_FILES){mkdirSync(join(root,path,'..'),{recursive:true});writeFileSync(join(root,path),'reviewed target file');}
 assert.equal(inspectTrustedBootstrap(root).status,'PASS');
 rmSync(join(root,'.squawk.toml'));assert.deepEqual(inspectTrustedBootstrap(root).missing,['.squawk.toml']);
 writeFileSync(join(root,'.squawk.toml'),'reviewed config');
 const tools=join(root,'scripts/checks/database-tools'),alternate=join(root,'alternate-tools');
 rmSync(join(tools,'package.json'));rmSync(join(tools,'package-lock.json'));rmdirSync(tools);
 mkdirSync(alternate);writeFileSync(join(alternate,'package.json'),'untrusted candidate');writeFileSync(join(alternate,'package-lock.json'),'untrusted candidate');symlinkSync(alternate,tools,'junction');
 assert.ok(inspectTrustedBootstrap(root).missing.includes('scripts/checks/database-tools/package.json'));
});
test('mandatory CI has no bootstrap bypass mode and local audits refuse GitHub execution',t=>{
 const r=repository(t),script=fileURLToPath(new URL('./database-ci.mjs',import.meta.url));
 assert.throws(()=>execFileSync(process.execPath,[script,'bootstrap-audit',r.root,r.base],{cwd:r.root,stdio:['ignore','pipe','pipe']}));
 const audit=fileURLToPath(new URL('../../database-ci/audit.mjs',import.meta.url));
 assert.throws(()=>execFileSync(process.execPath,[audit],{cwd:r.root,env:{...process.env,GITHUB_ACTIONS:'true'},stdio:['ignore','pipe','pipe']}));
 assert.match(JSON.parse(readFileSync(join(r.root,'database-ci/local-execution-report.json'))).error,/cannot substitute/);
});
test('bootstrap rejects missing malformed mutable and mismatched dependency locks',t=>{
 const root=mkdtempSync(join(tmpdir(),'sp-lock-bootstrap-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 mkdirSync(join(root,'scripts/checks/database-tools'),{recursive:true});const manifestPath=join(root,'scripts/checks/database-tools/package.json'),lockPath=join(root,'scripts/checks/database-tools/package-lock.json');
 assert.equal(inspectLockedDependencies(root).status,'BLOCKED');writeFileSync(manifestPath,'{');writeFileSync(lockPath,'{}');assert.equal(inspectLockedDependencies(root).status,'BLOCKED');
 const manifest=JSON.parse(readFileSync(new URL('./database-tools/package.json',import.meta.url))),lock=JSON.parse(readFileSync(new URL('./database-tools/package-lock.json',import.meta.url)));
 const save=()=>{writeFileSync(manifestPath,JSON.stringify(manifest));writeFileSync(lockPath,JSON.stringify(lock));};save();assert.equal(inspectLockedDependencies(root).status,'PASS');
 manifest.dependencies['squawk-cli']='^2.75.0';save();assert.equal(inspectLockedDependencies(root).status,'BLOCKED');manifest.dependencies['squawk-cli']='2.75.0';
 lock.packages['node_modules/squawk-cli'].version='2.74.0';save();assert.equal(inspectLockedDependencies(root).status,'BLOCKED');
 lock.packages['node_modules/squawk-cli'].version='2.75.0';delete lock.packages['node_modules/squawk-cli'].integrity;save();assert.equal(inspectLockedDependencies(root).status,'BLOCKED');
});

test('privilege and row-security weakening statements require review',async()=>{
 for(const sql of ['ALTER TABLE public.records DISABLE ROW LEVEL SECURITY;','ALTER TABLE public.records NO FORCE ROW LEVEL SECURITY;','ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO PUBLIC;','ALTER FUNCTION public.example() SECURITY DEFINER;']) assert.ok((await sqlPolicy(sql)).length,sql);
 for(const sql of ['ALTER TABLE public.records ENABLE ROW LEVEL SECURITY;','ALTER TABLE public.records FORCE ROW LEVEL SECURITY;','ALTER FUNCTION public.example() SECURITY INVOKER;']) assert.deepEqual(await sqlPolicy(sql),[],sql);
});
