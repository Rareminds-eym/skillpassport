/**
 * Bulk-imported learners reach the learner list through the sync queue, a few at a time,
 * after the import itself has finished. Reads the list again (quietly) until every imported
 * learner is on it. Returns false if they have not all arrived before the timeout.
 */
export async function waitForImportedLearners(
  readList: () => Promise<ReadonlyArray<{ email?: string | null }> | undefined>,
  emails: readonly string[],
  expected: number,
  { timeoutMs = 90_000, intervalMs = 2_000 } = {},
): Promise<boolean> {
  const wanted = new Set(emails.map((email) => email.trim().toLowerCase()));
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const rows = await readList();
    const visible = (rows ?? []).filter((row) => wanted.has(String(row.email ?? '').trim().toLowerCase())).length;
    if (visible >= expected) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}
