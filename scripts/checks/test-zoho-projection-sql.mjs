import {readFileSync} from 'node:fs';
import {spawn,spawnSync} from 'node:child_process';
import {candidateAdministrationTables} from './zoho-candidate-administration-fixture.mjs';
const root=new URL('../../',import.meta.url);
const container=process.argv[2]||'supabase_db_skillpassport';
if(!/^[a-zA-Z0-9_-]+$/.test(container))throw new Error('Invalid fixture container');
const name=`zoho_projection_test_${process.pid}_${Date.now()}`;
const read=path=>readFileSync(new URL(path,root),'utf8');
const genericDto=process.argv[3];
if(genericDto&&!/^[A-Za-z0-9+/=]{1,16384}$/.test(genericDto))throw new Error('Invalid synthetic generic DTO');
function docker(args,input){
 const result=spawnSync('docker',['exec',...(input?['-i']:[]),...(((args||[]).includes('supabase_admin'))?['-e','PGPASSWORD='+(process.env.PGPASSWORD||'postgres')]:[]),container,...args],{input,encoding:'utf8',timeout:120000,maxBuffer:2_000_000});
 if(result.error||result.status!==0)throw new Error(result.error?.message||result.stderr||'Projection fixture failed');
 return result.stdout;
}
function concurrent(psql,statement){
 return new Promise((resolve,reject)=>{
  const child=spawn('docker',['exec',container,...psql,'-At','-c',`BEGIN; ${statement}; SELECT pg_sleep(0.1); COMMIT;`]);
  let output='',errors='';const timer=setTimeout(()=>{child.kill();reject(new Error('Concurrent projection timed out'));},15000);
  child.stdout.on('data',d=>{output+=d;});child.stderr.on('data',d=>{errors+=d;});
  child.on('error',e=>{clearTimeout(timer);reject(e);});child.on('close',code=>{
   clearTimeout(timer);if(code!==0){reject(new Error(errors||'Concurrent projection failed'));return;}
   try{resolve(JSON.parse(output.split('\n').find(line=>line.startsWith('{'))));}catch(e){reject(e);}
  });
 });
}
let created=false;
try{
 docker(['createdb','-U','postgres','--template=template0',name]);created=true;
 const psql=['psql','-U','postgres','-d',name,'-v','ON_ERROR_STOP=1'];
 const baseline=read('supabase/migrations/20260526000000_schema.sql');
 const tables=['users','learners','users_shadow','plans_cache','subscription_cache'];
 const definitions=tables.map(table=>{
  const match=baseline.match(new RegExp(`CREATE TABLE IF NOT EXISTS "public"\\."${table}" \\([\\s\\S]*?\\n\\);`));
  if(!match)throw new Error(`Missing table ${table}`);return match[0];
 });
 const constraints=[...baseline.matchAll(/ALTER TABLE ONLY "public"\."([^"]+)"\s+ADD CONSTRAINT [\s\S]*?;/g)].filter(m=>tables.includes(m[1])).map(m=>m[0]);
 const parentNames=new Set(constraints.flatMap(s=>[...s.matchAll(/REFERENCES "public"\."([^"]+)"/g)].map(m=>m[1])).filter(t=>!tables.includes(t)));
 const types=['user_role','user_approval_status'].map(type=>baseline.match(new RegExp(`CREATE TYPE "public"\\."${type}" AS ENUM \\([\\s\\S]*?\\n\\);`))?.[0]);
 if(types.some(t=>!t))throw new Error('Missing actual enums');
 const functions=['auto_assign_license_to_member','generate_learner_id','update_grade_on_program_mapping','validate_aadhar_number','trigger_validate_aadhar'].map(fn=>baseline.match(new RegExp(`CREATE OR REPLACE FUNCTION "public"\\."${fn}"[\\s\\S]*?\\$\\$;`))?.[0]);
 if(functions.some(f=>!f))throw new Error('Missing baseline learner trigger');
 const triggers=[...baseline.matchAll(/CREATE OR REPLACE TRIGGER [\s\S]*?;/g)].map(m=>m[0]).filter(t=>t.includes(' ON "public"."learners"')&&t.includes(' INSERT ')&&!t.includes('invalidate_job_matches'));
 const view=baseline.match(/CREATE OR REPLACE VIEW "public"\."learner_applications_with_pipeline"[\s\S]*?;/)?.[0];
 if(!view)throw new Error('Missing baseline application view');
 // Activity rows must use the actual learner-key contracts, including the
 // interviews.user_id reference and real RESTRICT/CASCADE deletion behavior.
 const activityTables=['pipeline_candidates','applied_jobs','interviews','shortlist_candidates','trainings','certificates','skills'];
 const activityKeys=[...baseline.matchAll(/ALTER TABLE ONLY "public"\."([^"\n]+)"\s+ADD CONSTRAINT [\s\S]*?;/g)]
  .filter(m=>activityTables.includes(m[1])&&/FOREIGN KEY \("learner_id"\) REFERENCES "public"\."learners"/.test(m[0])).map(m=>m[0]);
 if(activityKeys.length!==activityTables.length)throw new Error('Missing actual activity learner foreign keys');
 const interviews=baseline.match(/CREATE TABLE IF NOT EXISTS "public"\."interviews" \([\s\S]*?\n\);/)?.[0];
 if(!interviews)throw new Error('Missing actual interviews definition');
 const viewGrants=baseline.split('\n').filter(line=>line.includes('"learner_applications_with_pipeline"')&&(line.startsWith('GRANT ')||line.startsWith('ALTER VIEW ')));
 docker(psql,[
  'CREATE SCHEMA extensions; CREATE EXTENSION vector WITH SCHEMA extensions; GRANT USAGE ON SCHEMA extensions TO service_role;',
  ...types,...[...parentNames].map(t=>`CREATE TABLE public."${t}"(id uuid PRIMARY KEY);`),...definitions,...constraints,
  'CREATE SEQUENCE public.learner_id_seq;',...functions,...triggers,
  ...['users','learners','users_shadow'].map(t=>`ALTER TABLE public.${t} DISABLE ROW LEVEL SECURITY; GRANT SELECT,INSERT,UPDATE,DELETE ON public.${t} TO anon,authenticated,service_role;`),
  'CREATE TABLE public.pipeline_candidates(learner_id uuid,opportunity_id_old bigint,stage text,status text,added_at timestamptz,stage_changed_at timestamptz,next_action text,next_action_date date);',
  'CREATE TABLE public.opportunities(id_old bigint,title text,company_name text,requisition_id text);',
  'GRANT SELECT ON public.pipeline_candidates,public.opportunities TO anon,authenticated,service_role;',
  'CREATE VIEW public.pipeline_candidates_detailed AS SELECT * FROM public.pipeline_candidates;',
  ...['applied_jobs','shortlist_candidates','trainings','certificates','skills'].map(t=>`CREATE TABLE public.${t}(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),learner_id uuid,candidate_name text,candidate_email text);`),
  interviews,...activityKeys,
  view,...viewGrants,
  read('supabase/migrations/20270203000000_zoho_candidate_projection.sql'),
  read('supabase/migrations/20270204000000_zoho_projection_view_privacy.sql'),
  read('supabase/migrations/20270213000000_zoho_candidate_projection_readiness.sql'),
  read('supabase/migrations/20270216000000_zoho_generic_identity_sync_guard.sql'),
  `CREATE TABLE public.subscription_capacity_snapshots(subscription_id uuid PRIMARY KEY,organization_id uuid,user_id uuid,status text,is_organization_subscription boolean,seat_count integer,assigned_seats integer,plan_id uuid,plan_revision_id uuid,product_id uuid,subscription_start_date timestamptz,subscription_end_date timestamptz,billing_cycle text,lifecycle_version integer,synced_at timestamptz);`,
  `DO $$ BEGIN IF to_regprocedure('public.validate_cached_seat_capacity()') IS NULL THEN CREATE FUNCTION public.validate_cached_seat_capacity() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RETURN NEW; END $f$; END IF; END $$;`,
  // Erasure fences are created by 20270217 (phase 2); stub them for the slice-22 apply shape here.
  `CREATE TABLE public.zoho_candidate_source_erasure(source_org_id text NOT NULL,external_id text NOT NULL,target_id uuid NOT NULL,suppressed boolean NOT NULL DEFAULT true,updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(source_org_id,external_id,target_id));
  CREATE TABLE public.zoho_candidate_erased_operations(operation_id uuid PRIMARY KEY,target_id uuid NOT NULL,request_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now());`,
  // WS3 slice 22: Zoho projection versions; drops shadow tables. (Slice 21 seat/preflight
  // rewires are covered by test-zoho-job-publisher-sql.mjs; its license tables are absent here.)
  read('supabase/migrations/20261208182607_zoho_shadow_projection_retirement.sql'),
  // Phase-1 ready() predates the before_administration split and checks for dropped shadow
  // tables; install slice-22's ready body under the ready() name for this chain.
  (read('supabase/migrations/20261208182607_zoho_shadow_projection_retirement.sql').match(/CREATE OR REPLACE FUNCTION public\.zoho_candidate_projection_ready_before_administration\(\)[\s\S]*?\n\$function\$/)[0].replace('zoho_candidate_projection_ready_before_administration','zoho_candidate_projection_ready') + ';\nREVOKE ALL ON FUNCTION public.zoho_candidate_projection_ready() FROM PUBLIC,anon,authenticated; GRANT EXECUTE ON FUNCTION public.zoho_candidate_projection_ready() TO service_role;'),
  // Fixture-chain zoho_check_candidate_projection predates the delegating live form; align it
  // (and create before_erasure, which this chain only gains in the phase-2 administration migration).
  `CREATE OR REPLACE FUNCTION public.zoho_check_candidate_projection_before_erasure(p_operation uuid, p_source_hash text, p_projection_hash text, p_receipt uuid)
 RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF EXISTS(SELECT 1 FROM public.zoho_candidate_projections WHERE operation_id=p_operation AND private_profile) THEN
    PERFORM public.zoho_assert_private_projection_boundary();
  END IF;
  RETURN EXISTS(SELECT 1 FROM public.zoho_candidate_projections r
    JOIN public.users u ON u.id=r.user_id AND u."isActive" IS TRUE
    JOIN public.learners l ON l.id=r.learner_id AND l.user_id=u.id AND l.is_deleted IS FALSE
    WHERE r.operation_id=p_operation AND r.source_hash=p_source_hash AND r.projection_hash=p_projection_hash AND r.receipt_id=p_receipt
      AND r.postcondition_hash=public.zoho_candidate_projection_fingerprint(r.user_id,r.learner_id,r.subscription_ids,r.plan_ids)
      AND EXISTS(SELECT 1 FROM public.zoho_projection_versions s WHERE s.entity_kind='subscription' AND s.entity_id=ANY(r.subscription_ids) AND s.payload->>'user_id'=r.user_id::text
        AND s.payload->>'status' IN ('active','grace_period') AND (s.payload->>'subscription_end_date' IS NULL OR (s.payload->>'subscription_end_date')::timestamptz>now())));
END;
$function$;
`,
  `CREATE OR REPLACE FUNCTION public.zoho_check_candidate_projection(p_operation uuid, p_source_hash text, p_projection_hash text, p_receipt uuid)
 RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $function$ BEGIN
 IF EXISTS(SELECT 1 FROM public.zoho_candidate_erased_operations WHERE operation_id=p_operation) THEN RETURN false; END IF;
 RETURN public.zoho_check_candidate_projection_before_erasure(p_operation,p_source_hash,p_projection_hash,p_receipt);
END; $function$;`,
  `REVOKE ALL ON FUNCTION public.zoho_check_candidate_projection(uuid,text,text,uuid) FROM PUBLIC,anon,authenticated; GRANT EXECUTE ON FUNCTION public.zoho_check_candidate_projection(uuid,text,text,uuid) TO service_role;`,
  (read('supabase/migrations/20270312000000_zoho_projection_server_boundary.sql').match(/CREATE FUNCTION public\.zoho_private_boundary_safe_routine\([\s\S]*?\$safe\$;/)?.[0].replace('CREATE FUNCTION','CREATE OR REPLACE FUNCTION')||''),
  read('functions/__tests__/sql/zoho-candidate-projection.sql').split('DO $$')[0],
  read('functions/__tests__/sql/zoho-private-boundary-preflight.sql'),
  read('functions/__tests__/sql/zoho-candidate-projection.sql'),
 ].join('\n'));
 const fixtures=read('functions/__tests__/sql/zoho-candidate-projection.sql').split('DO $$')[0].replaceAll('pg_temp.','fixture.');
 docker(psql,'CREATE SCHEMA fixture;\n'+fixtures);
 const fresh="replace(replace(replace(fixture.snapshot(),'10000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000006'),'10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000007'),'10000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000008')";
 const statement=`SELECT public.zoho_apply_candidate_projection(s,encode(sha256(convert_to(s,'UTF8')),'hex')) FROM (SELECT replace(${fresh},'projection@fixture.example','concurrent-projection@fixture.example') AS s) fixture_snapshot`;
 const settled=await Promise.allSettled([concurrent(psql,statement),concurrent(psql,statement)]);
 if(settled.some(r=>r.status==='rejected'))throw new Error('Concurrent projection failed: '+settled.filter(r=>r.status==='rejected').map(r=>r.reason?.message).join('; '));
 const results=settled.map(r=>r.value);
 if(results[0].projectionReceiptId!==results[1].projectionReceiptId)throw new Error('Concurrent projection receipts differed');
 docker(psql,"DO $$ BEGIN ASSERT (SELECT count(*)=1 FROM public.learners WHERE user_id='10000000-0000-4000-8000-000000000006'); ASSERT (SELECT count(*)=1 FROM public.zoho_candidate_projections WHERE target_id='10000000-0000-4000-8000-000000000006'); END $$;");
 if(genericDto){
  // The real generic handler supplies this synthetic DTO in the contract test.
  docker(psql,`DO $$ DECLARE d jsonb:=convert_from(decode('${genericDto}','base64'),'UTF8')::jsonb; BEGIN
   ASSERT d->>'id'='10000000-0000-4000-8000-000000000008' AND d->>'user_id'='10000000-0000-4000-8000-000000000006';
   UPDATE public.zoho_projection_versions SET payload=((payload||d)-ARRAY['updated_at','synced_at','created_at','seat_count','assigned_seats','organization_type','receipt_url'])
   WHERE entity_kind='subscription' AND entity_id='10000000-0000-4000-8000-000000000008' AND payload->>'user_id'='10000000-0000-4000-8000-000000000006';
  END $$;`);
 }
 docker(psql,(genericDto?"SELECT set_config('zoho.real_generic','true',false);\n":'')+read('functions/__tests__/sql/zoho-projection-compatibility.sql'));
 docker(psql,read('functions/__tests__/sql/zoho-private-readers.sql'));
 docker(psql,read('functions/__tests__/sql/zoho-projection-readiness.sql'));
 docker(psql,candidateAdministrationTables(read));
 docker(psql,'DROP TABLE public.zoho_candidate_source_erasure; DROP TABLE public.zoho_candidate_erased_operations; DROP FUNCTION IF EXISTS public.zoho_check_candidate_projection_before_erasure(uuid,text,text,uuid); DROP FUNCTION IF EXISTS public.zoho_private_boundary_safe_routine(oid);');
 const administrationMigration=read('supabase/migrations/20270217040000_zoho_candidate_context_privacy.sql').trim();
 if(!administrationMigration.startsWith('BEGIN;')||!administrationMigration.endsWith('COMMIT;'))throw new Error('Administration transaction envelope missing');
 // Deployed local schemas also use a text role column without the historical
 // enum. Both supported shapes must execute the same projection/privacy suite.
 // Install pg_net before the server boundary to cover extension-installed deployments.
 docker(['psql','-U','supabase_admin','-d',name,'-v','ON_ERROR_STOP=1'],`CREATE FUNCTION public.fixture_install_pg_net() RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$ BEGIN
 CREATE EXTENSION IF NOT EXISTS pg_net;
 ALTER FUNCTION net.http_get(text,jsonb,jsonb,integer) SECURITY DEFINER SET search_path TO net;
 ALTER FUNCTION net.http_post(text,jsonb,jsonb,jsonb,integer) SECURITY DEFINER SET search_path TO net;
 END $$;
 REVOKE ALL ON FUNCTION public.fixture_install_pg_net() FROM PUBLIC,anon,authenticated;
 GRANT EXECUTE ON FUNCTION public.fixture_install_pg_net() TO postgres;`);
 for(const textRole of [false,true])docker(psql,['BEGIN;',
  ...(textRole?['ALTER TABLE public.users ALTER COLUMN role TYPE text USING role::text; DROP TYPE public.user_role;']:[]),
  administrationMigration.slice('BEGIN;'.length,-'COMMIT;'.length),
  // 20270217 redefines zoho_apply_candidate_projection against retired shadows; re-apply slice 22.
  read('supabase/migrations/20261208182607_zoho_shadow_projection_retirement.sql').replace(/^[\s\S]*?\bBEGIN;/,'').replace(/COMMIT;\s*$/,''),
  `CREATE OR REPLACE FUNCTION public.zoho_check_candidate_projection(p_operation uuid, p_source_hash text, p_projection_hash text, p_receipt uuid)
 RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $function$ BEGIN
 IF EXISTS(SELECT 1 FROM public.zoho_candidate_erased_operations WHERE operation_id=p_operation) THEN RETURN false; END IF;
 RETURN public.zoho_check_candidate_projection_before_erasure(p_operation,p_source_hash,p_projection_hash,p_receipt);
END; $function$;`,
  `REVOKE ALL ON FUNCTION public.zoho_check_candidate_projection(uuid,text,text,uuid) FROM PUBLIC,anon,authenticated; GRANT EXECUTE ON FUNCTION public.zoho_check_candidate_projection(uuid,text,text,uuid) TO service_role;`,
  (read('supabase/migrations/20270312000000_zoho_projection_server_boundary.sql').match(/CREATE FUNCTION public\.zoho_private_boundary_safe_routine\([\s\S]*?\$safe\$;/)?.[0].replace('CREATE FUNCTION','CREATE OR REPLACE FUNCTION')||''),
  read('functions/__tests__/sql/zoho-candidate-context-privacy.sql'),
  read('supabase/migrations/20270218020000_zoho_operator_history.sql').trim().slice('BEGIN;'.length,-'COMMIT;'.length),
  read('supabase/seed/dev/20270218020000_seed_zoho_operator_history.sql').trim().slice('BEGIN;'.length,-'COMMIT;'.length),
  read('functions/__tests__/sql/zoho-operator-history.sql'),
  read('supabase/migrations/20270218030000_zoho_administration_order.sql').trim().slice('BEGIN;'.length,-'COMMIT;'.length),
  'SELECT public.fixture_install_pg_net();',
  read('functions/__tests__/sql/zoho-administration-order.sql'),'CREATE EXTENSION IF NOT EXISTS pg_graphql;\nGRANT SELECT ON public.users TO service_role;\nCREATE VIEW public.fixture_candidate_identity_reader AS SELECT id,email FROM public.users;\nGRANT SELECT ON public.fixture_candidate_identity_reader TO anon;\nGRANT SELECT(email) ON public.users TO authenticated;\nCREATE FUNCTION public.fixture_candidate_identity_count() RETURNS bigint LANGUAGE sql SECURITY DEFINER\n   SET search_path=pg_catalog,public AS $$ SELECT count(*) FROM public.users $$;\nGRANT EXECUTE ON FUNCTION public.fixture_candidate_identity_count() TO PUBLIC;\n',
  'DROP FUNCTION IF EXISTS public.zoho_private_boundary_safe_routine(oid);',
  read('supabase/migrations/20270312000000_zoho_projection_server_boundary.sql').trim().slice('BEGIN;'.length,-'COMMIT;'.length),
  read('supabase/migrations/20270313153045_zoho_projection_pg_net_compatibility.sql').trim().slice('BEGIN;'.length,-'COMMIT;'.length),
  read('functions/__tests__/sql/zoho-server-identity-boundary.sql'),'ROLLBACK;'].join('\n'));
 console.log('Projection SQL atomicity, server-only boundary and filtered-reader privacy, label compatibility, access preservation, version, deletion and two-session idempotency regressions passed.');
}finally{if(created)docker(['dropdb','-U','postgres',name]);}
