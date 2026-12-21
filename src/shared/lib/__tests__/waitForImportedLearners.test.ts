import { describe, expect, it, vi } from 'vitest';
import { waitForImportedLearners } from '../waitForImportedLearners';

const fast = { timeoutMs: 50, intervalMs: 1 };

describe('waitForImportedLearners', () => {
  it('reads the list again until every imported learner has arrived', async () => {
    const readList = vi.fn()
      .mockResolvedValueOnce([{ email: 'old@example.test' }])
      .mockResolvedValueOnce(undefined) // a failed background read counts as "not yet"
      .mockResolvedValueOnce([{ email: 'A@Example.test' }])
      .mockResolvedValueOnce([{ email: 'a@example.test' }, { email: ' b@example.test ' }]);
    await expect(waitForImportedLearners(readList, ['a@example.test', 'B@example.test'], 2, fast)).resolves.toBe(true);
    expect(readList).toHaveBeenCalledTimes(4);
  });

  it('gives up and reports false when they do not all arrive in time', async () => {
    const readList = vi.fn().mockResolvedValue([{ email: 'a@example.test' }]);
    await expect(waitForImportedLearners(readList, ['a@example.test', 'b@example.test'], 2, fast)).resolves.toBe(false);
  });

  it('only waits for the learners that were actually imported', async () => {
    const readList = vi.fn().mockResolvedValue([{ email: 'a@example.test' }]);
    // b failed to import, so only one of the two emails is expected.
    await expect(waitForImportedLearners(readList, ['a@example.test', 'b@example.test'], 1, fast)).resolves.toBe(true);
    expect(readList).toHaveBeenCalledTimes(1);
  });
});
