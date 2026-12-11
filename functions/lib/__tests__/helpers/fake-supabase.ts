/**
 * Minimal in-memory, chainable Supabase client for SyncService tests.
 * Records every read and write (with call order) and can inject errors or throws per table/op.
 */
type Op = 'select' | 'insert' | 'update' | 'upsert' | 'delete';
type Row = Record<string, any>;

export interface Injected {
  table: string;
  op: Op;
  /** Returned as `{ error }` from the query. */
  error?: { code?: string; message: string };
  /** Thrown from the query instead (simulates a driver exception). */
  throws?: Error;
  /** Returned as `{ data }` without applying the write (simulates another writer winning a race). */
  data?: unknown;
  /** Apply to the first matching query only. */
  once?: boolean;
}

export interface Access { table: string; op: Op; values?: unknown; filters: Array<[string, unknown]> }

export class FakeSupabase {
  async rpc(name: string) {
    if (name !== 'zoho_generic_identity_sync_policy') throw new Error('Unexpected test RPC');
    return { data: { version: 1, genericSyncAllowed: true, requiresCanonicalPolicy: false }, error: null };
  }
  tables: Record<string, Row[]> = {};
  accesses: Access[] = [];
  injected: Injected[] = [];
  private seq = 0;

  seed(table: string, rows: Row[]): this {
    this.tables[table] = [...(this.tables[table] ?? []), ...rows.map((row) => ({ ...row }))];
    return this;
  }

  rows(table: string): Row[] { return this.tables[table] ?? []; }

  writes(): Access[] { return this.accesses.filter((a) => a.op !== 'select'); }
  writesTo(...tables: string[]): Access[] { return this.writes().filter((a) => tables.includes(a.table)); }
  accessesTo(...tables: string[]): Access[] { return this.accesses.filter((a) => tables.includes(a.table)); }

  from(table: string) {
    const self = this;
    let op: Op = 'select';
    let values: any;
    let conflict: string | undefined;
    const filters: Array<[string, unknown]> = [];
    const exclusions: Array<[string, unknown]> = [];
    const inclusions: Array<[string, unknown[]]> = [];
    const comparisons: Array<{ col: string; op: 'lt' | 'gt' | 'lte' | 'gte'; val: unknown }> = [];
    const orGroups: Array<Array<[string, unknown]>> = [];
    let returnRows = false;
    let countOnly = false;

    const run = (single: boolean) => {
      self.accesses.push({ table, op, values, filters: [...filters] });
      const hit = self.injected.find((i) => i.table === table && i.op === op);
      if (hit?.once) self.injected = self.injected.filter((i) => i !== hit);
      if (hit?.throws) throw hit.throws;
      if (hit?.error) return { data: null, error: hit.error };
      if (hit && 'data' in hit) return { data: hit.data, error: null };
      const rows = self.tables[table] ?? (self.tables[table] = []);
      const matches = rows.filter((row) =>
        filters.every(([col, val]) => row[col] === val)
        && exclusions.every(([col, val]) => row[col] !== val)
        && inclusions.every(([col, vals]) => vals.includes(row[col]))
        && comparisons.every(({ col, op, val }) => {
          const left = row[col] as string | number;
          const right = val as string | number;
          const cmp = typeof left === 'number' && typeof right === 'number'
            ? left - right
            : String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0;
          return op === 'lt' ? cmp < 0 : op === 'gt' ? cmp > 0 : op === 'lte' ? cmp <= 0 : cmp >= 0;
        })
        && orGroups.every((group) => group.some(([col, val]) => row[col] === val)),
      );
      if (op === 'select') {
        if (countOnly) return { data: null, count: matches.length, error: null };
        return { data: single ? (matches[0] ?? null) : matches, error: null };
      }
      if (op === 'insert') {
        const list = Array.isArray(values) ? values : [values];
        const inserted = list.map((item: Row) => ({ id: `${table}-${++self.seq}`, ...item }));
        rows.push(...inserted);
        if (returnRows) return { data: single ? (inserted[0] ?? null) : inserted, error: null };
      } else if (op === 'update') {
        for (const row of matches) Object.assign(row, values);
        if (returnRows) return { data: single ? (matches[0] ?? null) : matches, error: null };
      } else if (op === 'upsert') {
        const keys = (conflict ?? 'id').split(',');
        const list = Array.isArray(values) ? values : [values];
        for (const item of list) {
          const existing = rows.find((row) => keys.every((k) => row[k] === item[k]));
          if (existing) Object.assign(existing, item); else rows.push({ ...item });
        }
      } else if (op === 'delete') {
        self.tables[table] = rows.filter((row) => !matches.includes(row));
      }
      return { data: null, error: null };
    };

    const builder: any = {
      select(_columns?: string, options?: { count?: string; head?: boolean }) {
        if (op !== 'select') returnRows = true;
        countOnly = Boolean(options?.head);
        return builder;
      },
      insert(v: unknown) { op = 'insert'; values = v; return builder; },
      update(v: unknown) { op = 'update'; values = v; return builder; },
      upsert(v: unknown, options?: { onConflict?: string }) { op = 'upsert'; values = v; conflict = options?.onConflict; return builder; },
      delete() { op = 'delete'; return builder; },
      eq(col: string, val: unknown) { filters.push([col, val]); return builder; },
      neq(col: string, val: unknown) { exclusions.push([col, val]); return builder; },
      lt(col: string, val: unknown) { comparisons.push({ col, op: 'lt', val }); return builder; },
      gt(col: string, val: unknown) { comparisons.push({ col, op: 'gt', val }); return builder; },
      lte(col: string, val: unknown) { comparisons.push({ col, op: 'lte', val }); return builder; },
      gte(col: string, val: unknown) { comparisons.push({ col, op: 'gte', val }); return builder; },
      in(col: string, vals: unknown[]) { inclusions.push([col, vals]); return builder; },
      or(expression: string) {
        // Supports the simple PostgREST eq-or groups the handlers build
        // from verified UUID claims, e.g. `admin_id.eq.<uuid>,id.eq.<uuid>`.
        const group = expression.split(',').map((part) => {
          const match = /^([^.]+)\.eq\.(.+)$/.exec(part.trim());
          if (!match) throw new Error(`FakeSupabase: unsupported or() expression: ${expression}`);
          return [match[1], match[2]] as [string, unknown];
        });
        orGroups.push(group);
        return builder;
      },
      maybeSingle() { return Promise.resolve().then(() => run(true)); },
      single() { return Promise.resolve().then(() => run(true)); },
      then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
        return Promise.resolve().then(() => run(false)).then(resolve, reject);
      },
    };
    return builder;
  }
}
