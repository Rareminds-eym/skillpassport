import { parse } from './database-tools/node_modules/libpg-query/wasm/index.js';

const INTERNAL = new Set(['auth', 'storage', 'realtime', 'vault', 'extensions', 'supabase_migrations', 'supabase_functions', 'pg_catalog', 'information_schema']);
const BLOCKED = new Set(['DropdbStmt', 'CreatedbStmt', 'DropRoleStmt', 'CreateRoleStmt', 'AlterRoleStmt', 'AlterRoleSetStmt', 'AlterSystemStmt', 'TruncateStmt', 'CopyStmt', 'GrantRoleStmt', 'GrantStmt', 'DoStmt', 'CallStmt', 'LoadStmt', 'CreateSubscriptionStmt', 'AlterSubscriptionStmt', 'DropSubscriptionStmt', 'CreateEventTrigStmt', 'CreateForeignServerStmt', 'CreateUserMappingStmt', 'AlterDefaultPrivilegesStmt']);
const NON_TRANSACTIONAL = new Set(['VacuumStmt', 'ReindexStmt', 'CheckPointStmt', 'AlterDatabaseStmt', 'AlterDatabaseSetStmt', 'AlterTableSpaceOptionsStmt', 'CreateTableSpaceStmt', 'DropTableSpaceStmt', 'DiscardStmt']);
const SEED_ALLOWED = new Set(['InsertStmt', 'SelectStmt', 'UpdateStmt', 'TransactionStmt']);
export const DEFAULT_TIMEOUTS = { lock_timeout: 5000, statement_timeout: 120000 };
function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  for (const [key, value] of Object.entries(node)) { visit(key, value); walk(value, visit); }
}
export function timeoutMs(value) {
  const match = String(value).match(/^(\d+(?:\.\d+)?)\s*(ms|s|min)?$/);
  return match ? Number(match[1]) * ({ ms: 1, s: 1000, min: 60000 }[match[2] ?? 'ms']) : NaN;
}

// Parse PostgreSQL 17 ASTs rather than matching SQL text as if strings were commands.
// Opaque executable blocks require a separate reviewed policy; they are not silently trusted.
export async function sqlPolicy(sql, { seed = false, depth = 0 } = {}) {
  const errors = new Set();
  let parsed;
  try { parsed = await parse(sql); } catch { return ['Invalid PostgreSQL 17 SQL syntax.']; }
  if (!parsed.stmts.length) errors.add('Empty SQL file.');
  for (const item of parsed.stmts) {
    const [type, value] = Object.entries(item.stmt)[0];
    if (BLOCKED.has(type)) errors.add(`Forbidden operation: ${type}.`);
    if (NON_TRANSACTIONAL.has(type) || value.concurrent || value.concurrently) errors.add(`Not compatible with atomic transaction execution: ${type}.`);
    if (seed && !SEED_ALLOWED.has(type)) errors.add(`Seed schema or session operation forbidden: ${type}.`);
    if (type === 'TransactionStmt' && !['TRANS_STMT_BEGIN', 'TRANS_STMT_COMMIT'].includes(value.kind)) errors.add('Transaction control cannot escape the atomic runner.');
    if (type === 'AlterSeqStmt' || type === 'CreateSeqStmt' && value.options?.some(o => o.DefElem?.defname === 'cycle')) errors.add('Sequence changes require explicit schema-owner policy.');
    if (type === 'CreateSchemaStmt' && INTERNAL.has(value.schemaname)) errors.add('Internal Supabase/PostgreSQL schemas are protected.');
    if (type === 'UpdateStmt' && !value.whereClause) errors.add('Unrestricted UPDATE requires schema-owner review.');
    if (type === 'DeleteStmt') errors.add('DELETE requires schema-owner review.');
    if (type === 'DropStmt' || type === 'AlterTableStmt' && value.cmds?.some(c => /Drop|AlterColumnType|DisableTrig|SetIdentity/.test(c.AlterTableCmd?.subtype))) errors.add('Destructive schema change requires schema-owner review.');
    if (type === 'AlterTableStmt' && value.cmds?.some(c => ['AT_DisableRowSecurity', 'AT_NoForceRowSecurity'].includes(c.AlterTableCmd?.subtype))) errors.add('Weakening row security requires schema-owner review.');
    if (type === 'AlterFunctionStmt' && value.actions?.some(a => a.DefElem?.defname === 'security' && a.DefElem?.arg?.Boolean?.boolval)) errors.add('SECURITY DEFINER alterations require schema-owner review.');
    if (type === 'VariableSetStmt') {
      const name = value.name;
      const limit = DEFAULT_TIMEOUTS[name];
      const arg = value.args?.[0]?.A_Const;
      const ms = timeoutMs(arg?.sval?.sval ?? arg?.ival?.ival);
      if (!limit || !(ms > 0 && ms <= limit)) errors.add('Session settings may only tighten lock_timeout (5s) or statement_timeout (120s).');
    }
    const bodies = [];
    walk(item.stmt, (key, node) => {
      if (BLOCKED.has(key)) errors.add(`Forbidden operation: ${key}.`);
      if (NON_TRANSACTIONAL.has(key)) errors.add(`Not compatible with atomic transaction execution: ${key}.`);
      if (seed && key === 'DeleteStmt') errors.add('Seed schema or session operation forbidden: DeleteStmt.');
      if (key === 'UpdateStmt' && !node.whereClause) errors.add('Unrestricted UPDATE requires schema-owner review.');
      if (key === 'RangeVar' && (INTERNAL.has(node.schemaname) || /^(pg_|supabase_)/.test(node.schemaname ?? ''))) errors.add('Internal Supabase/PostgreSQL objects are protected.');
      if (key === 'schemaname' && INTERNAL.has(node)) errors.add('Internal Supabase/PostgreSQL schemas are protected.');
      if (key === 'newschema' && INTERNAL.has(node)) errors.add('Internal Supabase/PostgreSQL schemas are protected.');
      if (key === 'RenameStmt' && node.renameType === 'OBJECT_SCHEMA' && (INTERNAL.has(node.subname) || INTERNAL.has(node.newname))) errors.add('Internal Supabase/PostgreSQL schemas are protected.');
      if (key === 'ObjectWithArgs' && INTERNAL.has(node.objname?.[0]?.String?.sval)) errors.add('Internal Supabase/PostgreSQL functions are protected.');
      if (key === 'DropStmt' && node.removeType === 'OBJECT_SCHEMA') errors.add('DROP SCHEMA is forbidden.');
      if (key === 'FuncCall') {
        const names = node.funcname?.map(n => n.String?.sval) ?? [];
        const name = names.at(-1)?.toLowerCase();
        if (!seed && depth === 0 && type === 'SelectStmt' && !['current_setting', 'version', 'current_database', 'to_regclass', 'to_regprocedure'].includes(name)) errors.add('Opaque top-level function execution requires schema-owner review.');
        if (seed && (!['setval', 'pg_get_serial_sequence', 'max', 'min', 'coalesce', 'greatest', 'least'].includes(name) || names.length > 1 && names[0] !== 'pg_catalog')) errors.add('Seeds may call only approved pure functions and setval; opaque function execution requires review.');
        if (['setval', 'pg_get_serial_sequence'].includes(name)) {
          let arg = node.args?.[0];
          if (name === 'setval' && arg?.FuncCall?.funcname?.at(-1)?.String?.sval === 'pg_get_serial_sequence') arg = arg.FuncCall.args?.[0];
          const target = (arg?.A_Const ?? arg?.TypeCast?.arg?.A_Const)?.sval?.sval;
          if (!/^(?:public|"public")\.(?:[a-z_][a-z0-9_]*|"[^"]+")$/i.test(target ?? '')) errors.add('Sequence operations must name a public table/sequence explicitly.');
        }
        if (['set_config', 'dblink', 'dblink_exec', 'lo_import', 'lo_export', 'pg_read_file', 'pg_write_file', 'pg_terminate_backend', 'nextval'].includes(name)) errors.add(`Unsafe function execution: ${name}.`);
      }
      if (key === 'CreateFunctionStmt') {
        if (INTERNAL.has(node.funcname?.[0]?.String?.sval)) errors.add('Internal Supabase/PostgreSQL functions are protected.');
        const options = Object.fromEntries((node.options ?? []).map(o => [o.DefElem?.defname, o.DefElem?.arg]));
        const language = options.language?.String?.sval;
        if (language !== 'sql' || options.security?.Boolean?.boolval) errors.add('Non-SQL or SECURITY DEFINER routines require schema-owner review.');
        // Procedural routines need reviewed, hash-bound approval, not a mandatory
        // PL/pgSQL lint extension or an attempt to parse procedural code as SQL.
        if (language === 'sql') for (const item of options.as?.List?.items ?? []) if (item.String) bodies.push(item.String.sval);
      }
      if (seed && key === 'ResTarget' && /^(?:password(?:_hash)?|secret|api_key|access_token|refresh_token|client_secret|private_key|authorization)$/i.test(node.name ?? '')) errors.add('Seed contains an explicit credential field.');
    });
    if (depth > 8) errors.add('SQL routine nesting exceeds validation limit.');
    else for (const body of bodies) for (const error of await sqlPolicy(body, { depth: depth + 1 })) errors.add(`Routine body: ${error}`);
  }
  // Never print the matching value: reports must not leak credentials or personal data.
  if (/(?:AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|(?:password|secret|api[_-]?key|access[_-]?token)\s*[=:]\s*['"][^'"]+['"])/i.test(sql)) errors.add('Possible hardcoded credential/token.');
  if (seed && /[a-z0-9._%+-]+@(?!example\.(?:com|invalid)\b)[a-z0-9.-]+\.[a-z]{2,}/i.test(sql)) errors.add('Possible personal/production email data; use synthetic example.invalid fixtures.');
  return [...errors];
}
