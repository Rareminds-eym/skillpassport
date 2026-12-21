import {readFileSync, existsSync} from 'node:fs';
import {spawn,spawnSync} from 'node:child_process';
const root=new URL('../../',import.meta.url);
const read=path=>readFileSync(new URL(path,root),'utf8');
const flags=process.argv.slice(2).filter(value=>value.startsWith('--'));
if(flags.length>1||flags.some(value=>!['--simple'].includes(value))) throw new Error('Invalid test mode');
const mode=flags[0]||'all';
const container=process.argv.slice(2).find(value=>!value.startsWith('--'))||'supabase_db_skillpassport';
if(!/^[a-zA-Z0-9_-]+$/.test(container)) throw new Error('Invalid container');
const name=`zoho_job_test_${process.pid}_${Date.now()}`;
function docker(args,input){const r=spawnSync('docker',['exec',...(input?['-i']:[]),container,...args],{input,encoding:'utf8',timeout:120000,maxBuffer:2000000});if(r.error||r.status!==0)throw new Error(r.error?.message||r.stderr);return r.stdout;}
let created=false;
try{
 docker(['createdb','-U','postgres','--template=template0',name]);created=true;
 const args=['psql','-U','postgres','-d',name,'-v','ON_ERROR_STOP=1'];
 const baseline=read('supabase/migrations/20260526000000_schema.sql');
 const opportunity=baseline.match(/CREATE TABLE IF NOT EXISTS "public"\."opportunities" \([\s\S]*?\n\);/)?.[0].replace('"extensions"."vector"(1536)','text');
 if(!opportunity)throw new Error('Actual opportunity schema unavailable');
 const notifications=read('supabase/migrations/20261022115000_learning_job_notifications.sql');
 const notificationFunction=notifications.match(/CREATE FUNCTION public\.enqueue_learning_job_notification\(\)[\s\S]*?END \$\$;/)?.[0];
 if(!notificationFunction)throw new Error('Actual notification function unavailable');
 docker(args,`CREATE TABLE public.organizations(id uuid PRIMARY KEY);
 ${opportunity} ALTER TABLE public.opportunities ADD PRIMARY KEY(id), ADD COLUMN organization_id uuid REFERENCES public.organizations(id), ADD COLUMN learning_requirements jsonb NOT NULL DEFAULT '[]',ADD COLUMN learning_requirements_version bigint NOT NULL DEFAULT 1;
 CREATE TABLE public.features(id uuid PRIMARY KEY,feature_key text UNIQUE);
 CREATE TABLE public.tenant_entitlement_overrides(tenant_id uuid,feature_id uuid,value_numeric numeric,is_enabled boolean,expires_at timestamptz,updated_at timestamptz);
 CREATE TABLE public.subscription_cache(plan_id uuid,plan_code text,organization_id uuid,user_id uuid,status text,created_at timestamptz);
 CREATE TABLE public.plans_cache(id uuid,plan_code text,parent_plan_id uuid);
 CREATE TABLE public.subscription_capacity_snapshots(subscription_id uuid PRIMARY KEY,organization_id uuid,user_id uuid,status text,is_organization_subscription boolean,seat_count integer,assigned_seats integer,plan_id uuid,plan_revision_id uuid,product_id uuid,subscription_start_date timestamptz,subscription_end_date timestamptz,billing_cycle text,lifecycle_version integer,synced_at timestamptz);
 DO $$ BEGIN IF to_regprocedure('public.validate_cached_seat_capacity()') IS NULL THEN CREATE FUNCTION public.validate_cached_seat_capacity() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RETURN NEW; END $f$; END IF; END $$;
 CREATE TABLE public.plan_entitlements(plan_id uuid,feature_id uuid,value_numeric numeric,is_enabled boolean);
 CREATE FUNCTION public.get_addon_numeric_grants(uuid) RETURNS TABLE(feature_key text,quantity numeric) LANGUAGE sql AS 'SELECT NULL::text,NULL::numeric WHERE false';
 CREATE TABLE public.learning_job_notification_work(dedupe_key text UNIQUE,opportunity_id uuid,learner_id uuid);
 ${notificationFunction}
 CREATE TRIGGER enqueue_learning_opening AFTER INSERT OR UPDATE OF learning_requirements,status,is_active ON public.opportunities FOR EACH ROW EXECUTE FUNCTION public.enqueue_learning_job_notification();
 GRANT USAGE ON SCHEMA public TO service_role;
 ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
 `);
 for(const migration of ['20270128000001_zoho_recruit_approval_control_plane.sql','20270129000000_zoho_recruit_execution_ledger.sql','20270130000000_zoho_recruit_discovery_authority.sql','20270131000000_zoho_recruit_record_recovery.sql','20270201000000_zoho_recruit_live_execution_authority.sql','20270202000000_zoho_recruit_decision_recovery.sql','20270209000000_zoho_candidate_review_binding.sql','20270210000000_zoho_job_publisher.sql','20270211000000_zoho_job_no_effect_receipts.sql','20270212000000_zoho_discovery_incremental.sql','20270214000000_zoho_source_privacy.sql','20270215000000_zoho_payload_retention_fences.sql','20270217010000_zoho_source_lifecycle.sql','20270217011000_zoho_bulk_read.sql','20270217012000_zoho_deleted_scan_cursor.sql','20270221000000_zoho_operator_audit_fixes.sql','20270217030000_zoho_source_quota_key_rotation.sql','20270220000000_zoho_dynamic_source_allocation.sql','20270222000000_zoho_retry_visibility.sql','20270227000000_zoho_job_payload_budget.sql','20270304000000_zoho_job_optional_department.sql','20270305000000_zoho_job_publishing_preflight.sql']){
  if(existsSync(new URL(`supabase/migrations/${migration}`,root)))docker(args,read(`supabase/migrations/${migration}`));
 }
 docker(args,read('supabase/migrations/20270314000000_zoho_scoped_job_review.sql'));
 docker(args,read('supabase/migrations/20270315000000_zoho_job_review_traversal.sql'));
 // Capture the historical effect definition: 20270317 string-patches it and rejects the
 // slice-22 rewrite, so installCurrentImport restores it around the 0317 run.
 const historicalEffect=docker(['psql','-U','postgres','-d',name,'-At','-c',"SELECT pg_get_functiondef('public.zoho_apply_job_operation_effect(jsonb)'::regprocedure);"]).trim();
 // WS3 slices 21-22: rewire preflight/effect to the capacity snapshot + zoho versions store,
 // then drop the stub shadow tables. Publisher fixtures below exercise these current RPCs.
 docker(args,read('supabase/migrations/20261208182122_seat_capacity_snapshot_rewire.sql'));
 docker(args,'DROP TABLE public.subscription_cache; DROP TABLE public.plans_cache;');
 docker(args,read('supabase/migrations/20261208182607_zoho_shadow_projection_retirement.sql'));
 let currentImportInstalled=false;
 function installCurrentImport() {
  if(currentImportInstalled)return; currentImportInstalled=true;
  docker(args,historicalEffect);
  docker(args,read('supabase/migrations/20270316000000_zoho_job_staging_batch_review.sql'));
  docker(args,read('supabase/migrations/20270317000000_zoho_simple_job_import.sql'));
  // Re-apply slice 22 after the 0317 patch (its embedded definition is post-0317 current).
  docker(args,read('supabase/migrations/20261208182607_zoho_shadow_projection_retirement.sql'));
 }
 async function checkCurrentImport() {
  docker(args,read('functions/__tests__/sql/zoho-simple-job-import.sql'));
  console.log('Simple job import SQL assertions passed');
  const fixture=read('functions/__tests__/sql/zoho-simple-job-concurrency.sql').split('-- RUN CONCURRENT OPERATIONS HERE');
  if(fixture.length!==2)throw new Error('Current quota fixture boundary missing');
  docker(args,fixture[0]);
  await currentQuotaRace();
  docker(args,fixture[1]);
  console.log('Current-schema concurrent quota assertions passed');
 }
 async function currentQuotaRace() {
  // Hold the shared publisher row until both independent writers are observed
  // waiting for locks. This proves overlap rather than relying on launch timing.
  const blocker=spawn('docker',['exec','-i',container,...args,'-At']);
  let output='',errorOutput='',signalReady;
  const ready=new Promise(resolve=>{signalReady=resolve;});
  const timer=setTimeout(()=>blocker.kill(),15000);
  const finished=new Promise((resolve,reject)=>{
   blocker.on('error',reject);
   blocker.on('close',code=>{clearTimeout(timer);code===0?resolve():reject(new Error(errorOutput||'Quota lock process failed'));});
  });
  // Observe failures immediately even while the ready marker is awaited.
  finished.catch(()=>{});
  blocker.stdout.on('data',chunk=>{output+=chunk;if(output.includes('CURRENT_QUOTA_LOCK_HELD'))signalReady();});
  blocker.stderr.on('data',chunk=>errorOutput+=chunk);
  blocker.stdin.on('error',()=>{}); // The process exit below remains authoritative.
  blocker.stdin.write("BEGIN; SELECT id FROM public.organizations WHERE id='00000000-0000-0000-0000-000000000001' FOR UPDATE; SELECT 'CURRENT_QUOTA_LOCK_HELD';\n");
  let workers=[],failure;
  try {
   await Promise.race([ready,finished.then(()=>{throw new Error('Quota lock process exited before readiness');})]);
   workers=[1,2].map(n=>new Promise(resolve=>{
    const sql=`BEGIN; SET LOCAL ROLE service_role; SET LOCAL application_name='fixture_current_quota_${n}'; SELECT public.zoho_apply_job_operation(grant_value) FROM public.fixture_simple_concurrent_grants WHERE n=${n}; COMMIT;`;
    const child=spawn('docker',['exec',container,...args,'-At','-c',sql]);
    let stdout='',stderr='';const timeout=setTimeout(()=>child.kill(),15000);
    child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);
    child.on('error',error=>{clearTimeout(timeout);resolve({code:1,stderr:error.message});});
    child.on('close',code=>{clearTimeout(timeout);resolve({code,stdout,stderr});});
   }));
   const deadline=Date.now()+5000;
   let blocked=0;
   while(Date.now()<deadline) {
    blocked=Number(docker(args,"SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND application_name IN ('fixture_current_quota_1','fixture_current_quota_2') AND wait_event_type='Lock';").match(/\n\s*(\d+)\s*\n/)?.[1]);
    if(blocked===2)break;
    await new Promise(resolve=>setTimeout(resolve,25));
   }
   if(blocked!==2)throw new Error('Both current-schema writers were not observed contending for the publisher lock');
  }catch(error){failure=error;}
  finally {
   blocker.stdin.end('COMMIT;\n');
   try{await finished;}catch(error){failure??=error;}
  }
  const results=await Promise.all(workers);
  if(failure)throw failure;
  if(results.some(result=>result.code!==0))throw new Error(JSON.stringify(results));
  const outcomes=results.map(result=>JSON.parse(result.stdout.split('\n').find(line=>line.startsWith('{'))||'null'));
  if(outcomes.filter(result=>result?.state==='completed').length!==1||outcomes.filter(result=>result?.state==='not_applied'&&result.reasonCode==='JOB_REVIEW_REQUIRED').length!==1)
   throw new Error('Current-schema quota race returned unexpected outcomes');
 }
 if(mode==='--simple') {
  docker(args,`ALTER TABLE public.organizations ADD COLUMN name text;
   ALTER TABLE public.tenant_entitlement_overrides ADD COLUMN notes text;
   CREATE UNIQUE INDEX fixture_entitlement_owner_feature ON public.tenant_entitlement_overrides(tenant_id,feature_id);
   INSERT INTO public.organizations(id,name) VALUES('00000000-0000-0000-0000-000000000001','SkillPassport Platform');
   INSERT INTO public.features VALUES('10000000-0000-4000-8000-000000000003','active_job_posts');`);
  for(const migration of ['20270219010000_zoho_console_controls.sql','20270226000000_zoho_discovery_batch_pages.sql','20270228000000_zoho_sync_coordinator.sql','20270301000000_zoho_bulk_capture_coverage.sql','20270302000000_zoho_sync_recovery_fences.sql','20270303000000_zoho_bulk_index_upgrade.sql','20270309000000_zoho_platform_job_ownership.sql','20270310000000_zoho_job_server_write_boundary.sql','20270311000000_zoho_job_staging_deadline.sql']) docker(args,read(`supabase/migrations/${migration}`));
  installCurrentImport();
  await checkCurrentImport();
 } else {
 // Upgrade regression fixtures exercise current RPCs (WS3 slices 21-22 applied above).
 docker(args,read('functions/__tests__/sql/zoho-job-publisher.sql'));
 docker(args,read('functions/__tests__/sql/zoho-job-payload-budget.sql'));
 const race=async n=>new Promise((resolve,reject)=>{
  const child=spawn('docker',['exec',container,...args,'-t','-A','-c',`BEGIN; SET LOCAL ROLE service_role; SELECT public.zoho_apply_job_operation(grant_value) FROM public.fixture_concurrent_job_grants WHERE n=${n}; SELECT pg_sleep(0.1); COMMIT;`]);
  let stderr='';let stdout='';const timer=setTimeout(()=>{child.kill();reject(new Error('Quota race timed out'));},15000);
  child.stdout.on('data',value=>stdout+=value);child.stderr.on('data',value=>stderr+=value);
  child.on('error',error=>{clearTimeout(timer);reject(error);});child.on('close',code=>{clearTimeout(timer);resolve({code,stderr,stdout});});
 });
 const results=await Promise.all([race(1),race(2)]);
 if(results.some(result=>result.code!==0)) throw new Error(JSON.stringify(results));
 const outcomes=results.map(result=>JSON.parse(result.stdout.split('\n').find(line=>line.trim().startsWith('{'))||'null'));
 if(outcomes.filter(result=>result?.state==='completed').length!==1 || outcomes.filter(result=>result?.state==='not_applied'&&result.reviewRequired===true&&result.reasonCode==='JOB_REVIEW_REQUIRED').length!==1) throw new Error(JSON.stringify(outcomes));
 docker(args,`DO $$ BEGIN ASSERT (SELECT count(*)=1 FROM public.opportunities WHERE status='open' AND is_active); ASSERT (SELECT count(*)=3 FROM public.zoho_job_receipts); ASSERT NOT EXISTS(SELECT 1 FROM public.learning_job_notification_work); END $$;`);
 docker(args,read('functions/__tests__/sql/zoho-job-no-effect.sql'));
 docker(args,read('functions/__tests__/sql/zoho-bulk-source-lifecycle.sql'));
 docker(args,read('functions/__tests__/sql/zoho-retry-visibility.sql'));
 for(const migration of ['20270219010000_zoho_console_controls.sql','20270226000000_zoho_discovery_batch_pages.sql','20270228000000_zoho_sync_coordinator.sql','20270301000000_zoho_bulk_capture_coverage.sql']) docker(args,read(`supabase/migrations/${migration}`));
 docker(args,read('functions/__tests__/sql/zoho-sync-coordinator.sql'));
 const syncRace=(table='zoho_sync_race_fixture')=>new Promise((resolve,reject)=>{
  const child=spawn('docker',['exec',container,...args,'-t','-A','-c',`BEGIN; SELECT public.zoho_plan_discovery(connection_id,'Candidates',actor_id,true) FROM public.${table}; SELECT pg_sleep(0.1); COMMIT;`]);
  let out='',err='';const timer=setTimeout(()=>{child.kill();reject(new Error('Sync planner race timed out'));},15000);
  child.stdout.on('data',x=>out+=x);child.stderr.on('data',x=>err+=x);child.on('error',e=>{clearTimeout(timer);reject(e);});
  child.on('close',code=>{clearTimeout(timer);if(code!==0)return reject(new Error(err));try{resolve(JSON.parse(out.split('\n').find(x=>x.startsWith('{'))));}catch(e){reject(e);}});
 });
 const syncPlans=await Promise.all([syncRace(),syncRace()]);
 if(syncPlans[0].runId!==syncPlans[1].runId||syncPlans[0].bulkRunId!==syncPlans[1].bulkRunId)throw new Error('Concurrent planners created duplicate work');
 docker(args,`DO $$ BEGIN ASSERT (SELECT count(*)=1 FROM public.zoho_discovery_runs WHERE connection_id=(SELECT connection_id FROM public.zoho_sync_race_fixture)); ASSERT (SELECT count(*)=1 FROM public.zoho_bulk_read_runs WHERE connection_id=(SELECT connection_id FROM public.zoho_sync_race_fixture)); END $$;`);
 docker(args,read('supabase/migrations/20270302000000_zoho_sync_recovery_fences.sql'));
 docker(args,read('functions/__tests__/sql/zoho-sync-recovery-fences.sql'));
 const repairedPlans=await Promise.all([syncRace('zoho_sync_recovery_race_fixture'),syncRace('zoho_sync_recovery_race_fixture')]);
 if(repairedPlans[0].runId!==repairedPlans[1].runId||repairedPlans[0].bulkRunId!==repairedPlans[1].bulkRunId)throw new Error('Repaired planners created duplicate work');
 docker(args,`DO $$ BEGIN ASSERT (SELECT count(*)=1 FROM public.zoho_discovery_runs WHERE connection_id=(SELECT connection_id FROM public.zoho_sync_recovery_race_fixture)); ASSERT (SELECT count(*)=1 FROM public.zoho_bulk_read_runs WHERE connection_id=(SELECT connection_id FROM public.zoho_sync_recovery_race_fixture)); END $$;`);
 docker(args,read('supabase/migrations/20270303000000_zoho_bulk_index_upgrade.sql'));
 docker(args,read('functions/__tests__/sql/zoho-bulk-index-upgrade.sql'));
 const bootstrap=read('supabase/migrations/20270308010000_zoho_platform_publisher_bootstrap.sql').trim().slice('BEGIN;'.length,-'COMMIT;'.length);
 docker(args,read('functions/__tests__/sql/zoho-platform-job-ownership-setup.sql').replace(
  "INSERT INTO public.organizations(id,name) VALUES('00000000-0000-0000-0000-000000000001','SkillPassport Platform');", bootstrap));
 // Replaying the bootstrap must preserve an existing platform organization.
 docker(args,bootstrap);
 const ownershipMigration=read('supabase/migrations/20270309000000_zoho_platform_job_ownership.sql');
 let blocked=false;
 try{docker(args,ownershipMigration);}catch(error){if(!error.message.includes('Reconcile in-flight'))throw error;blocked=true;}
 if(!blocked)throw new Error('Ownership migration ignored in-flight operations');
 docker(args,`UPDATE public.zoho_approved_operations SET state='queued'; UPDATE public.opportunities SET company_name='Unreviewed change' WHERE id=(SELECT target_id FROM public.fixture_platform_ownership);`);
 blocked=false;
 try{docker(args,ownershipMigration);}catch(error){if(!error.message.includes('changed outside the import'))throw error;blocked=true;}
 if(!blocked)throw new Error('Ownership migration accepted an unreviewed target change');
 docker(args,`UPDATE public.opportunities SET company_name='Fixture Company' WHERE id=(SELECT target_id FROM public.fixture_platform_ownership);`);
 docker(args,ownershipMigration);
 docker(args,read('functions/__tests__/sql/zoho-platform-job-ownership.sql'));
 const ownershipQuery=(sql,onOutput=()=>{})=>new Promise((resolve,reject)=>{
  const child=spawn('docker',['exec',container,...args,'-At','-c',sql]);
  let stdout='',stderr='';const timer=setTimeout(()=>{child.kill();reject(new Error('Ownership race timed out'));},15000);
  child.stdout.on('data',value=>{stdout+=value;onOutput(stdout);});child.stderr.on('data',value=>stderr+=value);
  child.on('error',error=>{clearTimeout(timer);reject(error);});
  child.on('close',code=>{clearTimeout(timer);resolve({code,stdout,stderr});});
 });
 let signalLocked;const locked=new Promise(resolve=>{signalLocked=resolve;});
 const linking=ownershipQuery(`BEGIN;
  INSERT INTO public.zoho_job_links(record_id,target_id,publisher_id,source_revision,source_hash,target_fingerprint)
   SELECT f.race_record_id,j.id,'00000000-0000-0000-0000-000000000001',1,repeat('b',64),public.zoho_job_target_fingerprint(j)
   FROM public.fixture_platform_ownership f JOIN public.opportunities j ON j.id=f.race_target_id;
  SELECT 'OWNER_LINK_LOCKED'; SELECT pg_sleep(0.5); COMMIT;`,out=>{if(out.includes('OWNER_LINK_LOCKED'))signalLocked();});
 await Promise.race([locked,linking.then(()=>{throw new Error('Link transaction exited before locking its target');})]);
 const reparenting=ownershipQuery(`UPDATE public.opportunities SET organization_id='10000000-0000-4000-8000-000000000001'
  WHERE id=(SELECT race_target_id FROM public.fixture_platform_ownership);`);
 const ownershipResults=await Promise.all([linking,reparenting]);
 if(ownershipResults[0].code!==0||ownershipResults[1].code===0||!ownershipResults[1].stderr.includes('must belong to SkillPassport Platform'))
  throw new Error('Concurrent link creation allowed reparenting: '+JSON.stringify(ownershipResults));
 docker(args,`DO $$ BEGIN ASSERT NOT EXISTS(SELECT 1 FROM public.zoho_job_links l JOIN public.opportunities j ON j.id=l.target_id
  WHERE l.publisher_id<>'00000000-0000-0000-0000-000000000001' OR j.organization_id IS DISTINCT FROM l.publisher_id); END $$;`);
 docker(args,`CREATE VIEW public.job_browser_write_fixture AS SELECT id,title FROM public.opportunities;
  GRANT SELECT,INSERT,UPDATE,DELETE ON public.opportunities,public.job_browser_write_fixture TO anon,authenticated;
  GRANT UPDATE(title) ON public.opportunities,public.job_browser_write_fixture TO anon,authenticated;
  GRANT SELECT,INSERT,UPDATE,DELETE ON public.opportunities TO service_role;`);
 docker(args,read('supabase/migrations/20270310000000_zoho_job_server_write_boundary.sql'));
 docker(args,`DO $$ BEGIN
  ASSERT has_table_privilege('anon','public.opportunities','SELECT');
  ASSERT has_table_privilege('authenticated','public.job_browser_write_fixture','SELECT');
  ASSERT has_table_privilege('service_role','public.opportunities','INSERT,UPDATE,DELETE');
  ASSERT NOT has_table_privilege('anon','public.opportunities','INSERT,UPDATE,DELETE');
  ASSERT NOT has_any_column_privilege('authenticated','public.opportunities','INSERT,UPDATE');
  ASSERT NOT has_table_privilege('authenticated','public.job_browser_write_fixture','INSERT,UPDATE,DELETE');
  ASSERT NOT has_any_column_privilege('anon','public.job_browser_write_fixture','INSERT,UPDATE');
 END $$;`);
 docker(args,read('supabase/migrations/20270311000000_zoho_job_staging_deadline.sql'));
 docker(args,`DO $$ DECLARE c uuid;r uuid;claim jsonb;actor uuid:=gen_random_uuid(); BEGIN
  c:=(public.zoho_register_connection('Job deadline fixture','77777777777777777770','in','00000000-0000-0000-0000-000000000001',actor)->>'id')::uuid;
  PERFORM public.zoho_complete_connection(c,'{"version":1,"iv":"AAAAAAAAAAAAAAAA","ciphertext":"AAAAAAAAAAAAAAAAAAAAAAAA"}',actor);
  r:=(public.zoho_start_discovery(c,'Job_Openings',actor)->>'runId')::uuid;
  claim:=public.zoho_claim_discovery_batch(r);
  ASSERT claim->>'claimed'='true' AND claim->'run'->>'page_size'='5';
  PERFORM public.zoho_commit_claimed_discovery(r,(claim->>'lease')::uuid,1,'[]','[]',true);
  claim:=public.zoho_claim_discovery_batch(r);
  ASSERT claim->'run'->>'next_page'='2' AND claim->'run'->>'page_size'='5';
  UPDATE public.zoho_discovery_runs SET page_size=20,next_page=3,lease_token=NULL,lease_expires_at=NULL WHERE id=r;
  claim:=public.zoho_claim_discovery_batch(r);
  ASSERT claim->'run'->>'next_page'='3' AND claim->'run'->>'page_size'='20','Existing page geometry changed';
  PERFORM public.zoho_control_discovery(c,r,'pause','Deadline fixture pause',actor);
  ASSERT public.zoho_claim_discovery_batch(r)->>'claimed'='false';
  ASSERT NOT has_function_privilege('service_role','public.zoho_claim_discovery_batch(uuid)','EXECUTE');
  ASSERT has_function_privilege('zoho_discovery','public.zoho_claim_discovery_batch(uuid)','EXECUTE');
 END $$;`);
 installCurrentImport();
 await checkCurrentImport();
 docker(args,read('functions/__tests__/sql/zoho-operator-audit-fixes.sql'));
 console.log('Existing job publisher assertions passed');
 console.log('Zoho job publisher SQL: approval/receipt/version/Platform-only ownership/quota/no-email/browser-write boundary/deadline paging and cross-connection quota-race assertions passed.');
}
 console.log('Zoho job publisher SQL checks passed');
}finally{if(created)docker(['dropdb','-U','postgres','--force',name]);}
