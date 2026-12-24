import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DisposablePostgres } from './database-container.mjs';
import { migrate, atomicSql, executeSeed, captureData } from './database-ci.mjs';
import { sequenceIssues, foreignKeyIssues } from './database-state.mjs';
import { migrationDataPlan, beginDataPreservation, verifyDataPreservation, endDataPreservation } from './database-data-changes.mjs';

const db = new DisposablePostgres();
before(async () => { await db.start(); db.create('ci_tests'); });
after(() => { db.close(); assert.throws(()=>db.docker(['inspect',db.name])); });
test('PostgreSQL 17 and custom SSO helpers without GoTrue', () => {
  assert.equal(db.query('ci_tests','SHOW server_version_num;').slice(0,2),'17');
  assert.equal(db.query('ci_tests',`BEGIN; SET LOCAL request.jwt.claims='{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}'; SELECT auth.jwt()->>'role'; ROLLBACK;`),'authenticated');
  assert.equal(db.query('ci_tests',"SELECT auth.uid() IS NULL;"),'t');
  assert.equal(db.query('ci_tests',`BEGIN; SET LOCAL request.jwt.claims='{"sub":"11111111-1111-1111-1111-111111111111"}'; SELECT auth.uid(); ROLLBACK;`),'11111111-1111-1111-1111-111111111111');
  assert.equal(db.query('ci_tests',"SELECT to_regclass('supabase_functions.hooks') IS NOT NULL;"),'t');
});
test('initial import, parent-child ordering, duplicate keys, unique values and foreign keys', () => {
  db.sql('ci_tests', `CREATE TABLE public.parent(id bigint PRIMARY KEY, name text UNIQUE NOT NULL); CREATE TABLE public.child(id bigint PRIMARY KEY, parent_id bigint REFERENCES public.parent); INSERT INTO public.parent VALUES(1,'initial'); INSERT INTO public.child VALUES(1,1);`);
  for (const sql of ["INSERT INTO public.parent VALUES(1,'duplicate');", "INSERT INTO public.parent VALUES(2,'initial');", "INSERT INTO public.parent VALUES(3,NULL);", 'INSERT INTO public.child VALUES(2,999);', 'INSERT INTO public.missing VALUES(1);', 'INSERT INTO public.parent(missing) VALUES(1);', "INSERT INTO public.child VALUES('invalid',1);"])
    assert.throws(() => db.sql('ci_tests',sql));
  assert.deepEqual(foreignKeyIssues(db,'ci_tests'),[]);
  db.sql('ci_tests', 'SET LOCAL session_replication_role=replica; INSERT INTO public.child VALUES(99,999);');
  assert.equal(foreignKeyIssues(db,'ci_tests').length,1);
  assert.equal(foreignKeyIssues(db,'ci_tests')[0].violations,1);
  db.sql('ci_tests', 'SET LOCAL session_replication_role=replica; INSERT INTO public.child VALUES(100,999);');
  assert.equal(foreignKeyIssues(db,'ci_tests')[0].violations,2);
  db.sql('ci_tests', 'DELETE FROM public.child WHERE id=99;');
  db.sql('ci_tests', 'DELETE FROM public.child WHERE id=100;');
});
test('ON CONFLICT insert, update and skip are executable and deterministic', () => {
  db.sql('ci_tests', `INSERT INTO public.parent VALUES(2,'incremental') ON CONFLICT(id) DO NOTHING; INSERT INTO public.parent VALUES(2,'updated') ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name; INSERT INTO public.parent VALUES(2,'skipped') ON CONFLICT(id) DO NOTHING;`);
  assert.equal(db.query('ci_tests','SELECT name FROM public.parent WHERE id=2;'),'updated');
});
test('upgrade preserves original columns while detecting unintended data changes',()=>{
 const before=captureData(db,'ci_tests');
 db.sql('ci_tests','ALTER TABLE public.parent ADD COLUMN safe_column text;');
 assert.deepEqual(captureData(db,'ci_tests',before),before);
 db.sql('ci_tests',"UPDATE public.parent SET name='unintended' WHERE id=2;");
 assert.notDeepEqual(captureData(db,'ci_tests',before),before);
 db.sql('ci_tests',"UPDATE public.parent SET name='updated' WHERE id=2;");
});
test('identity conflicts and sequence synchronization are detected without automatic repair', () => {
  db.sql('ci_tests','CREATE TABLE public.identity_test(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY);');
  assert.throws(() => db.sql('ci_tests','INSERT INTO public.identity_test(id) VALUES(100);'));
  db.sql('ci_tests','INSERT INTO public.identity_test(id) OVERRIDING SYSTEM VALUE VALUES(100);');
  assert.equal(sequenceIssues(db,'ci_tests').length,1);
  db.sql('ci_tests',"SELECT setval(pg_get_serial_sequence('public.identity_test','id'),100,true);");
  assert.deepEqual(sequenceIssues(db,'ci_tests'),[]);
  db.sql('ci_tests','INSERT INTO public.identity_test DEFAULT VALUES;');
  assert.equal(db.query('ci_tests','SELECT max(id) FROM public.identity_test;'),'101');
});
test('partial imports roll back even with embedded transaction control', async () => {
  const sql = await atomicSql("BEGIN; INSERT INTO public.parent VALUES(20,'rollback'); COMMIT; INSERT INTO public.child VALUES(20,999);");
  assert.throws(() => db.sql('ci_tests',sql));
  assert.equal(db.query('ci_tests','SELECT count(*) FROM public.parent WHERE id=20;'),'0');
});
test('dependencies for tables, views, triggers, functions and constraints use PostgreSQL resolution', () => {
  for (const sql of ['CREATE VIEW public.bad AS SELECT * FROM public.no_such_table;', 'CREATE TRIGGER bad BEFORE INSERT ON public.parent FOR EACH ROW EXECUTE FUNCTION public.no_such_function();', 'ALTER TABLE public.child ADD CONSTRAINT bad FOREIGN KEY (parent_id) REFERENCES public.no_such_table;', 'CREATE FUNCTION public.bad() RETURNS integer LANGUAGE sql AS $$ SELECT no_such_column FROM public.parent $$;']) assert.throws(() => db.sql('ci_tests',sql));
  db.sql('ci_tests', `CREATE VIEW public.good AS SELECT * FROM public.parent; CREATE FUNCTION public.keep_row() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$; CREATE TRIGGER good BEFORE INSERT ON public.parent FOR EACH ROW EXECUTE FUNCTION public.keep_row();`);
});
test('transaction-incompatible operations really fail on PostgreSQL 17', () => {
  for(const sql of ['VACUUM public.parent;', 'CREATE INDEX CONCURRENTLY ci_parent ON public.parent(name);']) assert.throws(()=>db.sql('ci_tests',sql));
  assert.equal(db.query('ci_tests','SHOW transaction_read_only;'),'off');
});
test('runner supplies bounded timeouts and permits tighter statement timeouts',()=>{
 db.sql('ci_tests',`DO $$ BEGIN IF current_setting('lock_timeout')<>'5s' OR current_setting('statement_timeout')<>'2min' THEN RAISE EXCEPTION 'Unexpected runner timeouts'; END IF; END $$;`);
 assert.throws(()=>db.sql('ci_tests',"SET LOCAL statement_timeout='10ms'; SELECT pg_sleep(0.05);"));
});
test('migration engine is ordered, atomic, complete and a no-op on rerun', async t => {
  db.create('ci_engine');
  const root=mkdtempSync(join(tmpdir(),'sp-engine-'));t.after(()=>rmSync(root,{recursive:true,force:true}));mkdirSync(join(root,'supabase/migrations'),{recursive:true});
  const a='supabase/migrations/20200101010101_first.sql', b='supabase/migrations/20200101010102_second.sql';
  writeFileSync(join(root,a),'CREATE TABLE public.engine(id bigint PRIMARY KEY);');writeFileSync(join(root,b),'ALTER TABLE public.engine ADD COLUMN value text;');
  assert.equal(await migrate(db,'ci_engine',root,[a]),1);
  db.sql('ci_engine','INSERT INTO public.engine VALUES(1);');
  assert.equal(await migrate(db,'ci_engine',root,[a,b]),1);assert.equal(await migrate(db,'ci_engine',root,[a,b]),0);
  assert.equal(db.query('ci_engine','SELECT id FROM public.engine;'),'1');
  await assert.rejects(migrate(db,'ci_engine',root,[b,a]),/ordered prefix/);
  const bad='supabase/migrations/20200101010103_failed.sql';writeFileSync(join(root,bad),'CREATE TABLE public.rolled_back(id bigint); SELECT no_such_function();');
  await assert.rejects(migrate(db,'ci_engine',root,[a,b,bad]));assert.equal(db.query('ci_engine',"SELECT count(*) FROM supabase_migrations.schema_migrations;"),'2');
  assert.equal(db.query('ci_engine',"SELECT to_regclass('public.rolled_back') IS NULL;"),'t');
});
test('seed runner distinguishes one-time snapshots from repeatable increments and isolates environments', async t => {
  db.create('ci_dev'); const root=mkdtempSync(join(tmpdir(),'sp-seeds-'));t.after(()=>rmSync(root,{recursive:true,force:true}));mkdirSync(join(root,'supabase/seed/dev'),{recursive:true});
  db.sql('ci_dev','CREATE TABLE public.seed_test(id bigint PRIMARY KEY, name text);');
  const initial='supabase/seed/dev/20200101010101_seed_initial.sql',increment='supabase/seed/dev/20200101010102_seed_increment.sql';
  writeFileSync(join(root,initial),"INSERT INTO public.seed_test VALUES(1,'snapshot');");writeFileSync(join(root,increment),"INSERT INTO public.seed_test VALUES(2,'increment') ON CONFLICT(id) DO NOTHING;");
  const result={basePaths:[],manifest:{files:{[initial]:{kind:'initial',rerun:'once'},[increment]:{kind:'incremental',rerun:'repeatable'}}}},report={seeds:[]};
  await executeSeed(db,'ci_dev',root,initial,result,report);await executeSeed(db,'ci_dev',root,increment,result,report);
  assert.equal(report.seeds.length,2);assert.ok(report.seeds.every(r=>r.status==='PASS'));
  assert.equal(report.seeds[0].inserted,1);assert.equal(report.seeds[0].updated,0);assert.equal(report.seeds[0].skipped,0);
  writeFileSync(join(root,increment),"INSERT INTO public.seed_test VALUES(2,'updated') ON CONFLICT(id) DO UPDATE SET name=excluded.name; INSERT INTO public.seed_test VALUES(2,'skipped') ON CONFLICT(id) DO NOTHING;");
  await executeSeed(db,'ci_dev',root,increment,result,report);
  assert.equal(report.seeds[2].inserted,0);assert.equal(report.seeds[2].updated,1);assert.equal(report.seeds[2].skipped,1);
  await assert.rejects(executeSeed(db,'ci_production',root,initial,result,report),/Cross-environment/);
  await assert.rejects(executeSeed(db,'ci_dev',root,initial,result,report)); // Snapshot need not be idempotent.
  assert.equal(report.seeds.at(-1).failed,1);assert.equal(report.seeds.at(-1).skipped,0);
  writeFileSync(join(root,increment),"UPDATE public.seed_test SET name=name||'x' WHERE id=2;");
  await assert.rejects(executeSeed(db,'ci_dev',root,increment,result,report),/Repeatable/);
});
test('incremental data migrations preserve undeclared data, enforce row budgets and rerun as a no-op',async t=>{
 db.create('ci_data_upgrade');
 const root=mkdtempSync(join(tmpdir(),'sp-data-upgrade-'));t.after(()=>rmSync(root,{recursive:true,force:true}));mkdirSync(join(root,'supabase/migrations'),{recursive:true});
 const initial='supabase/migrations/20200101010101_initial.sql',backfill='supabase/migrations/20200101010102_backfill.sql';
 writeFileSync(join(root,initial),'CREATE TABLE public.records(id bigint PRIMARY KEY,name text,keep text);');
 await migrate(db,'ci_data_upgrade',root,[initial]);db.sql('ci_data_upgrade',"INSERT INTO public.records VALUES(1,'legacy','retain'),(2,'legacy','retain');");
 const dataChanges=[{table:'public.records',operation:'update',columns:['name'],maxRows:1,reason:'Backfill the selected legacy name for this schema upgrade.'},{table:'public.records',operation:'insert',columns:['id','name','keep'],maxRows:1,reason:'Create one reference row required for the upgraded schema.'}];
 const sql="BEGIN; UPDATE public.records SET name='backfilled' WHERE id=1; INSERT INTO public.records(id,name,keep) VALUES(3,'new','retain'); COMMIT;";
 assert.deepEqual((await migrationDataPlan(sql,dataChanges)).errors,[]);writeFileSync(join(root,backfill),sql);
 const policies={[backfill]:{dataChanges}},snapshot=beginDataPreservation(db,'ci_data_upgrade',dataChanges);
 try {assert.equal(await migrate(db,'ci_data_upgrade',root,[initial,backfill],[],policies),1);assert.doesNotThrow(()=>verifyDataPreservation(db,'ci_data_upgrade',snapshot));}finally{endDataPreservation(db,'ci_data_upgrade',snapshot);}
 assert.equal(db.query('ci_data_upgrade','SELECT name FROM public.records WHERE id=1;'),'backfilled');
 assert.equal(await migrate(db,'ci_data_upgrade',root,[initial,backfill],[],policies),0);
 const unsafe='supabase/migrations/20200101010103_over_budget.sql';writeFileSync(join(root,unsafe),"ALTER TABLE public.records ADD COLUMN must_rollback text; UPDATE public.records SET name='too-many' WHERE id>0;");
 await assert.rejects(migrate(db,'ci_data_upgrade',root,[initial,backfill,unsafe],[],{...policies,[unsafe]:{dataChanges:[dataChanges[0]]}}));
 assert.equal(db.query('ci_data_upgrade','SELECT count(*) FROM supabase_migrations.schema_migrations;'),'2');
 assert.equal(db.query('ci_data_upgrade',"SELECT count(*) FROM public.records WHERE name='too-many';"),'0');
 assert.equal(db.query('ci_data_upgrade',"SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='records' AND column_name='must_rollback';"),'0');
 const protectedSnapshot=beginDataPreservation(db,'ci_data_upgrade',dataChanges);
 try {db.sql('ci_data_upgrade',"UPDATE public.records SET keep='unexpected' WHERE id=1;");assert.throws(()=>verifyDataPreservation(db,'ci_data_upgrade',protectedSnapshot));}finally{endDataPreservation(db,'ci_data_upgrade',protectedSnapshot);}
 assert.throws(()=>beginDataPreservation(db,'ci_data_upgrade',[{...dataChanges[0],columns:['id']}]),/Disposable PostgreSQL/);
 assert.equal(db.query('ci_data_upgrade',"SELECT count(*) FROM pg_namespace WHERE nspname LIKE '__ci_preserve_%';"),'0');
});
