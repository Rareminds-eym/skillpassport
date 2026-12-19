import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { inspectSql } from './database-safety.mjs';
import { seedPaths, validateDatabase, validTimestamp } from './validate-database.js';
import { resolveTarget } from './database-hook.mjs';

const fixture = () => {
  const root=mkdtempSync(join(tmpdir(),'sp-validation-test-'));
  const git = args => execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  git(['init','-q']);git(['config','user.email','fixture@example.invalid']);git(['config','user.name','Database test']);
  const put=(path,sql)=>{mkdirSync(join(root,path,'..'),{recursive:true});writeFileSync(join(root,path),sql);};
  put('supabase/migrations/20261201000000_baseline.sql','CREATE TABLE public.records(id integer PRIMARY KEY, name text);\n');
  put('supabase/seed/dev/20261201000000_initial.sql',"INSERT INTO public.records VALUES (1,'synthetic');\n");
  git(['add','.']);git(['-c','core.hooksPath=/dev/null','commit','-qm','synthetic baseline']);
  const base=git(['rev-parse','HEAD']);
  const check=options=>validateDatabase({root,base,now:Date.UTC(2026,11,18),...options});
  return {root,git,put,base,check,close:()=>rmSync(root,{recursive:true,force:true})};
};

for(const sql of [
  'CREATE TABLE public.extra(id integer PRIMARY KEY);',
  "INSERT INTO public.records(id,name) VALUES (2,'incremental');",
  "UPDATE public.records SET name='backfill' WHERE id=1;",
  'DELETE FROM public.records WHERE id=1;',
  "WITH changed AS (UPDATE public.records SET name='x' WHERE id=1 RETURNING id) SELECT * FROM changed;",
  "SELECT 'DROP DATABASE harmless literal'; -- TRUNCATE is a comment",
])test(`accept PostgreSQL: ${sql.slice(0,65)}`,async()=>assert.deepEqual(await inspectSql(sql),[]));

for(const [rule,sql] of [
  ['SQL_SYNTAX','CREAT TABLE broken(id int);'],['EMPTY_SQL','-- comment only'],
  ['PROHIBITED_SQL','DROP DATABASE postgres;'],['PROHIBITED_SQL','DROP SCHEMA public CASCADE;'],
  ['PROHIBITED_SQL','TRUNCATE public.records;'],['PROHIBITED_SQL',"ALTER SYSTEM SET work_mem='1GB';"],
  ['PROHIBITED_SQL',"COPY public.records FROM PROGRAM 'whoami';"],
  ['REVIEW_REQUIRED','DROP TABLE public.records;'],['REVIEW_REQUIRED','ALTER TABLE public.records DROP COLUMN name;'],
  ['REVIEW_REQUIRED','UPDATE public.records SET name=NULL;'],['REVIEW_REQUIRED','DELETE FROM public.records;'],
  ['REVIEW_REQUIRED','ALTER TABLE public.records DISABLE TRIGGER ALL;'],
  ['PROHIBITED_SQL',"SET session_replication_role='replica';"],
  ['INTERNAL_SCHEMA','DELETE FROM "supabase_migrations"."schema_migrations" WHERE version=1;'],
  ['UNSAFE_FUNCTION',"SELECT pg_read_file('/etc/passwd');"],
  ['UNSAFE_FUNCTION',"SELECT extensions.dblink('host=evil', 'SELECT 1');"],
  ['REVIEW_REQUIRED',"DO $$ BEGIN EXECUTE 'TRUNCATE public.records'; END $$;"],
  ['REVIEW_REQUIRED',"CREATE FUNCTION public.bad() RETURNS void LANGUAGE plpgsql AS $$ BEGIN EXECUTE 'DROP SCHEMA public CASCADE'; END $$;"],
  ['REVIEW_REQUIRED','GRANT ALL ON public.records TO anon;'],
  ['SECRET',"SELECT 'AKIAABCDEFGHIJKLMNOP';"],
  ['SECRET',"SELECT 'postgresql://user:private-value@localhost/db';"],
  ['PROHIBITED_SQL','CREATE SUBSCRIPTION exfil CONNECTION \'host=untrusted\' PUBLICATION foo;'],
  ['PROHIBITED_SQL','CREATE EXTENSION dblink;'],
  ['REVIEW_REQUIRED','DELETE FROM public.records WHERE true;'],
  ['REVIEW_REQUIRED','DELETE FROM public.records WHERE 1=1;'],
  ['REVIEW_REQUIRED','UPDATE public.records SET name=NULL WHERE id=id;'],
  ['REVIEW_REQUIRED','DELETE FROM public.records WHERE id=1 OR true;'],
  ['INTERNAL_SCHEMA','CREATE SCHEMA auth;'],
  ['REVIEW_REQUIRED',"SELECT evil.lower('x');"],
  ['BULK_IMPORT','INSERT INTO public.records VALUES '+Array.from({length:101},(_,i)=>`(${i})`).join(',')+';'],
  ['BULK_IMPORT',Array(101).fill("INSERT INTO public.records VALUES(1,'snapshot');").join('\n')],
])test(`reject ${rule}: ${sql.slice(0,65)}`,async()=>assert.ok((await inspectSql(sql)).some(e=>e.startsWith(rule)),sql));

test('seed schema changes rejected; incremental seed accepted',async()=>{
  assert.ok((await inspectSql('CREATE TABLE public.bad(id int);',{seed:true})).some(e=>e.startsWith('SEED_SCHEMA_CHANGE')));
  assert.deepEqual(await inspectSql('INSERT INTO public.records(id) VALUES(2);',{seed:true}),[]);
});
test('seed SQL syntax and destructive commands fail',async()=>{
  assert.ok((await inspectSql('INSER INTO public.records VALUES(2);',{seed:true})).some(e=>e.startsWith('SQL_SYNTAX')));
  assert.ok((await inspectSql('TRUNCATE public.records;',{seed:true})).some(e=>e.startsWith('PROHIBITED_SQL')));
});
test('seed duplicate timestamps are scoped to each environment',async()=>{const f=fixture();try{
  f.put('supabase/seed/dev/20261202000000_a.sql','INSERT INTO public.records(id) VALUES(2);');
  f.put('supabase/seed/production/20261202000000_a.sql','INSERT INTO public.records(id) VALUES(2);');
  assert.deepEqual((await f.check()).errors,[]);
  f.put('supabase/seed/dev/20261202000000_b.sql','INSERT INTO public.records(id) VALUES(3);');
  assert.ok((await f.check()).errors.some(e=>e.includes('DUPLICATE_TIMESTAMP')));
}finally{f.close();}});
test('seed filenames, calendar dates and future timestamps are validated',async()=>{const f=fixture();try{
  f.put('supabase/seed/dev/bad.sql','SELECT 1;');
  f.put('supabase/seed/dev/20260230000000_bad.sql','SELECT 1;');
  f.put('supabase/seed/dev/20270401000000_future.sql','SELECT 1;');
  const errors=(await f.check()).errors;assert.equal(errors.filter(e=>e.includes('SQL_FILENAME')).length,2);assert.ok(errors.some(e=>e.includes('FUTURE_TIMESTAMP')));
}finally{f.close();}});
test('timestamp calendar validation',()=>{assert.ok(validTimestamp('20260228000000'));assert.ok(!validTimestamp('20260230000000'));});
test('execution selects only flat SQL files in its own seed environment',()=>{
  const paths=['supabase/seed/dev/20261202000000_a.sql','supabase/seed/production/20261202000000_a.sql','supabase/seed/dev/payload.txt','supabase/seed/dev/nested/payload.sql','supabase/seed/manual/payload.sql'];
  assert.deepEqual(seedPaths(paths,'dev'),[paths[0]]);assert.deepEqual(seedPaths(paths,'production'),[paths[1]]);
  assert.throws(()=>seedPaths(paths,'qa'));
});
test('target mapping never silently defaults feature branches to dev',()=>{
  assert.equal(resolveTarget('dev',''),'dev');assert.equal(resolveTarget('feature','qa-environment'),'qa-environment');
  assert.throws(()=>resolveTarget('feature',''));assert.throws(()=>resolveTarget('feature','production'));
});

for(const [name,path,sql,expected] of [
  ['valid migration','supabase/migrations/20261202000000_extra.sql','CREATE TABLE public.extra(id int);',null],
  ['incremental backfill','supabase/migrations/20261202000000_backfill.sql',"UPDATE public.records SET name='x' WHERE id=1;",null],
  ['bad filename','supabase/migrations/no_date.sql','SELECT 1;','SQL_FILENAME'],
  ['invalid date','supabase/migrations/20260230000000_bad.sql','SELECT 1;','SQL_FILENAME'],
  ['duplicate timestamp','supabase/migrations/20261201000000_duplicate.sql','SELECT 1;','DUPLICATE_TIMESTAMP'],
  ['older migration','supabase/migrations/20261101000000_older.sql','SELECT 1;','MIGRATION_TIMESTAMP_ORDER'],
  ['future timestamp','supabase/migrations/20270401000000_future.sql','SELECT 1;','FUTURE_TIMESTAMP'],
  ['empty migration','supabase/migrations/20261202000000_empty.sql','-- comments','EMPTY_SQL'],
  ['baseline mutation','supabase/migrations/20261201000000_baseline.sql','SELECT 1;','IMMUTABLE_SQL'],
  ['seed mutation','supabase/seed/dev/20261201000000_initial.sql','SELECT 1;','IMMUTABLE_SQL'],
  ['wrong environment','supabase/seed/qa/20261202000000_seed.sql','SELECT 1;','SQL_DIRECTORY'],
  ['seed drop','supabase/seed/dev/20261202000000_seed.sql','DROP TABLE public.records;','SEED_SCHEMA_CHANGE'],
])test(name,async()=>{const f=fixture();try{f.put(path,sql);const result=await f.check();expected?assert.ok(result.errors.some(x=>x.includes(expected)),result.errors.join('\n')):assert.deepEqual(result.errors,[]);}finally{f.close();}});

test('deleted and renamed migrations fail',async()=>{const f=fixture();try{
  f.git(['mv','supabase/migrations/20261201000000_baseline.sql','supabase/migrations/20261202000000_renamed.sql']);
  assert.ok((await f.check()).errors.some(x=>x.includes('deleted or renamed')));
}finally{f.close();}});
test('staged content is validated independently of unstaged SQL',async()=>{const f=fixture();try{
  const path='supabase/migrations/20261202000000_extra.sql';
  f.put(path,'TRUNCATE public.records;');f.git(['add',path]);f.put(path,'SELECT 1;');
  assert.ok((await f.check({staged:true})).errors.some(x=>x.includes('PROHIBITED_SQL')));
  assert.deepEqual((await f.check()).errors,[]);
  f.put(path,'SELECT 1;');f.git(['add',path]);f.put(path,'TRUNCATE public.records;');
  assert.deepEqual((await f.check({staged:true})).errors,[]);
}finally{f.close();}});
test('unpublished migrations may be edited or removed',async()=>{const f=fixture();try{
  const path='supabase/migrations/20261202000000_extra.sql';f.put(path,'SELECT 1;');f.git(['add',path]);f.git(['-c','core.hooksPath=/dev/null','commit','-qm','unpublished']);
  f.put(path,'SELECT 2;');assert.deepEqual((await f.check()).errors,[]);
  rmSync(join(f.root,path));assert.deepEqual((await f.check()).errors,[]);
}finally{f.close();}});
test('latest target catches insertion between migrations and stale candidate',async()=>{const f=fixture();try{
  f.put('supabase/migrations/20261203000000_target.sql','SELECT 1;');f.git(['add','.']);f.git(['-c','core.hooksPath=/dev/null','commit','-qm','target advanced']);
  const latest=f.git(['rev-parse','HEAD']);
  f.put('supabase/migrations/20261202000000_inserted.sql','SELECT 1;');
  assert.ok((await f.check({base:latest})).errors.some(x=>x.includes('MIGRATION_TIMESTAMP_ORDER')));
  assert.ok((await f.check({base:latest,candidate:f.base})).errors.some(x=>x.includes('IMMUTABLE_SQL')));
}finally{f.close();}});
test('missing target fails closed',async()=>{const f=fixture();try{await assert.rejects(f.check({base:'missing-target'}));}finally{f.close();}});
test('no-verify commits still fail independent validation',async()=>{const f=fixture();try{
  f.put('supabase/migrations/20261202000000_bad.sql','TRUNCATE public.records;');f.git(['add','.']);f.git(['-c','core.hooksPath=/dev/null','commit','--no-verify','-qm','bypass hooks']);
  assert.ok((await f.check({candidate:'HEAD'})).errors.some(x=>x.includes('PROHIBITED_SQL')));
}finally{f.close();}});

const pushHook=(f,lines)=>spawnSync(process.execPath,[fileURLToPath(new URL('./database-hook.mjs',import.meta.url)),'pre-push'],{cwd:f.root,input:lines,encoding:'utf8',timeout:60000});
const preparePush=f=>{f.git(['branch','-M','feature']);f.git(['branch','dev',f.base]);f.git(['remote','add','origin',f.root]);f.git(['config','branch.feature.databaseTarget','dev']);};
test('pre-commit leaves unrelated staged application changes alone without a database target',()=>{const f=fixture();try{
  f.put('src/example.js','export const example=1;');f.git(['add','src/example.js']);
  const result=spawnSync(process.execPath,[fileURLToPath(new URL('./database-hook.mjs',import.meta.url)),'pre-commit'],{cwd:f.root,encoding:'utf8',timeout:30000});
  assert.equal(result.status,0,result.stdout+result.stderr);assert.match(result.stdout,/No staged migration or seed SQL changes/);
}finally{f.close();}});
test('pre-push validates new feature branch and multiple refs',()=>{const f=fixture();try{
  preparePush(f);f.put('supabase/migrations/20261202000000_extra.sql','SELECT 1;');f.git(['add','.']);f.git(['-c','core.hooksPath=/dev/null','commit','-qm','new migration']);
  const head=f.git(['rev-parse','HEAD']);f.git(['branch','second']);f.git(['config','branch.second.databaseTarget','dev']);
  const result=pushHook(f,`refs/heads/feature ${head} refs/heads/feature ${'0'.repeat(40)}\nrefs/heads/second ${head} refs/heads/second ${f.base}\n`);
  assert.equal(result.status,0,result.stdout+result.stderr);assert.match(result.stdout,/refs\/heads\/second/);
}finally{f.close();}});
test('pre-push inspects earlier outgoing commits even if latest commit fixes SQL',()=>{const f=fixture();try{
  preparePush(f);const path='supabase/migrations/20261202000000_bad.sql';f.put(path,'TRUNCATE public.records;');f.git(['add','.']);f.git(['-c','core.hooksPath=/dev/null','commit','-qm','bad earlier commit']);
  f.put(path,'SELECT 1;');f.git(['add','.']);f.git(['-c','core.hooksPath=/dev/null','commit','-qm','fixed final tree']);
  const result=pushHook(f,`refs/heads/feature ${f.git(['rev-parse','HEAD'])} refs/heads/feature ${f.base}\n`);
  assert.notEqual(result.status,0);assert.match(result.stderr,/PROHIBITED_SQL/);
}finally{f.close();}});
test('pre-push fetch detects target advance instead of trusting stale tracking ref',()=>{const f=fixture();try{
  preparePush(f);const head=f.git(['rev-parse','HEAD']);f.git(['checkout','-q','dev']);f.put('supabase/migrations/20261203000000_target.sql','SELECT 1;');f.git(['add','.']);f.git(['-c','core.hooksPath=/dev/null','commit','-qm','target advanced']);f.git(['checkout','-q','feature']);
  const result=pushHook(f,`refs/heads/feature ${head} refs/heads/feature ${f.base}\n`);assert.notEqual(result.status,0);assert.match(result.stderr,/behind origin\/dev/);
}finally{f.close();}});
test('merge commits do not misclassify later target migrations as earlier feature deletions',()=>{const f=fixture();try{
  preparePush(f);f.put('supabase/migrations/20261204000000_feature.sql','SELECT 1;');f.git(['add','.']);f.git(['-c','core.hooksPath=/dev/null','commit','-qm','feature']);
  f.git(['checkout','-q','dev']);f.put('supabase/migrations/20261203000000_target.sql','SELECT 1;');f.git(['add','.']);f.git(['-c','core.hooksPath=/dev/null','commit','-qm','target']);
  f.git(['checkout','-q','feature']);f.git(['-c','core.hooksPath=/dev/null','merge','--no-edit','dev']);
  const result=pushHook(f,`refs/heads/feature ${f.git(['rev-parse','HEAD'])} refs/heads/feature ${f.base}\n`);assert.equal(result.status,0,result.stdout+result.stderr);
}finally{f.close();}});
test('candidate cannot approve its own destructive SQL with comments or an approval record',async()=>{const f=fixture();try{
  const path='supabase/migrations/20261202000000_drop.sql';const sql='-- approved by database reviewer\nALTER TABLE public.records DROP COLUMN name;';f.put(path,sql);
  f.put('scripts/checks/database-reviewed-sql.json',JSON.stringify({schemaVersion:1,approvals:{[path]:{sha256:createHash('sha256').update(sql).digest('hex'),reviewer:'gokulrajrz',reason:'Synthetic approval must first reach trusted target'}}}));
  assert.ok((await f.check()).errors.some(e=>e.includes('REVIEW_REQUIRED')));
}finally{f.close();}});
test('separate trusted-target review authorizes only the exact SQL checksum',async()=>{const f=fixture();try{
  const path='supabase/migrations/20261202000000_drop.sql';const sql='ALTER TABLE public.records DROP COLUMN name;';
  f.put('scripts/checks/database-reviewed-sql.json',JSON.stringify({schemaVersion:1,approvals:{[path]:{sha256:createHash('sha256').update(sql).digest('hex'),reviewer:'gokulrajrz',reason:'Synthetic reviewer assessed column removal and locking'}}}));
  f.git(['add','.']);f.git(['-c','core.hooksPath=/dev/null','commit','-qm','trusted approval only']);const base=f.git(['rev-parse','HEAD']);
  f.put(path,sql);assert.deepEqual((await f.check({base})).errors,[]);
  f.put(path,sql+' -- changed');assert.ok((await f.check({base})).errors.some(e=>e.includes('REVIEW_REQUIRED')));
}finally{f.close();}});
test('changing candidate validation script cannot change trusted validator result',()=>{const f=fixture();try{
  f.put('scripts/checks/validate-database.js','process.exit(0);');f.put('supabase/migrations/20261202000000_bad.sql','TRUNCATE public.records;');
  const result=spawnSync(process.execPath,[fileURLToPath(new URL('./validate-database.js',import.meta.url)),'--root',f.root,'--base',f.base],{encoding:'utf8',timeout:30000});
  assert.notEqual(result.status,0);assert.match(result.stderr,/PROHIBITED_SQL/);
}finally{f.close();}});
test('staged SQL symlinks fail before their contents are read',async()=>{const f=fixture();try{
  f.put('link-value.txt','/outside/repository');const blob=f.git(['hash-object','-w','link-value.txt']);
  f.git(['update-index','--add','--cacheinfo',`120000,${blob},supabase/migrations/20261202000000_link.sql`]);
  assert.ok((await f.check({staged:true})).errors.some(e=>e.includes('SQL_FILE_TYPE')));
}finally{f.close();}});
test('SHA-256 permits checkout line endings but detects trailing content changes',async()=>{const f=fixture();try{
  const path='supabase/migrations/20261201000000_baseline.sql';const original=readFileSync(join(f.root,path),'utf8');
  f.put(path,original.replace(/\n/g,'\r\n'));assert.deepEqual((await f.check()).errors,[]);
  f.put(path,original+' ');assert.ok((await f.check()).errors.some(e=>e.includes('IMMUTABLE_SQL')));
}finally{f.close();}});
