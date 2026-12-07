// Applies only the declared migration to a disposable local fixture database.
// Running this script requires the user's specific local migration approval.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const migration = '20270411000000_curricular_attendance_atomic.sql';
const container = process.argv[2];
assert.match(container || '', /^[a-zA-Z0-9_-]+$/, 'Specify the approved local Postgres fixture container');
const database = `curricular_attendance_test_${process.pid}`;
const project = mkdtempSync(join(tmpdir(), 'curricular-attendance-'));
let created = false;
function run(command, args, input) {
  const result = spawnSync(command, args, { input, cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 1024 * 1024 });
  // Never print connection strings or Docker environment values.
  if (result.error || result.status !== 0) throw new Error(`${command} failed during isolated attendance verification`);
  return result.stdout;
}
function sql(statement) {
  return run('docker', ['exec', '-i', container, 'psql', '-X', '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1'], statement);
}
function concurrentSave(topic, status) {
  const statement = `BEGIN; SET LOCAL ROLE service_role;
    SELECT public.save_club_attendance(
      '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001',
      '2099-02-01', '${topic}', 'admin', '10000000-0000-4000-8000-000000000001',
      '[{"learner_email":"own@example.test","status":"${status}"}]');
    SELECT pg_sleep(0.1); COMMIT;`;
  return new Promise((resolve, reject) => {
    const child = spawn('docker', ['exec', '-i', container, 'psql', '-X', '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1']);
    const timer = setTimeout(() => { child.kill(); reject(new Error('Attendance race timed out')); }, 15000);
    child.stdout.resume(); child.stderr.resume(); child.stdin.end(statement);
    child.on('error', () => { clearTimeout(timer); reject(new Error('Attendance race process failed')); });
    child.on('close', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error('Concurrent attendance save failed')); });
  });
}
try {
  const inspected = JSON.parse(run('docker', ['inspect', container]));
  const info = inspected[0];
  assert.equal(info.State.Running, true, 'Approved fixture container must be running');
  const mapping = info.NetworkSettings.Ports['5432/tcp'];
  const local = mapping?.find(binding => ['127.0.0.1', '0.0.0.0'].includes(binding.HostIp));
  assert.ok(local && /^\d+$/.test(local.HostPort), 'Require a local Postgres port');
  const passwordEntry = info.Config.Env.find(entry => entry.startsWith('POSTGRES_PASSWORD='));
  assert.ok(passwordEntry, 'Require the existing container database credential');
  const dbUrl = new URL(`postgresql://127.0.0.1:${local.HostPort}/${database}`);
  dbUrl.username = 'postgres'; dbUrl.password = passwordEntry.slice('POSTGRES_PASSWORD='.length);

  run('docker', ['exec', container, 'createdb', '-U', 'postgres', '--template=template0', database]);
  created = true;
  // Fixture preparation is not an alternate migration applicator: only the CLI
  // below installs the actual function. These are isolated baseline test tables.
  const baseline = readFileSync(join(root, 'supabase/migrations/20260526000000_schema.sql'), 'utf8');
  const tables = ['clubs', 'club_memberships', 'club_attendance', 'club_attendance_records'];
  const definitions = tables.map(table => {
    const match = baseline.match(new RegExp(`CREATE TABLE IF NOT EXISTS "public"\\."${table}" \\([\\s\\S]*?\\n\\);`));
    assert.ok(match, `Actual ${table} definition is required`);
    return match[0];
  });
  const constraints = [...baseline.matchAll(/ALTER TABLE ONLY "public"\."([a-z_]+)"\s+ADD CONSTRAINT[^;]+;/g)]
    .filter(match => tables.includes(match[1])).map(match => match[0]);
  assert.ok(constraints.some(value => value.includes('unique_club_session')));
  assert.ok(constraints.some(value => value.includes('unique_learner_session')));
  sql(`CREATE TABLE public.organizations(id uuid PRIMARY KEY);
    CREATE TABLE public.school_educators(id uuid PRIMARY KEY, school_id uuid REFERENCES public.organizations(id), account_status text);
    CREATE TABLE public.learners(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE NOT NULL,
      school_id uuid REFERENCES public.organizations(id), is_deleted boolean NOT NULL DEFAULT false);
    ${definitions.join('\n')}
    ${constraints.join('\n')}
    GRANT USAGE ON SCHEMA public TO service_role;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO service_role;`);

  mkdirSync(join(project, 'supabase/migrations'), { recursive: true });
  writeFileSync(join(project, 'supabase/config.toml'), 'project_id = "curricular-attendance-fixture"\n');
  const source = join(root, 'supabase/migrations', migration);
  const copied = join(project, 'supabase/migrations', migration);
  copyFileSync(source, copied);
  assert.deepEqual(readFileSync(copied), readFileSync(source));
  const pending = sql('SELECT count(*) FROM pg_proc WHERE proname = \'save_club_attendance\';');
  assert.match(pending, /\b0\b/, 'Fixture must not already have the operation');
  run('npx', ['--no-install', 'supabase', 'migration', 'up', '--db-url', dbUrl.toString(), '--workdir', project]);
  sql(readFileSync(join(root, 'functions/__tests__/sql/curricular-attendance.sql'), 'utf8'));
  await Promise.all([concurrentSave('Race A', 'present'), concurrentSave('Race B', 'absent')]);
  sql(`DO $$ BEGIN
    ASSERT (SELECT count(*) FROM public.club_attendance WHERE session_date='2099-02-01') = 1;
    ASSERT (SELECT count(*) FROM public.club_attendance_records AS r JOIN public.club_attendance AS a
      USING(attendance_id) WHERE a.session_date='2099-02-01') = 1;
    ASSERT EXISTS(SELECT 1 FROM public.club_attendance_records AS r JOIN public.club_attendance AS a
      USING(attendance_id) WHERE a.session_date='2099-02-01'
      AND ((a.session_topic='Race A' AND r.status='present') OR (a.session_topic='Race B' AND r.status='absent')));
    ASSERT NOT EXISTS(SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace AND relrowsecurity);
  END; $$;`);
  console.log('CURRICULAR_ATTENDANCE_SQL_VERIFIED');
} finally {
  try { if (created) run('docker', ['exec', container, 'dropdb', '-U', 'postgres', database]); }
  finally { rmSync(project, { recursive: true, force: true }); }
}
