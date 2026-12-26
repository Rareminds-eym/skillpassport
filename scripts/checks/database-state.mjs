// Checks run only through DisposablePostgres. They inspect, never synchronize or repair.
export function sequenceIssues(db, database) {
  const columns = JSON.parse(db.query(database, `SELECT coalesce(json_agg(row_to_json(c)),'[]') FROM (
    SELECT quote_ident(n.nspname)||'.'||quote_ident(t.relname) AS relation, quote_ident(a.attname) AS col,
      pg_get_serial_sequence(quote_ident(n.nspname)||'.'||quote_ident(t.relname), a.attname) AS seq
    FROM pg_attribute a JOIN pg_class t ON t.oid=a.attrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relkind IN ('r','p') AND a.attnum>0 AND NOT a.attisdropped
      AND pg_get_serial_sequence(quote_ident(n.nspname)||'.'||quote_ident(t.relname), a.attname) IS NOT NULL
  ) c;`));
  const issues = [];
  for (const { relation, col, seq } of columns) {
    // seq is a server-generated qualified, quoted identifier, not user input.
    const issue = db.query(database, `SELECT CASE WHEN s.seqcycle OR
      CASE WHEN s.seqincrement>0 THEN q.last_value + CASE WHEN q.is_called THEN s.seqincrement ELSE 0 END <= coalesce((SELECT max(${col}) FROM ${relation}), q.last_value-1)
      ELSE q.last_value + CASE WHEN q.is_called THEN s.seqincrement ELSE 0 END >= coalesce((SELECT min(${col}) FROM ${relation}), q.last_value+1) END
      THEN 'unsafe' ELSE 'ok' END FROM ${seq} q CROSS JOIN pg_sequence s WHERE s.seqrelid='${seq.replaceAll("'", "''")}'::regclass;`);
    if (issue !== 'ok') issues.push({ relation, column: col, sequence: seq });
  }
  return issues;
}

export function foreignKeyIssues(db, database) {
  // Probe all constraints in one local connection. Each exception block rolls
  // back its probe; successful probes are explicitly removed. No data is changed.
  return JSON.parse(db.query(database, `SET lock_timeout='5s'; SET statement_timeout='120s';
    CREATE TEMP TABLE __ci_fk_results(relation text, "constraint" text, sqlstate text, violations bigint);
    DO $$ DECLARE item record; code text; invalid_count bigint; condition text; BEGIN
      FOR item IN SELECT quote_ident(n.nspname)||'.'||quote_ident(t.relname) AS relation, con.conname AS name,
        regexp_replace(pg_get_constraintdef(con.oid),' NOT VALID$','') AS definition,
        quote_ident(rn.nspname)||'.'||quote_ident(rt.relname) AS referenced, con.confmatchtype AS match_type,
        (SELECT string_agg(format('p.%I IS NOT NULL',a.attname),' AND ' ORDER BY k.ord) FROM unnest(con.conkey) WITH ORDINALITY k(num,ord) JOIN pg_attribute a ON a.attrelid=con.conrelid AND a.attnum=k.num) AS nonnull,
        (SELECT string_agg(format('p.%I IS NULL',a.attname),' AND ' ORDER BY k.ord) FROM unnest(con.conkey) WITH ORDINALITY k(num,ord) JOIN pg_attribute a ON a.attrelid=con.conrelid AND a.attnum=k.num) AS allnull,
        (SELECT string_agg(format('p.%I=r.%I',a.attname,b.attname),' AND ' ORDER BY k.ord) FROM unnest(con.conkey,con.confkey) WITH ORDINALITY k(src,dst,ord) JOIN pg_attribute a ON a.attrelid=con.conrelid AND a.attnum=k.src JOIN pg_attribute b ON b.attrelid=con.confrelid AND b.attnum=k.dst) AS matching
        FROM pg_constraint con JOIN pg_class t ON t.oid=con.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace JOIN pg_class rt ON rt.oid=con.confrelid JOIN pg_namespace rn ON rn.oid=rt.relnamespace
        WHERE con.contype='f' AND n.nspname='public' ORDER BY t.relname,con.conname
      LOOP
        BEGIN
          EXECUTE format('ALTER TABLE %s ADD CONSTRAINT __ci_fk_probe %s NOT VALID',item.relation,item.definition);
          EXECUTE format('ALTER TABLE %s VALIDATE CONSTRAINT __ci_fk_probe',item.relation);
          EXECUTE format('ALTER TABLE %s DROP CONSTRAINT __ci_fk_probe',item.relation);
        EXCEPTION WHEN OTHERS THEN
          GET STACKED DIAGNOSTICS code=RETURNED_SQLSTATE;
          invalid_count:=NULL;
          IF code='23503' THEN
            condition:=CASE WHEN item.match_type='f'
              THEN format('NOT ((%s) OR ((%s) AND EXISTS(SELECT 1 FROM %s r WHERE %s)))',item.allnull,item.nonnull,item.referenced,item.matching)
              ELSE format('(%s) AND NOT EXISTS(SELECT 1 FROM %s r WHERE %s)',item.nonnull,item.referenced,item.matching) END;
            EXECUTE format('SELECT count(*) FROM %s p WHERE %s',item.relation,condition) INTO invalid_count;
          END IF;
          INSERT INTO __ci_fk_results VALUES(item.relation,item.name,code,invalid_count);
        END;
      END LOOP;
    END $$;
    SELECT coalesce(json_agg(row_to_json(r)),'[]') FROM __ci_fk_results r;`));
}
