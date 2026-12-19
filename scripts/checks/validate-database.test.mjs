import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inspectSql} from './database-safety.mjs';

test('incremental DML is supported instead of enforcing schema-only migrations', async()=>{
 for(const sql of [
  "INSERT INTO public.records(id) VALUES (1);",
  "UPDATE public.records SET name='backfill' WHERE id=1;",
  "DELETE FROM public.records WHERE id=1;",
 ])assert.deepEqual(await inspectSql(sql),[]);
});
test('dynamic executed blocks cannot hide destructive SQL behind schema work',async()=>{
 for(const sql of [
  "DO $$ BEGIN EXECUTE 'DELETE FROM public.records'; END $$;",
  "DO $$ BEGIN EXECUTE format('%s',command); END $$;",
  "DO $$ BEGIN EXECUTE 'CREATE INDEX x ON public.records(name); TRUNCATE public.records'; END $$;",
 ])assert.ok((await inspectSql(sql)).some(e=>e.startsWith('PROHIBITED_SQL')));
});
