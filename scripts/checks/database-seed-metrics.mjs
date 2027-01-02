// Local instrumentation only. Sequence counters survive rollback, so reports can
// describe attempts without logging row values or committing seed-side effects.
export function startSeedMetrics(db, database) {
  db.query(database, `CREATE SCHEMA __ci_seed_metrics;
    CREATE SEQUENCE __ci_seed_metrics.attempts;
    CREATE SEQUENCE __ci_seed_metrics.inserted;
    CREATE SEQUENCE __ci_seed_metrics.updated;
    CREATE SEQUENCE __ci_seed_metrics.upserted;
    CREATE SEQUENCE __ci_seed_metrics.skipped;
    CREATE SEQUENCE __ci_seed_metrics.direct_updates;
    CREATE FUNCTION __ci_seed_metrics.observe() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE attempted bigint; written bigint; upserted bigint; skipped bigint; total_skipped bigint;
    BEGIN
      IF TG_LEVEL='STATEMENT' THEN
        IF TG_WHEN='BEFORE' THEN
          SELECT CASE WHEN is_called THEN last_value ELSE 0 END INTO attempted FROM __ci_seed_metrics.attempts;
          SELECT CASE WHEN is_called THEN last_value ELSE 0 END INTO written FROM __ci_seed_metrics.inserted;
          SELECT CASE WHEN is_called THEN last_value ELSE 0 END INTO upserted FROM __ci_seed_metrics.upserted;
          PERFORM set_config('__ci_seed_metrics.start_attempts',attempted::text,true);
          PERFORM set_config('__ci_seed_metrics.start_inserted',written::text,true);
          PERFORM set_config('__ci_seed_metrics.start_upserted',upserted::text,true);
        ELSE
          SELECT CASE WHEN is_called THEN last_value ELSE 0 END INTO attempted FROM __ci_seed_metrics.attempts;
          SELECT CASE WHEN is_called THEN last_value ELSE 0 END INTO written FROM __ci_seed_metrics.inserted;
          SELECT CASE WHEN is_called THEN last_value ELSE 0 END INTO upserted FROM __ci_seed_metrics.upserted;
          skipped:=attempted-current_setting('__ci_seed_metrics.start_attempts')::bigint-written+current_setting('__ci_seed_metrics.start_inserted')::bigint-upserted+current_setting('__ci_seed_metrics.start_upserted')::bigint;
          IF skipped>0 THEN
            SELECT CASE WHEN is_called THEN last_value ELSE 0 END INTO total_skipped FROM __ci_seed_metrics.skipped;
            PERFORM setval('__ci_seed_metrics.skipped',total_skipped+skipped,true);
          END IF;
        END IF;
        PERFORM set_config('__ci_seed_metrics.inserting', CASE WHEN TG_WHEN='BEFORE' THEN 'true' ELSE 'false' END, true);
      ELSIF TG_WHEN='BEFORE' THEN
        IF TG_OP='INSERT' THEN PERFORM nextval('__ci_seed_metrics.attempts');
        ELSIF current_setting('__ci_seed_metrics.inserting',true) IS DISTINCT FROM 'true' THEN PERFORM nextval('__ci_seed_metrics.direct_updates'); END IF;
      ELSIF TG_OP='INSERT' THEN
        PERFORM nextval('__ci_seed_metrics.inserted');
      ELSE
        PERFORM nextval('__ci_seed_metrics.updated');
        IF current_setting('__ci_seed_metrics.inserting',true)='true' THEN PERFORM nextval('__ci_seed_metrics.upserted'); END IF;
      END IF;
      RETURN NEW;
    END $$;
    DO $$ DECLARE item record; table_name text; BEGIN
      FOR item IN SELECT n.nspname,c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' LOOP
        table_name:=format('%I.%I',item.nspname,item.relname);
        EXECUTE format('CREATE TRIGGER __ci_seed_1 BEFORE INSERT ON %s FOR EACH STATEMENT EXECUTE FUNCTION __ci_seed_metrics.observe()',table_name);
        EXECUTE format('CREATE TRIGGER __ci_seed_2 BEFORE INSERT OR UPDATE ON %s FOR EACH ROW EXECUTE FUNCTION __ci_seed_metrics.observe()',table_name);
        EXECUTE format('CREATE TRIGGER __ci_seed_3 AFTER INSERT OR UPDATE ON %s FOR EACH ROW EXECUTE FUNCTION __ci_seed_metrics.observe()',table_name);
        EXECUTE format('CREATE TRIGGER __ci_seed_4 AFTER INSERT ON %s FOR EACH STATEMENT EXECUTE FUNCTION __ci_seed_metrics.observe()',table_name);
        FOR i IN 1..4 LOOP EXECUTE format('ALTER TABLE %s ENABLE ALWAYS TRIGGER %I',table_name,'__ci_seed_'||i); END LOOP;
      END LOOP;
    END $$;`);
}
export function readSeedMetrics(db, database) {
  const values = JSON.parse(db.query(database, `SELECT json_build_object(
    'attempts',(SELECT CASE WHEN is_called THEN last_value ELSE 0 END FROM __ci_seed_metrics.attempts),
    'inserted',(SELECT CASE WHEN is_called THEN last_value ELSE 0 END FROM __ci_seed_metrics.inserted),
    'updated',(SELECT CASE WHEN is_called THEN last_value ELSE 0 END FROM __ci_seed_metrics.updated),
    'upserted',(SELECT CASE WHEN is_called THEN last_value ELSE 0 END FROM __ci_seed_metrics.upserted),
    'skipped',(SELECT CASE WHEN is_called THEN last_value ELSE 0 END FROM __ci_seed_metrics.skipped),
    'directUpdates',(SELECT CASE WHEN is_called THEN last_value ELSE 0 END FROM __ci_seed_metrics.direct_updates));`));
  return { inserted: values.inserted, updated: values.updated, skipped: values.skipped, attemptedInserts: values.attempts, attemptedDirectUpdates: values.directUpdates };
}
export function stopSeedMetrics(db, database) { db.query(database, 'DROP SCHEMA __ci_seed_metrics CASCADE;'); }
