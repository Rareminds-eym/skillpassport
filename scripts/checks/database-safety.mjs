import { parse } from './database-tools/node_modules/libpg-query/wasm/index.js';

const internal = /^(?:auth|storage|realtime|supabase_migrations|supabase_functions|extensions|pg_.*|information_schema)$/i;
const dangerous = /^(?:dblink.*|http.*|net\..*|pg_(?:read|write|ls|stat)_.*|lo_(?:import|export)|pg_execute_server_program|set_config|query_to_xml|database_to_xml)$/i;
const hasColumn = node => node && typeof node === 'object' && (Object.hasOwn(node,'ColumnRef') || Object.values(node).some(hasColumn));
const withoutLocations = node => Array.isArray(node) ? node.map(withoutLocations) : node && typeof node==='object' ? Object.fromEntries(Object.entries(node).filter(([key])=>key!=='location').map(([key,value])=>[key,withoutLocations(value)])) : node;
const tautology = node => {
  if(node?.A_Const?.boolval?.boolval === true)return true;
  const expression=node?.A_Expr;
  if(expression?.name?.[0]?.String?.sval==='=' && JSON.stringify(withoutLocations(expression.lexpr))===JSON.stringify(withoutLocations(expression.rexpr)))return true;
  if(node?.BoolExpr?.boolop==='OR_EXPR')return node.BoolExpr.args.some(tautology);
  if(node?.BoolExpr?.boolop==='AND_EXPR')return node.BoolExpr.args.every(tautology);
  return false;
};
export async function inspectSql(sql, { seed = false } = {}) {
  const errors = new Set();
  const add = (rule, reason) => errors.add(`${rule}: ${reason}`);
  if (/\b(?:postgres(?:ql)?|https?):\/\/[^\s/:]+:[^\s/@]+@/i.test(sql)) add('SECRET', 'credential-bearing connection URL');
  if (/(?:-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|AKIA[A-Z0-9]{16}|sk_live_[A-Za-z0-9]{16,})\b|(?:password|api[_-]?key|access[_-]?token|secret)\s*(?:=|:)\s*['"][^'"]{8,}['"])/i.test(sql)) add('SECRET', 'potential hardcoded credential');
  if(sql.length>1_000_000)return [...errors,'BULK_IMPORT: new SQL exceeds 1 MB; use a separately reviewed import process'];
  let ast;
  try { ast = await parse(sql); } catch { return [...errors, 'SQL_SYNTAX: PostgreSQL 17 rejected the SQL; inspect the file locally']; }
  if (!ast.stmts?.length) add('EMPTY_SQL', 'empty or comment-only SQL');
  if (sql.length > 1_000_000 || ast.stmts?.length > 100) add('BULK_IMPORT', 'new large imports require a separately reviewed import process');
  for (const statement of ast.stmts || []) {
    const kind=Object.keys(statement.stmt)[0];
    if (!['CreateStmt','InsertStmt','UpdateStmt','DeleteStmt','SelectStmt','TransactionStmt','VariableSetStmt'].includes(kind)) add('REVIEW_REQUIRED', `${kind}: database reviewer approval required`);
  }
  const visit = async node => {
    if (!node || typeof node !== 'object') return;
    // Several PostgreSQL AST fields contain an unwrapped RangeVar.
    if (internal.test(node.schemaname || '')) add('INTERNAL_SCHEMA', node.schemaname);
    if (Array.isArray(node.funcname) && node.funcname.length > 1 && internal.test(node.funcname[0]?.String?.sval || '')) add('INTERNAL_SCHEMA', node.funcname[0].String.sval);
    if (node.relname && /^(?:schema_migrations|seed_history)$/i.test(node.relname)) add('MIGRATION_HISTORY', node.relname);
    for (const [kind, value] of Object.entries(node)) {
      if (['TruncateStmt', 'DropdbStmt', 'CreatedbStmt', 'DropOwnedStmt', 'ReassignOwnedStmt', 'AlterSystemStmt', 'CopyStmt', 'CreateRoleStmt', 'AlterRoleStmt', 'AlterRoleSetStmt', 'DropRoleStmt', 'GrantRoleStmt', 'LoadStmt', 'CreateForeignServerStmt', 'CreateFdwStmt', 'CreateUserMappingStmt', 'CreateSubscriptionStmt', 'AlterSubscriptionStmt', 'AlterOwnerStmt'].includes(kind)) add('PROHIBITED_SQL', kind);
      if (kind === 'DropStmt') add(value.removeType === 'OBJECT_SCHEMA' ? 'PROHIBITED_SQL' : 'REVIEW_REQUIRED', `DROP ${value.removeType}`);
      if (kind === 'RangeVar' && internal.test(value.schemaname || '')) add('INTERNAL_SCHEMA', value.schemaname);
      if (kind === 'RangeVar' && /^(?:schema_migrations|seed_history)$/i.test(value.relname || '')) add('MIGRATION_HISTORY', value.relname);
      if (kind === 'RoleSpec' && /^supabase_/i.test(value.rolename || '')) add('PROHIBITED_SQL', 'Supabase internal role');
      if (kind === 'CreateExtensionStmt' && /^(?:dblink|http|pg_net|file_fdw|postgres_fdw|adminpack)$/i.test(value.extname || '')) add('PROHIBITED_SQL', 'extension with filesystem or network capabilities');
      if (kind === 'SelectStmt' && value.valuesLists?.length > 100) add('BULK_IMPORT', 'over 100 literal rows in one statement');
      if (kind === 'FuncCall') {
        const parts = value.funcname?.map(x => x.String?.sval || '').filter(Boolean) || [];
        if (parts.length > 1 && parts[0] !== 'pg_catalog') add('REVIEW_REQUIRED', `schema-qualified function ${parts.join('.')}`);
        if (dangerous.test(parts.at(-1) || '') || internal.test(parts[0]) && parts.length > 1) add('UNSAFE_FUNCTION', parts.join('.'));
        // Arbitrary functions may execute hidden DML or external side effects.
        if (!['coalesce', 'nullif', 'now', 'jsonb_build_object', 'json_build_object', 'to_jsonb', 'gen_random_uuid', 'lower', 'upper', 'trim', 'count', 'exists'].includes(parts.at(-1))) add('REVIEW_REQUIRED', `function call ${parts.join('.')}`);
      }
      if (['UpdateStmt', 'DeleteStmt'].includes(kind) && !value.whereClause) add('REVIEW_REQUIRED', `unrestricted ${kind}`);
      if (['UpdateStmt', 'DeleteStmt'].includes(kind) && value.whereClause?.A_Const?.boolval?.boolval === true) add('REVIEW_REQUIRED', `unrestricted ${kind} WHERE true`);
      if (['UpdateStmt','DeleteStmt'].includes(kind) && value.whereClause && (!hasColumn(value.whereClause) || tautology(value.whereClause))) add('REVIEW_REQUIRED', `${kind} has an unscoped or tautological predicate`);
      if (kind === 'IntoClause') add(seed ? 'SEED_SCHEMA_CHANGE' : 'REVIEW_REQUIRED', 'SELECT INTO creates a table');
      if (['AlterTableStmt', 'IndexStmt', 'GrantStmt', 'AlterDefaultPrivilegesStmt', 'CreateExtensionStmt', 'AlterExtensionStmt', 'RuleStmt', 'CreatePolicyStmt', 'AlterPolicyStmt', 'CreateTrigStmt'].includes(kind)) add('REVIEW_REQUIRED', `${kind}: assess permissions, locks and integrity`);
      if (kind === 'VariableSetStmt' && !['statement_timeout', 'lock_timeout', 'search_path'].includes(value.name)) add('PROHIBITED_SQL', `SET ${value.name}`);
      if (kind === 'DoStmt' || kind === 'CreateFunctionStmt') {
        add('REVIEW_REQUIRED', `${kind}: procedural code requires database reviewer assessment`);
        // PG17's SQL parser treats procedural bodies as strings. Opaque dynamic
        // execution cannot be proven safe, so it is never approved by this path.
        if (/\b(?:EXECUTE|dblink\w*|pg_read_file|pg_write_file|lo_import|lo_export|TRUNCATE|ALTER\s+SYSTEM|DROP\s+(?:DATABASE|SCHEMA))\b/i.test(JSON.stringify(value))) add('PROHIBITED_SQL', 'opaque dynamic execution or prohibited operation in procedural body');
        if (seed) add('SEED_SCHEMA_CHANGE', kind);
      }
      if (seed && /^(?:Create.*Stmt|Alter.*Stmt|DropStmt|GrantStmt|IndexStmt|ViewStmt|RuleStmt|RefreshMatViewStmt|VacuumStmt|ReindexStmt|ClusterStmt|CommentStmt|SecLabelStmt)$/.test(kind)) add('SEED_SCHEMA_CHANGE', kind);
      if (value?.behavior === 'DROP_CASCADE') add('REVIEW_REQUIRED', 'CASCADE');
      await visit(value);
    }
  };
  await visit(ast);
  return [...errors];
}
