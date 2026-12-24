import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { parse } from './database-tools/node_modules/libpg-query/wasm/index.js';
import { validateDatabase, sqlComments } from './validate-database.js';
import { checkEncoding } from './validate-sql-encoding.js';
import { verifyIntegrity, seedPlan, gitAt, sha256 } from './database-integrity.mjs';
import { sqlPolicy } from './database-policy.mjs';
import { DisposablePostgres } from './database-container.mjs';
import { sequenceIssues, foreignKeyIssues } from './database-state.mjs';
import { startSeedMetrics, readSeedMetrics, stopSeedMetrics } from './database-seed-metrics.mjs';
import { reviewedErrors } from './database-review-policy.mjs';
import { historicalIssuesAllowed } from './database-historical-policy.mjs';
import { migrationDataPlan, migrationSql, beginDataPreservation, verifyDataPreservation, endDataPreservation } from './database-data-changes.mjs';

export async function atomicSql(sql) {
  const parsed = await parse(sql);
  const pieces = [];
  const bytes = Buffer.from(sql);
  for (const item of parsed.stmts) {
    if (item.stmt.TransactionStmt) {
      if (!['TRANS_STMT_BEGIN', 'TRANS_STMT_COMMIT'].includes(item.stmt.TransactionStmt.kind)) throw new Error('Unsupported transaction control.');
      continue;
    }
    const start = item.stmt_location ?? 0;
    // PostgreSQL locations are UTF-8 BYTE offsets, not JavaScript string offsets.
    pieces.push(bytes.subarray(start, item.stmt_len ? start + item.stmt_len : undefined).toString('utf8') + ';');
  }
  return pieces.join('\n');
}

export async function staticChecks(root, base, { bootstrap = false, mode = 'all' } = {}) {
  const integrity = verifyIntegrity(root, base, { requireTrusted: !bootstrap });
  if (integrity.errors.length) return { ...integrity, added: [], errors: integrity.errors };
  const errors = [...integrity.errors, ...validateDatabase({ root, base, exactBase: true, allowDataMigrations: true }).errors, ...checkEncoding(root).errors.map(e => `${e.split(':')[0]}: encoding check failed (content suppressed).`)];
  for (const env of ['dev', 'production']) {
    try { seedPlan(integrity.manifest, env); } catch (error) { errors.push(`${env}: ${error.message}`); }
  }
  const added = integrity.paths.filter(p => !integrity.basePaths.includes(p));
  for (const path of added) {
    if (mode === 'migration' && !path.startsWith('supabase/migrations/') || mode === 'seed' && !path.startsWith('supabase/seed/')) continue;
    let sql;
    try { sql = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(join(root, path))); }
    catch { errors.push(`${path}: invalid UTF-8.`); continue; }
    const policy = JSON.parse(readFileSync(new URL('../../database-ci/reviewed-exceptions.json', import.meta.url), 'utf8'));
    const findings = await sqlPolicy(sql, { seed: path.startsWith('supabase/seed/') });
    for (const message of reviewedErrors(path, readFileSync(join(root, path)), findings, policy)) errors.push(`${path}: ${message}`);
    if (path.startsWith('supabase/migrations/')) for (const message of (await migrationDataPlan(sql, integrity.manifest.files[path].dataChanges)).errors) errors.push(`${path}: ${message}`);
  }
  return { ...integrity, added, errors };
}

export function squawkSql(sql, path) {
  const binary = fileURLToPath(new URL('./database-tools/node_modules/squawk-cli/js/bin/squawk', import.meta.url));
  const version = execFileSync(process.execPath, [binary, '--version'], { encoding: 'utf8' }).trim();
  if (version !== 'squawk 2.75.0') throw new Error('Unexpected Squawk version.');
  if (sqlComments(sql).some(comment => /\bsquawk(?:\s*:|-ignore(?:-file)?\b|-disable-assume-in-transaction\b)/i.test(comment))) throw new Error(`${path}: inline Squawk suppression needs a reviewed trusted policy.`);
  const config = fileURLToPath(new URL('../../.squawk.toml', import.meta.url));
  execFileSync(process.execPath, [binary, '--config', config, '--stdin-filepath', path], { input: `SET LOCAL lock_timeout = '5s';\nSET LOCAL statement_timeout = '120s';\n${sql}`, stdio: ['pipe', 'pipe', 'pipe'] });
}

export function squawk(root, paths) {
  // New migration selection is identical locally and in CI. Historical files
  // are excluded by trusted Git history, never by a broad configuration glob.
  for (const path of paths.filter(p => p.startsWith('supabase/migrations/'))) {
    squawkSql(readFileSync(join(root, path), 'utf8'), path);
  }
}

export async function migrate(db, database, root, paths, trustedPaths = [], policies = {}) {
  const applied = db.query(database, 'SELECT version FROM supabase_migrations.schema_migrations ORDER BY version;').split('\n').filter(Boolean);
  const expected = paths.map(p => p.split('/').at(-1).split('_')[0]);
  if (applied.some((version, index) => version !== expected[index])) throw new Error('Migration history is not a complete ordered prefix.');
  let executed = 0;
  for (const path of paths.slice(applied.length)) {
    const version = path.split('/').at(-1).split('_')[0];
    // Historical SQL is immutable and retains its original execution semantics.
    // New files get a single runner-owned transaction containing the history insert.
    if (trustedPaths.includes(path)) {
      db.file(database, join(root, path));
      db.query(database, `INSERT INTO supabase_migrations.schema_migrations(version) VALUES ('${version}');`);
    } else {
      const sql = await migrationSql(readFileSync(join(root, path), 'utf8'), policies[path]?.dataChanges);
      db.sql(database, `${sql}\nINSERT INTO supabase_migrations.schema_migrations(version) VALUES ('${version}');`);
    }
    executed++;
  }
  const actual = db.query(database, 'SELECT version FROM supabase_migrations.schema_migrations ORDER BY version;').split('\n').filter(Boolean);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error('Incomplete migration chain.');
  return executed;
}

export async function execution(root, base, result, report) {
  const db = new DisposablePostgres();
  try {
    await db.start();
    const migrations = result.paths.filter(p => p.startsWith('supabase/migrations/')).sort();
    db.create('ci_fresh');
    await migrate(db, 'ci_fresh', root, migrations, result.basePaths, result.manifest.files);
    if (await migrate(db, 'ci_fresh', root, migrations, result.basePaths, result.manifest.files) !== 0) throw new Error('Migration rerun was not a no-op.');
    if (db.query('ci_fresh', 'SELECT count(*) FROM pg_index WHERE NOT indisvalid OR NOT indisready;') !== '0' || foreignKeyIssues(db, 'ci_fresh').length || sequenceIssues(db, 'ci_fresh').length) throw new Error('Fresh migration chain has an invalid index, foreign key or sequence.');
    report.fresh = 'PASS';
    console.log('Fresh migration chain and engine rerun: PASS');
    // Target SQL must come from the target commit, not candidate copies.
    // Integrity verification above already proves byte identity for every target path.
    const failures = [];
    for (const environment of ['dev', 'production']) {
      try {
      const database = `ci_${environment}`;
      console.log(`Testing isolated ${environment} snapshot and upgrade.`);
      db.create(database);
      const historical = migrations.filter(p => result.basePaths.includes(p));
      await migrate(db, database, root, historical, result.basePaths, result.manifest.files);
      const plan = seedPlan(result.manifest, environment);
      for (const path of plan.filter(p => result.basePaths.includes(p))) await executeSeed(db, database, root, path, result, report);
      const beforeFK = foreignKeyIssues(db, database);
      const beforeSequences = sequenceIssues(db, database);
      report[`${environment}HistoricalIssues`] = { foreignKeys: beforeFK, sequences: beforeSequences };
      // Historical exceptions must be explicitly reviewed; never silently accept or fix them.
      const historicalPolicy = JSON.parse(readFileSync(new URL('../../database-ci/historical-exceptions.json', import.meta.url), 'utf8'));
      if (!historicalIssuesAllowed(environment, result.manifest, { foreignKeys: beforeFK, sequences: beforeSequences }, historicalPolicy)) throw new Error(`${environment}: unapproved historical seed integrity violations.`);
      const changes = migrations.filter(path => !result.basePaths.includes(path)).flatMap(path => result.manifest.files[path].dataChanges ?? []);
      const snapshot = beginDataPreservation(db, database, changes);
      try {
        await migrate(db, database, root, migrations, result.basePaths, result.manifest.files);
        verifyDataPreservation(db, database, snapshot);
      } finally { endDataPreservation(db, database, snapshot); }
      for (const path of plan.filter(p => !result.basePaths.includes(p))) await executeSeed(db, database, root, path, result, report);
      if (await migrate(db, database, root, migrations, result.basePaths, result.manifest.files) !== 0) throw new Error('Upgrade migration rerun was not a no-op.');
      if (db.query(database, 'SELECT count(*) FROM pg_index WHERE NOT indisvalid OR NOT indisready;') !== '0') throw new Error('Invalid or unfinished index.');
      if (JSON.stringify(foreignKeyIssues(db, database)) !== JSON.stringify(beforeFK) || JSON.stringify(sequenceIssues(db, database)) !== JSON.stringify(beforeSequences)) throw new Error('New foreign key or sequence integrity violation.');
      report[environment] = 'PASS';
      console.log(`${environment} snapshot and upgrade: PASS`);
      } catch (error) {
        report[environment] = 'FAIL';
        report[`${environment}Error`] = { message: error.message, sqlstate: error.sqlstate, line: error.location, object: error.object };
        failures.push(`${environment}: ${error.message}`);
        console.log(`${environment} snapshot and upgrade: FAIL (${error.sqlstate ?? 'integrity'}${error.object ? ', ' + error.object : ''})`);
      }
    }
    if (failures.length) throw new Error(failures.join('\n'));
  } finally { db.close(); }
}

export async function executeSeed(db, database, root, path, result, report) {
  const entry = result.manifest.files[path];
  console.log(`Seed: ${path}`);
  if (!path.startsWith(`supabase/seed/${database.slice(3)}/`)) throw new Error('Cross-environment execution refused.');
  const record = { path, inserted: null, updated: null, skipped: null, failed: 0, affected: 0, status: 'FAIL' };
  report.seeds.push(record);
  startSeedMetrics(db, database);
  try {
    const output = result.basePaths.includes(path) ? db.file(database, join(root, path)) : db.sql(database, await atomicSql(readFileSync(join(root, path), 'utf8')));
    record.affected = [...output.matchAll(/^INSERT 0 (\d+)$/gm)].reduce((sum, m) => sum + Number(m[1]), 0);
    Object.assign(record, readSeedMetrics(db, database));
    if (entry.rerun === 'repeatable') {
      const before = publicDataHash(db, database);
      db.sql(database, await atomicSql(readFileSync(join(root, path), 'utf8')));
      if (publicDataHash(db, database) !== before) throw new Error('Repeatable seed changed existing data on rerun.');
    }
    record.status = 'PASS';
  } catch (error) {
    const metrics = readSeedMetrics(db, database);
    record.inserted = 0; record.updated = 0; record.skipped = metrics.skipped;
    record.failed = metrics.attemptedInserts + metrics.attemptedDirectUpdates - metrics.skipped;
    record.failureCounting = 'Rows observed before transaction failure, including writes rolled back; rows not reached are not counted.';
    record.status = 'FAIL'; record.sqlstate = error.sqlstate; record.line = error.location; record.object = error.object; throw error;
  } finally { stopSeedMetrics(db, database); }
}

export function publicDataHash(db, database) {
  return sha256(JSON.stringify(captureData(db, database)));
}

export function captureData(db, database, original) {
  const source = original
    ? `SELECT relation,columns FROM jsonb_to_recordset('${JSON.stringify(original).replaceAll("'", "''")}'::jsonb) AS x(relation text,columns text,hash text)`
    : `SELECT quote_ident(n.nspname)||'.'||quote_ident(c.relname) AS relation, string_agg(quote_ident(a.attname),',' ORDER BY a.attnum) AS columns
       FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
       WHERE n.nspname='public' AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped GROUP BY n.nspname,c.relname`;
  return JSON.parse(db.query(database, `SET lock_timeout='5s'; SET statement_timeout='120s';
    CREATE TEMP TABLE __ci_data_columns AS ${source};
    CREATE TEMP TABLE __ci_data_hashes(relation text,columns text,hash text);
    DO $$ DECLARE item record; fingerprint text; BEGIN
      FOR item IN SELECT * FROM __ci_data_columns ORDER BY relation LOOP
        EXECUTE format($query$SELECT md5(coalesce(string_agg(h,'' ORDER BY h),'')) FROM (SELECT md5(ROW(%s)::text) h FROM %s) records$query$,item.columns,item.relation) INTO fingerprint;
        INSERT INTO __ci_data_hashes VALUES(item.relation,item.columns,fingerprint);
      END LOOP;
    END $$;
    SELECT coalesce(json_agg(row_to_json(h) ORDER BY relation),'[]') FROM __ci_data_hashes h;`));
}

async function main() {
  const [mode, candidate, base] = process.argv.slice(2);
  if (!['migration', 'seed', 'squawk', 'execution'].includes(mode) || !candidate || !/^[a-f0-9]{40}$/.test(base ?? '')) throw new Error('Usage: database-ci.mjs migration|seed|squawk|execution <candidate-root> <target-sha>');
  const root = resolve(candidate);
  const report = { mode, base, candidate: gitAt(root)(['rev-parse', 'HEAD']).toString().trim(), status: 'FAIL', seeds: [] };
  try {
    const result = await staticChecks(root, base, { mode });
    if (result.errors.length) throw new Error(result.errors.join('\n'));
    if (mode === 'squawk') squawk(root, result.added);
    if (mode === 'execution') await execution(root, base, result, report);
    report.status = 'PASS';
  } catch (error) { report.error = error.message.includes('Command failed:') ? 'Pinned validator returned failure; source output suppressed.' : error.message; process.exitCode = 1; }
  finally { writeFileSync(`database-${mode}-report.json`, JSON.stringify(report, null, 2) + '\n'); console.log(`${mode}: ${report.status}${report.error ? '\n' + report.error : ''}`); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => { console.error(error.message); process.exitCode = 1; });
