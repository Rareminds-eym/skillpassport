import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const PG_IMAGE = 'public.ecr.aws/supabase/postgres@sha256:80d7b27c3e8d77cfa7226eee9508671796da214781ff15a35b3670d7ad5ee453';

// Only docker exec into a container created here. No connection URLs, host ports,
// external networks, existing containers, volumes, or remote DB environment variables.
export class DisposablePostgres {
  constructor() { this.name = `sp-database-ci-${randomUUID()}`; this.started = false; }
  docker(args, options = {}) {
    const result = spawnSync('docker', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 240000, ...options });
    if (result.error || result.status !== 0) {
      const error = new Error(`Disposable PostgreSQL command failed (${args[0]}); SQL and row values suppressed.`);
      // SQLSTATE is safe for reporting, SQL text/DETAIL may contain sensitive rows.
      error.sqlstate = result.stderr?.match(/ERROR:\s+([A-Z0-9]{5}):/)?.[1];
      error.location = result.stderr?.match(/ci-input\.sql:(\d+):/)?.[1];
      error.object = result.stderr?.match(/(?:relation|function|column|schema) "[a-zA-Z0-9_. ]+" does not exist/)?.[0];
      throw error;
    }
    return result.stdout.trim();
  }
  async start() {
    this.docker(['run', '--detach', '--name', this.name, '--network', 'none', '--env', 'POSTGRES_PASSWORD=disposable-ci-only', PG_IMAGE]);
    this.started = true;
    // Image initialization restarts postgres once. Require two successful probes.
    let ready = 0;
    for (let i = 0; i < 90; i++) {
      // The image's temporary init server listens on sockets only. Do not
      // mistake it for the final server just because SELECT 1 succeeds.
      try { if (this.query('postgres', 'SHOW listen_addresses;') === '*') ready++; else ready = 0; } catch { ready = 0; }
      if (ready >= 3) {
        if (this.query('postgres', 'SHOW server_version_num;').slice(0, 2) !== '17') throw new Error('PostgreSQL 17 required.');
        // pg_cron may only be installed in cron.database_name (postgres). Install
        // it before cloning the pristine platform template into test databases.
        this.query('postgres', 'CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;');
        // Supabase CLI/Docker installs this webhook audit table separately from
        // the postgres image. The immutable DEV dump restores its sequence.
        // Definition: supabase/supabase docker/volumes/db/webhooks.sql, hooks table.
        this.adminQuery('postgres', `CREATE SCHEMA IF NOT EXISTS supabase_functions AUTHORIZATION supabase_admin;
          CREATE TABLE IF NOT EXISTS supabase_functions.hooks (
            id bigserial PRIMARY KEY, hook_table_id integer NOT NULL, hook_name text NOT NULL,
            created_at timestamptz NOT NULL DEFAULT now(), request_id bigint);
          GRANT USAGE ON SCHEMA supabase_functions TO postgres;
          GRANT ALL ON supabase_functions.hooks TO postgres;
          GRANT ALL ON SEQUENCE supabase_functions.hooks_id_seq TO postgres;`);
        // Freeze only this container's pristine platform template. Background
        // cron/net sessions otherwise prevent CREATE DATABASE ... TEMPLATE.
        this.query('template1', 'ALTER DATABASE postgres ALLOW_CONNECTIONS false;');
        this.docker(['exec', '-i', this.name, 'psql', '-X', '-U', 'supabase_admin', '-d', 'template1', '-v', 'ON_ERROR_STOP=1', '-Atq'], { input: "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='postgres';" });
        return this;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    throw new Error('Disposable PostgreSQL did not become ready.');
  }
  query(database, sql) {
    return this.docker(['exec', '-i', this.name, 'psql', '-X', '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', '-Atq'], { input: sql });
  }
  adminQuery(database, sql) {
    return this.docker(['exec', '-i', this.name, 'psql', '-X', '-U', 'supabase_admin', '-d', database, '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', '-Atq'], { input: sql });
  }
  file(database, path, { atomic = true, bounded = true } = {}) {
    this.docker(['cp', path, `${this.name}:/tmp/ci-input.sql`]);
    return this.docker(['exec', this.name, 'env', ...(bounded ? ['PGOPTIONS=-c lock_timeout=5s -c statement_timeout=120s'] : []), 'psql', '-X', '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', ...(atomic ? ['-1'] : []), '-f', '/tmp/ci-input.sql']);
  }
  sql(database, sql, options) {
    const dir = mkdtempSync(join(tmpdir(), 'sp-db-ci-'));
    try { const path = join(dir, 'input.sql'); writeFileSync(path, sql); return this.file(database, path, options); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  }
  create(database) {
    if (!/^[a-z][a-z0-9_]+$/.test(database)) throw new Error('Invalid disposable database name.');
    // The Supabase image initializes platform schemas in postgres, not template1.
    // Connect to template1 so the source database has no session from this runner.
    this.adminQuery('template1', `CREATE DATABASE ${database} OWNER postgres TEMPLATE postgres;`);
    this.adminQuery(database, `CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT nullif(coalesce(nullif(current_setting('request.jwt.claim.sub',true),''), nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub'),'')::uuid $$;
      CREATE SCHEMA IF NOT EXISTS supabase_migrations;
      CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations(version text PRIMARY KEY, statements text[], name text);
      ALTER SCHEMA supabase_migrations OWNER TO postgres;
      ALTER TABLE supabase_migrations.schema_migrations OWNER TO postgres;`);
  }
  close() { if (this.started) { this.docker(['rm', '--force', this.name]); this.started = false; } }
}
