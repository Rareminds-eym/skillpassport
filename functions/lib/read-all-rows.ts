/** Enumerate an explicitly ordered query, including server caps below the requested page size. */
export async function readAllRows<T>(query: { range(from: number, to: number): PromiseLike<{ data: T[] | null; error: unknown }> }): Promise<T[]> {
  const rows: T[] = [];
  const scopePageSize = 1000;
  for (;;) {
    const page = await query.range(rows.length, rows.length + scopePageSize - 1);
    if (page.error) throw page.error;
    if (!page.data?.length) return rows;
    rows.push(...page.data);
  }
}
