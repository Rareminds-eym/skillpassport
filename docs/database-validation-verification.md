# Migration and seed validation: final scoped verification

Date: 2026-12-18. Repository: `skillpassport`. Target used for local execution: `HEAD` (`e906677d4ecb4896798a71befe70cd1d6468da64`).

## Result

Migration/seed validation and the local Git hook/CI security suites pass. The isolated PostgreSQL 17 migration/seed runner exits successfully. GitHub merge enforcement remains dependent on administrator configuration and a real protected-branch CI rollout; it is not claimed active or server-tested.

No mandatory database-wide function lint, application test, TypeScript, RLS, or Supabase Auth gate is introduced. Existing function errors, application test failures, and TypeScript diagnostics were not repaired and are not prerequisites for these database checks.

## Scope correction

- Removed the new mandatory `supabase db lint` call and its findings artifact.
- Restored the original application/deployment portion of `.github/workflows/ci.yml` exactly.
- Preserved the original workflow event triggers: push, pull_request, workflow_dispatch.
- Restored `vitest.config.js` and `scripts/__tests__/ci-workflow.test.mjs` to their original content.
- Renamed only the new database suites to `.node-test.mjs`, avoiding changes to application test discovery.
- Preserved all existing package commands and application dependency definitions.
- Preserved the original role pre-commit hook apart from inserting database validation before it.
- Pre-commit database validation reports no SQL changes and exits without requiring a database target for unrelated staged application work.
- Narrowed CODEOWNERS additions for scripts to database-specific validators and tooling.

## Changed files

Modified:

- `.github/workflows/ci.yml`: extend only its database validation jobs; use merge candidates, trusted target validation code, distinct migration/seed statuses, and isolated execution.
- `.github/CODEOWNERS`: protect database validation and the files that control its enforcement.
- `.githooks/pre-commit`: add staged SQL validation; preserve the role check.
- `package.json`: add database-specific test/setup/execution commands; preserve existing commands.
- `scripts/checks/validate-database.js`: filename/date/order/duplicate/integrity checks, SHA-256 comparisons, Git index/commit support, SQL safety, and environment-specific executable seed selection.
- `scripts/checks/validate-database.test.mjs`: update database policy tests for legitimate incremental DML and unsafe dynamic SQL.
- `scripts/checks/validate-sql-encoding.js`: preserve the existing SQL encoding check with the current immutable snapshot exceptions and correct candidate-root scanning.

Created:

- `.githooks/pre-push`
- `scripts/checks/database-hook.mjs`
- `scripts/checks/database-safety.mjs`
- `scripts/checks/database-reviewed-sql.json`
- `scripts/checks/database-tools/package.json`
- `scripts/checks/database-tools/package-lock.json`
- `scripts/checks/database-validation.node-test.mjs`
- `scripts/checks/database-workflow.node-test.mjs`
- `scripts/checks/execute-database.mjs`
- `scripts/checks/install-database-hooks.mjs`
- `docs/database-validation.md`
- This report.

Existing migration SQL, baseline SQL, seed SQL, application code, application test configuration, database configuration, and bootstrap roles were not edited by this scoped change. Existing user edits to LessonPlan and Wrangler files were preserved. No commit, push, remote database operation, GitHub setting change, VPS operation, or deployment was performed.

## Independently executed tests

| Command | Result |
|---|---|
| `npm run test:database:migrations` | 58 passed, 0 failed; exit 0 |
| `npm run test:database:seeds` | 8 passed, 0 failed; exit 0 |
| `npm run test:database:hooks` | 9 passed, 0 failed; exit 0 |
| `npm run test:database:ci` | 20 passed, 0 failed; exit 0 |
| `npm run test:database` | 90 passed, 0 failed; exit 0 |
| `node scripts/checks/execute-database.mjs . HEAD` | Passed; exit 0 |
| `npm run lint:database -- --base HEAD` | Passed; no database content changes |
| `npm run lint:sql-encoding` | Passed |
| Actual pre-commit database entrypoint with no staged SQL | Passed; explicit no-SQL message |
| Targeted JavaScript ESLint | Passed |

Independent suites share some SQL safety/bypass cases; their counts must not be added as a unique-test total. Logs are in the workspace `../tmp/` directory relative to this repository:

- `skillpassport-db-scope-migrations.log`
- `skillpassport-db-scope-seeds.log`
- `skillpassport-db-scope-hooks.log`
- `skillpassport-db-scope-ci.log`
- `skillpassport-db-scope-all.log`
- `skillpassport-db-scope-execution.log`

The isolated execution passed:

- Existing 13-file baseline/migration chain on PostgreSQL 17 with Supabase CLI 2.109.1.
- Target-to-candidate upgrade and a temporary synthetic upgrade migration.
- Second migration-up with unchanged migration history.
- Fresh candidate schema creation.
- Rejection of duplicate primary/unique records (23505), foreign key violations (23503), NULL violations (23502), missing tables (42P01), missing columns (42703), and invalid SQL (42601).
- Separate dev/production resets with isolation sentinels and environment-specific SQL selection.
- Successful cleanup of disposable resources.

The current tree adds zero incremental seed files, so zero real new seed files were executed. Synthetic SQL exercises seed constraints and dependency errors. Full initial snapshots were deliberately not imported, and existing historical snapshot-data compatibility is not claimed.

## Safety and bypass tests

Tests cover valid incremental data SQL, invalid filenames/calendar dates, duplicate/future/older timestamps, migration insertion, deletion/modification/renaming, immutable seeds, staged-versus-unstaged contents, unpublished migration changes, stale targets, multiple outgoing commits, multiple refs, new branches, merge commits, and SQL symlinks.

Independent validation rejects invalid SQL committed using no-verify/disabled hooks, candidate-owned validator replacements, approval comments/records in the same SQL PR, and changes after trusted checksum approval. CI security tests reject path-filter skips, missing QA triggers, privileged PR triggers, missing/renamed checks, ignored failures, head-only checkouts, self-hosted execution, unpinned actions, secrets, weakened dependencies, skipped downstream jobs, and upstream failures treated as success. A regression guard rejects reintroducing mandatory function lint or application quality commands into the isolated runner.

Local tests are not a live GitHub branch-protection bypass exercise. No PR was pushed for server-side testing.

## Preservation checks

Read-only comparisons confirmed the original application CI/deployment section, application test configuration, and application CI test file are unchanged. The original role hook remains identical after removing only the inserted database-check lines. Existing migration/baseline and seed SQL have no Git diff. Application dependency definitions and existing package command values are unchanged.

Application tests, TypeScript checks, existing function lint issues, and VPS/remote database checks were not rerun or repaired as part of this narrowed verification.

## Remaining GitHub configuration

The exact configuration steps and developer setup commands are in `database-validation.md`. An administrator must:

1. Complete the reviewed trusted-target tooling bootstrap on dev and qa-environment.
2. Require PRs and all three checks: migration-validation, seed-validation, database-execution.
3. Enable strict up-to-date PR branches, CODEOWNERS approval, stale-review dismissal, latest-push approval, and conversation resolution.
4. Block direct/force pushes and branch deletion; audit all bypass actors.
5. Bind required checks to the trusted provider and protect workflows, validators, hooks, approval records, and CODEOWNERS against unauthorized changes.
6. Run a real GitHub merge-candidate validation and disposable PR bypass exercises, including no-verify, missing/failed/skipped/forged checks.

The prior read-only audit verified a public repository on the organization's Free plan. Returned effective rules did not require database checks or CODEOWNERS/current approvals. Administrator-only legacy protection/bypass details remain unverified. A stronger source-pinned workflow guarantee requires an external trusted App or an eligible organization-required workflow; neither is provisioned by this change. Merge queues are outside this implementation; strict up-to-date PR merging is required.

Once those protections are correctly enforced, local no-verify cannot disable mandatory GitHub validation. Until configured and exercised, server-side enforcement remains outstanding rather than assumed.
