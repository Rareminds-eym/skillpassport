# Database CI

Validates database migrations and seed data in a pull request.

## Flow

```text
Developer opens a PR or pushes another commit
                    |
                    v
Check the proposed merge using trusted tools from the target branch
                    |
          Run four checks in parallel
                    |
    +---------------+----------------+----------------+
    |               |                |                |
Migrations        Seeds          SQL safety      PostgreSQL 17
    |               |                |                |
    +---------------+----------------+----------------+
                    |
                    v
Final database gate checks that all four succeeded
                    |
          +---------+---------+
          |                   |
         PASS                FAIL
          |                   |
   Ready for review     Read the failed check,
                        fix it and push again
```

## What each check does

| Check | What it validates |
| --- | --- |
| Migrations | Filenames, timestamps, order, checksums and protection of existing migrations. |
| Seeds | Checksums, execution order, environment separation and protection of approved seeds. |
| SQL safety | Squawk checks for potentially unsafe migration operations. |
| PostgreSQL 17 | Runs migrations and seeds in temporary databases to check dependencies, constraints, sequences and rollback behaviour. |

The tools come from the target branch, so a PR cannot change its own validator
to make its changes pass. Reports show the validation outcome and seed execution counts.
A failed, missing or skipped mandatory check cannot produce a successful final gate.

Database checks run on PR updates and merge-queue candidates. They do not repeat
on the branch push after merging. Other CI checks have their own triggers.

Tests use isolated databases and clean up temporary resources. Shared DEV, QA and
production databases are not accessed. CI does not merge or deploy changes.
