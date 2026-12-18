# Migration and seed validation

This extends the database portion of the existing CI workflow. It does not add application tests, TypeScript checks, database-wide function lint, RLS checks, Supabase Auth checks, or deployment behavior. Existing application CI jobs and their configuration are preserved.

## Local setup

From `skillpassport`, with Node 22 and Git installed:

```sh
npm ci --prefix scripts/checks/database-tools --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org
npm run db:hooks:install
git config branch.YOUR_BRANCH.databaseTarget dev
# Use qa-environment when that is the actual PR target.
git fetch origin dev qa-environment
```

Run the suites independently:

```sh
npm run test:database:migrations
npm run test:database:seeds
npm run test:database:hooks
npm run test:database:ci
```

`npm run test:database` runs all database suites together. The new suites use `.node-test.mjs` filenames so no application test configuration change is needed. The existing database validator tests remain in place.

## Hooks and validation rules

Pre-commit validates staged migration/seed SQL, including deletions, rather than unstaged working-tree SQL. It reports when no SQL is staged and leaves the original role-validation hook to continue unchanged. Feature branches need an explicit database target when validating SQL.

Pre-push reads all ref updates, refreshes the intended origin target, requires an up-to-date final tree, and checks every outgoing commit. Earlier feature commits are compared with their shared ancestor to handle merge commits correctly; the final tree is compared with the latest target. Unknown targets and failed history verification stop validation with a corrective terminal message. No database is started by the hooks.

The shared validator checks flat SQL paths, snake_case filenames, valid 14-digit UTC timestamps, duplicates within each sequence, unreasonable future dates, migration ordering, and immutable target SQL. SHA-256 comparisons normalize checkout CRLF to LF but preserve other content. Existing migration/seed modification, deletion, and renaming fail. Unpublished migrations can be changed or removed. Existing snapshot naming and timestamp exceptions are grandfathered only while content is unchanged.

The real PostgreSQL 17 parser checks SQL syntax and AST safety. Incremental INSERT and scoped UPDATE/DELETE are allowed. Destructive/system/role operations, migration-history changes, unsafe functions, secret patterns, opaque dynamic execution, and seed schema changes fail. Potential bulk imports are rejected conservatively. Static analysis is not proof that every small payload is sanitized or that every predicate affects few rows.

Reviewable operations such as permission changes, table alterations, and locking transformations need a separate database-owner review. Record the future SQL path, LF-normalized SHA-256, owner login (`gokulrajrz` or `gokulrajr-r`), and a substantive reason in `scripts/checks/database-reviewed-sql.json`, then merge that approval-only change to the protected target first. The SQL PR cannot approve itself with its own record, comments, or labels. Only `REVIEW_REQUIRED` findings can be waived; prohibited operations and immutable SQL cannot. Reviewer names in JSON are audit metadata: GitHub CODEOWNERS approval must enforce who authorizes the record.

## Isolated execution

With Docker running:

```sh
npm run test:database:execution -- . origin/dev
```

Supabase CLI is pinned to `2.109.1`. Execution creates a uniquely named disposable PostgreSQL 17 project on an internal Docker network. It bootstraps the existing custom SSO compatibility helpers from the trusted target, with Supabase Auth and other unused services disabled. It never accepts a remote database URL and never resets the existing application database.

It validates the target baseline/chain, candidate upgrades, a synthetic upgrade and no-op rerun, fresh candidate migrations, SQL/constraint rejection probes, and added incremental seeds. Only flat `.sql` files from the selected seed environment are executable. Dev and production seeds run after separate resets with isolation sentinels. No complete initial seed snapshot is imported or automatically replayed. Existing seed files remain immutable.

Added seeds that need reference rows must use separately reviewed synthetic fixtures in `scripts/checks/fixtures/database-synthetic.sql`; missing dependencies fail instead of importing shared data. The current candidate contains no new incremental seed files. Historical snapshot-data compatibility is outside this execution mode. Containers, volumes, network, and temporary files are removed afterward.

There is no mandatory database-wide function lint. Functions, triggers, types, tables, and columns referenced by executed migration/seed SQL are checked as part of PostgreSQL execution; unrelated existing function bodies are not audited.

## CI flow and trust

The original `push`, `pull_request`, and `workflow_dispatch` triggers are retained. PRs validate `github.sha`, the GitHub merge candidate, against the current target. The database checks are `migration-validation`, `seed-validation`, and `database-execution`. Both static jobs run independent of local hooks. The execution job explicitly fails if either upstream validation failed instead of silently passing as skipped.

Validation code and the tooling lockfile are loaded from the trusted target, not candidate package scripts. New database PR jobs use read-only token permissions, pinned actions, disabled dependency lifecycle scripts, no deployment/database/private-registry secrets, and hosted disposable runners. Application CI/deployment jobs are unchanged. This implementation uses strict up-to-date PR merging; merge queues are not enabled or supported by this change.

The first rollout requires a reviewed bootstrap of the validator onto each target. It deliberately fails if trusted target tooling is missing; there is no automatic first-PR bypass. No commit or push is performed by setup or validation.

## Required GitHub configuration

An administrator must separately approve and configure these settings; this implementation does not change them:

1. In repository **Settings -> Rules -> Rulesets**, explicitly target `refs/heads/dev` and `refs/heads/qa-environment`, with enforcement **Active**.
2. Require pull requests, at least one approval, CODEOWNERS approval, dismissal of stale approvals, approval of the latest reviewable push, and resolved review threads. Verify the listed owners have write access. Authors must not approve their own changes.
3. Require all three checks: `migration-validation`, `seed-validation`, and `database-execution`. Select their actual trusted App source and enable **Require branches to be up to date before merging**. Verify the exact check names after a real CI run. Do not use merge queues without a separately reviewed workflow update.
4. Block direct pushes, force pushes, and branch deletion. Inspect all bypass actors, including administrators and Apps, and remove unauthorized bypass.
5. Protect workflow files, validation scripts/dependencies, hook configuration, approval records, and CODEOWNERS with mandatory owner review. A PR must not be able to weaken its own validation and merge without that review.
6. Validate the trusted-target bootstrap, then test a disposable PR containing invalid SQL committed/pushed with `--no-verify`. Confirm a failed, missing, renamed, skipped, or forged required check prevents merging.
7. For the stricter guarantee that workflow definitions themselves are source-pinned outside candidate control, configure an externally controlled validation GitHub App or an eligible organization-required workflow. The inspected organization plan was Free, which supports repository rulesets for this public repository but not organization-level required workflows. This additional trust integration is not provisioned here.

Local `--no-verify` cannot disable independently required GitHub checks. That guarantee depends on required-check configuration, protected validation files, trusted check sources, and no unauthorized bypass. Server-side merge protection has not been exercised by this implementation because no PR was pushed and no settings were changed.

Previous read-only inspection found an active PR/force-push/deletion ruleset, but no required database checks or CODEOWNERS/stale/latest-push approval rules in the returned effective rules. A credential with maintain permission verified the Free plan; generic 404 responses left administrator-only legacy protection and bypass details unverified. An administrator must confirm the final configuration.

## Troubleshooting

- Unknown target: set `branch.<name>.databaseTarget` to the intended dev/QA target.
- Target advanced: merge or rebase the latest target, then create correctly ordered new migrations.
- Immutable SQL: restore the target file and add a new incremental file.
- Missing parser/tooling: install the dedicated lockfile using the setup command above.
- Docker unavailable or port 55422 busy: resolve the local test environment; existing application containers are never stopped by this runner.
- Missing seed reference rows: use approved synthetic fixtures, not shared databases or complete snapshots.
- Encoding: three existing corrupted snapshot lines are grandfathered by the existing encoding validator; increases fail. No seed SQL was edited.

See `database-validation-verification.md` for the current scoped test evidence and changed files.
