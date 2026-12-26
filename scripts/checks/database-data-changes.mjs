import { randomUUID } from 'node:crypto';
import { parse } from './database-tools/node_modules/libpg-query/wasm/index.js';

const literal = text => `'${text.replaceAll("'", "''")}'`;
const identifier = /^[a-z_][a-z0-9_]*$/i;
const key = entry => `${entry.table}/${entry.operation}`;

export async function migrationDataPlan(sql, declarations = []) {
  const errors = [];
  if (!Array.isArray(declarations)) return { errors: ['Migration dataChanges must be an array.'], writes: [], declarations: [] };
  const declared = new Map();
  for (const entry of declarations) {
    if (!entry || !/^public\.[a-z_][a-z0-9_]*$/i.test(entry.table ?? '') || !['insert', 'update'].includes(entry.operation) ||
        !Array.isArray(entry.columns) || !entry.columns.length || entry.columns.some(c => typeof c !== 'string' || !identifier.test(c)) ||
        new Set(entry.columns).size !== entry.columns.length || !Number.isSafeInteger(entry.maxRows) || entry.maxRows < 1 ||
        typeof entry.reason !== 'string' || entry.reason.trim().length < 20) {
      errors.push('Each dataChanges entry needs a public table, insert/update operation, explicit columns, positive maxRows, and a meaningful reason.');
      continue;
    }
    if (declared.has(key(entry))) errors.push(`Duplicate incremental data scope: ${key(entry)}.`);
    declared.set(key(entry), { ...entry, used: new Set() });
  }
  let parsed;
  try { parsed = await parse(sql); } catch { return { errors: [...errors, 'Invalid PostgreSQL 17 SQL syntax.'], writes: [], declarations }; }
  const writes = [];
  const inspect = (node, found) => {
    if (!node || typeof node !== 'object') return;
    for (const [type, value] of Object.entries(node)) {
      // Defining a runtime routine is not executing its data operations.
      if (['CreateFunctionStmt', 'RuleStmt'].includes(type)) continue;
      if (['DeleteStmt', 'MergeStmt', 'RefreshMatViewStmt'].includes(type) || type === 'CreateTableAsStmt' && !value.into?.skipData) errors.push('Incremental migrations support declared INSERT and bounded UPDATE; data-copying DDL, DELETE and MERGE need a separate reviewed execution policy.');
      if (['InsertStmt', 'UpdateStmt'].includes(type)) {
        const operation = type === 'InsertStmt' ? 'insert' : 'update';
        const columns = (operation === 'insert' ? value.cols : value.targetList)?.map(c => c.ResTarget?.name) ?? [];
        const table = `${value.relation?.schemaname ?? 'public'}.${value.relation?.relname}`;
        if (!columns.length || columns.some(c => !c)) errors.push(`${table}: incremental writes require explicit column names.`);
        if (operation === 'update' && !value.whereClause) errors.push('Unrestricted UPDATE requires schema-owner review.');
        found.push({ table, operation, columns });
      }
      inspect(value, found);
    }
  };
  for (const [index, item] of parsed.stmts.entries()) {
    const found = []; inspect(item.stmt, found);
    if (found.length && (found.length !== 1 || !item.stmt.InsertStmt && !item.stmt.UpdateStmt)) errors.push('Each incremental statement must end with one INSERT or UPDATE; mutating CTEs cannot hide additional writes.');
    for (const write of found) {
      const entry = declared.get(key(write));
      if (!entry) errors.push(`${write.table}: ${write.operation} needs an explicit dataChanges scope in the migration checksum record.`);
      else for (const column of write.columns) {
        if (!entry.columns.includes(column)) errors.push(`${write.table}.${column}: write is outside the declared dataChanges columns.`);
        entry.used.add(column);
      }
      writes.push({ ...write, index });
    }
  }
  for (const entry of declared.values()) if (entry.columns.some(column => !entry.used.has(column))) errors.push(`${entry.table}: dataChanges includes columns with no corresponding SQL write.`);
  return { errors: [...new Set(errors)], writes, declarations, parsed };
}

// The budget runs in the SAME transaction as SQL and the history insert. A
// failure therefore rolls back schema, data and history, not just the report.
export async function migrationSql(sql, declarations = []) {
  const plan = await migrationDataPlan(sql, declarations);
  if (plan.errors.length) throw new Error(plan.errors.join('\n'));
  const suffix = randomUUID().replaceAll('-', '');
  const budget = `__ci_dml_${suffix}`;
  const delimiter = `$ci_${suffix}$`;
  const bytes = Buffer.from(sql);
  const pieces = declarations.length ? [
    `CREATE TEMP TABLE ${budget}(relation text,operation text,max_rows bigint,affected bigint DEFAULT 0,PRIMARY KEY(relation,operation)) ON COMMIT DROP;`,
    `INSERT INTO ${budget}(relation,operation,max_rows) SELECT "table",operation,"maxRows" FROM jsonb_to_recordset(${literal(JSON.stringify(declarations))}::jsonb) AS p("table" text,operation text,"maxRows" bigint);`,
  ] : [];
  for (const [index, item] of plan.parsed.stmts.entries()) {
    if (item.stmt.TransactionStmt) {
      if (!['TRANS_STMT_BEGIN', 'TRANS_STMT_COMMIT'].includes(item.stmt.TransactionStmt.kind)) throw new Error('Unsupported transaction control.');
      continue;
    }
    const start = item.stmt_location ?? 0;
    const statement = bytes.subarray(start, item.stmt_len ? start + item.stmt_len : undefined).toString('utf8');
    const write = plan.writes.find(w => w.index === index);
    if (!write) { pieces.push(`${statement};`); continue; }
    if (statement.includes(delimiter)) throw new Error('Unexpected migration wrapper delimiter.');
    pieces.push(`DO ${delimiter} DECLARE changed bigint; BEGIN
      EXECUTE ${literal(statement)}; GET DIAGNOSTICS changed=ROW_COUNT;
      UPDATE pg_temp.${budget} SET affected=affected+changed WHERE relation=${literal(write.table)} AND operation=${literal(write.operation)};
      IF EXISTS(SELECT FROM pg_temp.${budget} WHERE affected>max_rows) THEN RAISE EXCEPTION 'Incremental migration exceeded its declared row budget'; END IF;
    END ${delimiter};`);
  }
  return pieces.join('\n');
}

export function beginDataPreservation(db, database, declarations = []) {
  const schema = `__ci_preserve_${randomUUID().replaceAll('-', '')}`;
  try { db.query(database, `SET lock_timeout='5s'; SET statement_timeout='120s';
    CREATE SCHEMA ${schema};
    CREATE TABLE ${schema}.plan AS SELECT format('%I.%I',split_part("table",'.',1),split_part("table",'.',2)) AS relation,operation,columns FROM jsonb_to_recordset(${literal(JSON.stringify(declarations))}::jsonb) AS p("table" text,operation text,columns text[]);
    CREATE TABLE ${schema}.tables(relation text PRIMARY KEY,columns text,allow_inserts boolean);
    CREATE TABLE ${schema}.rows(relation text,fingerprint text,occurrences bigint,PRIMARY KEY(relation,fingerprint));
    DO $$ DECLARE item record; excluded text[]; protected text; BEGIN
      FOR item IN SELECT c.oid,quote_ident(n.nspname)||'.'||quote_ident(c.relname) relation FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' ORDER BY c.relname LOOP
        SELECT coalesce(array_agg(DISTINCT col),ARRAY[]::text[]) INTO excluded FROM ${schema}.plan p CROSS JOIN LATERAL unnest(p.columns) col WHERE p.relation=item.relation AND p.operation='update';
        IF EXISTS(SELECT FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=ANY(i.indkey) WHERE i.indrelid=item.oid AND i.indisprimary AND a.attname=ANY(excluded)) THEN RAISE EXCEPTION 'Incremental data scope cannot change an existing primary key'; END IF;
        SELECT string_agg(format('t.%I',attname),',' ORDER BY attnum) INTO protected FROM pg_attribute WHERE attrelid=item.oid AND attnum>0 AND NOT attisdropped AND NOT attname=ANY(excluded);
        IF protected IS NULL THEN RAISE EXCEPTION 'Incremental data scope must retain original identity columns'; END IF;
        INSERT INTO ${schema}.tables VALUES(item.relation,protected,EXISTS(SELECT FROM ${schema}.plan WHERE relation=item.relation AND operation='insert'));
        EXECUTE format('INSERT INTO ${schema}.rows SELECT $1,h,count(*) FROM (SELECT md5(ROW(%s)::text) h FROM %s t) data GROUP BY h',protected,item.relation) USING item.relation;
      END LOOP;
    END $$;`); }
  catch (error) { db.query(database, `DROP SCHEMA IF EXISTS ${schema} CASCADE;`); throw error; }
  return schema;
}

export function verifyDataPreservation(db, database, schema) {
  if (!/^__ci_preserve_[a-f0-9]{32}$/.test(schema)) throw new Error('Invalid CI snapshot identity.');
  db.query(database, `SET lock_timeout='5s'; SET statement_timeout='120s';
    DO $$ DECLARE item record; violated boolean; BEGIN
      FOR item IN SELECT * FROM ${schema}.tables ORDER BY relation LOOP
        EXECUTE format($query$
          WITH current_rows AS (SELECT md5(ROW(%s)::text) fingerprint,count(*) occurrences FROM %s t GROUP BY 1),
          original_rows AS (SELECT fingerprint,occurrences FROM ${schema}.rows WHERE relation=$1)
          SELECT EXISTS(SELECT FROM original_rows o FULL JOIN current_rows c USING(fingerprint)
            WHERE coalesce(c.occurrences,0)<coalesce(o.occurrences,0) OR (NOT $2 AND c.occurrences IS DISTINCT FROM o.occurrences))
        $query$,item.columns,item.relation) INTO violated USING item.relation,item.allow_inserts;
        IF violated THEN RAISE EXCEPTION 'Migration changed undeclared existing data in %',item.relation; END IF;
      END LOOP;
    END $$;`);
}

export function endDataPreservation(db, database, schema) {
  if (!/^__ci_preserve_[a-f0-9]{32}$/.test(schema)) throw new Error('Invalid CI snapshot identity.');
  db.query(database, `DROP SCHEMA ${schema} CASCADE;`);
}
