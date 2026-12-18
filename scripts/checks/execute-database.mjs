// Runs only disposable resources. No remote URL, linked-project flag, or application secrets.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { seedPaths, validateDatabase } from './validate-database.js';

const tools = dirname(fileURLToPath(import.meta.url));
const root = resolve(process.argv[2] || '.');
const base = process.argv[3];
if (!base) throw new Error('Usage: node execute-database.mjs <candidate-root> <trusted-base-ref>');
const git = args => execFileSync('git', args, { cwd:root, encoding:'utf8', maxBuffer:64*1024*1024 });
const run = (command,args,options={}) => {
  const result=spawnSync(command,args,{stdio:options.input === undefined ? 'inherit' : ['pipe','inherit','inherit'],timeout:600000,...options});
  if(result.error || result.status!==0)throw new Error(`${command} failed (${result.status}): ${result.error?.message || ''}`);
};
const id=`sp-validation-${process.pid}-${Date.now()}`;
const staging=mkdtempSync(join(tmpdir(),`${id}-`));
const work=join(staging,'supabase');
const cli=join(tools,'database-tools','node_modules','supabase','dist','supabase.js');
const network=`${id}-isolated`;
const container=`supabase_db_${id}`;
let started=false, networkCreated=false;
const sb=args=>run(process.execPath,[cli,...args,'--workdir',staging,'--network-id',network]);
const psql = sql => run('docker',['exec','-i',container,'psql','-X','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1'],{input:sql});
const mustReject = (sql, label, sqlstate) => {
  const result=spawnSync('docker',['exec','-i',container,'psql','-X','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose'],{input:sql,encoding:'utf8',timeout:30000});
  if(result.error || result.status===0 || !result.stderr?.includes(sqlstate))throw new Error(`Expected PostgreSQL rejection ${sqlstate}: ${label}`);
  console.log(`[PASS] PostgreSQL rejects ${label}`);
};
try {
  const checked=await validateDatabase({root,base});
  if(checked.errors.length)throw new Error(checked.errors.join('\n'));
  mkdirSync(join(work,'migrations'),{recursive:true});
  writeFileSync(join(work,'config.toml'),`project_id = "${id}"
[api]
enabled = false
port = 55421
[db]
port = 55422
shadow_port = 55420
major_version = 17
[db.seed]
enabled = false
[studio]
enabled = false
[auth]
enabled = false
[storage]
enabled = false
[realtime]
enabled = false
[local_smtp]
enabled = false
[edge_runtime]
enabled = false
[analytics]
enabled = false
`);
  // Bootstrap helpers come from the trusted target, not the PR.
  writeFileSync(join(work,'roles.sql'),git(['show',`${base}:supabase/roles.sql`]));
  const paths=git(['ls-tree','-r','--name-only',base,'--','supabase/migrations']).trim().split('\n').filter(Boolean);
  for(const path of paths)writeFileSync(join(work,'migrations',path.split('/').at(-1)),git(['show',`${base}:${path}`]));
  run('docker',['network','create','--internal',network]);networkCreated=true;
  // Images must already be cached before joining the network without egress.
  started=true;
  sb(['start']);
  psql(`DO $$ BEGIN IF current_setting('server_version_num')::int / 10000 <> 17 THEN RAISE EXCEPTION 'PostgreSQL 17 required'; END IF; END $$;`);
  console.log('[PASS] Trusted target baseline and migration chain');
  cpSync(join(root,'supabase','migrations'),join(work,'migrations'),{recursive:true});
  const probe=join(work,'migrations','99990101000000_ci_upgrade_probe.sql');
  writeFileSync(probe,'CREATE TABLE public.database_ci_upgrade_probe(id integer PRIMARY KEY);');
  sb(['migration','up','--local']);
  psql('SELECT id FROM public.database_ci_upgrade_probe LIMIT 0;');
  const history = () => execFileSync('docker',['exec',container,'psql','-X','-U','postgres','-d','postgres','-Atc','SELECT version FROM supabase_migrations.schema_migrations ORDER BY version'],{encoding:'utf8'});
  const before=history();sb(['migration','up','--local']);
  if(before!==history())throw new Error('Migration rerun changed history');
  console.log('[PASS] Target-to-candidate upgrade and no-op migration rerun');
  rmSync(probe);
  sb(['db','reset','--local','--no-seed']);
  console.log('[PASS] Fresh candidate baseline and migration chain');
  psql(`CREATE TABLE public.database_ci_parent(id integer PRIMARY KEY);
    CREATE TABLE public.database_ci_probe(id integer PRIMARY KEY, parent_id integer NOT NULL REFERENCES public.database_ci_parent(id), value text UNIQUE NOT NULL);
    INSERT INTO public.database_ci_parent VALUES(1);
    INSERT INTO public.database_ci_probe VALUES(1,1,'synthetic');`);
  mustReject(`INSERT INTO public.database_ci_probe VALUES(1,1,'other');`,'duplicate primary key','23505');
  mustReject(`INSERT INTO public.database_ci_probe VALUES(2,999,'other');`,'foreign key violation','23503');
  mustReject(`INSERT INTO public.database_ci_probe VALUES(2,1,'synthetic');`,'duplicate unique value','23505');
  mustReject(`INSERT INTO public.database_ci_probe VALUES(2,1,NULL);`,'NOT NULL violation','23502');
  mustReject(`INSERT INTO public.missing_ci_table VALUES(1);`,'missing seed table','42P01');
  mustReject(`INSERT INTO public.database_ci_probe(missing_column) VALUES(1);`,'missing seed column','42703');
  mustReject(`CREAT TABLE broken(id int);`,'invalid SQL','42601');
  const changed=git(['diff','--name-only','--diff-filter=A',base,'--','supabase/seed/dev','supabase/seed/production']).trim().split('\n').filter(Boolean);
  for(const environment of ['dev','production']) {
    // Never replay complete initial snapshots. Only added incremental seeds run.
    // A reset separates environments; no shared databases are used.
    sb(['db','reset','--local','--no-seed']);
    psql(`DO $$ BEGIN IF to_regclass('public.database_ci_environment') IS NOT NULL THEN RAISE EXCEPTION 'Previous environment leaked'; END IF; END $$;
      CREATE TABLE public.database_ci_environment(environment text PRIMARY KEY);
      INSERT INTO public.database_ci_environment VALUES('${environment}');`);
    const fixture=join(tools,'fixtures','database-synthetic.sql');
    if(existsSync(fixture))psql(readFileSync(fixture,'utf8'));
    const files=seedPaths(changed,environment);
    for(const path of files)psql(readFileSync(join(root,path),'utf8'));
    psql(`DO $$ BEGIN IF (SELECT array_agg(environment) FROM public.database_ci_environment) IS DISTINCT FROM ARRAY['${environment}']::text[] THEN RAISE EXCEPTION 'Cross-environment seed execution'; END IF; END $$;`);
    console.log(`[PASS] ${environment}: ${files.length} new incremental seeds (initial snapshots excluded)`);
    psql(`DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_index WHERE NOT indisvalid OR NOT indisready) THEN RAISE EXCEPTION 'Invalid index'; END IF; END $$;`);
  }
  console.log('[PASS] Migration and incremental seed execution complete');
} finally {
  if(started)spawnSync(process.execPath,[cli,'stop','--no-backup','--workdir',staging],{stdio:'inherit',timeout:120000});
  if(networkCreated)spawnSync('docker',['network','rm',network],{stdio:'inherit',timeout:30000});
  rmSync(staging,{recursive:true,force:true});
}
