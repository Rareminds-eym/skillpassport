# Database CI operations and trust bootstrap

This phase validates databases only. It accepts no database URL, publishes no port,
mounts no host volume, and starts no GoTrue container. PostgreSQL runs in a fresh
container with `--network none`. The runner removes its container in `finally`.
Do not run `scripts/execute_remote_seeds.py` as part of this validation.

## Local verification

```sh
npm ci --prefix scripts/checks/database-tools --ignore-scripts --no-audit --no-fund
node --test scripts/checks/validate-database.test.mjs scripts/checks/database-ci.test.mjs
node --test scripts/checks/database-execution.test.mjs
node database-ci/audit.mjs --base origin/qa-environment --execute
```

The last command audits working-tree SQL against the specified target commit. It
does **not** establish a trusted target or waive CI's bootstrap requirement.
`local-execution-report.json` contains sanitized execution results. Never include
raw PostgreSQL errors/DETAIL, SQL values, seed contents, or connection secrets in
artifacts. Failed-record counts cover attempts observed by the instrumentation
before failure, including rolled-back writes; unprocessed records are not counted.

GitHub report generation and enforcement are separate: the finalizer writes a
versioned report with `status` (PASS, FAIL, BLOCKED or NOT RUN),
`validationStatus`, actual target/candidate SHAs and prerequisite outcomes. A
valid validator result is retained under `result`. Missing bootstrap produces
BLOCKED with validation NOT RUN. Missing/malformed executed-result JSON or a
commit-identity mismatch produces FAIL. Publishing a report does not pass
validation: the independent required PASS gate rejects every non-PASS result or
unsuccessful validation/report step. The aggregate requires the whole matrix.

`DB_BASE_REF=origin/qa-environment` selects a local hook target. On Windows,
set `$env:DB_BASE_REF='origin/qa-environment'`. Hooks otherwise default to
`origin/dev` for feature branches and explain that choice. Fetch the intended
target before checking. Pre-push checks every supplied outgoing reference; staged
checks read Git's index, not unstaged files. Install validator dependencies first.
Existing role validation remains in pre-commit. Local hooks can be bypassed;
GitHub enforcement must be configured independently.

## Checksums and seed policy

`integrity.json` records SHA-256 of canonical LF SQL bytes, including existing
manual seeds. Every other byte remains significant. This accounts for Windows
Git checkout conversion; it is not SQL reformatting. Git target comparison also
rejects modification, deletion, or renaming of approved files.

There is intentionally no bulk checksum-regeneration command. Append a record for
a new file, review its hash, and keep every approved entry unchanged. New migration
records use `kind: migration` and `rerun: engine-noop`. Seed records name their
environment and use `initial/once` or `incremental/once|repeatable`. Multipart
snapshots must be contiguous and precede incremental seeds. Manual seeds already
in the target remain frozen and are never scheduled. New manual seeds require a
separate reviewed execution policy.

Initial snapshots are imported once. Incremental scripts marked repeatable are
rerun and checked against a deterministic data fingerprint. Migration reruns use
the standard `supabase_migrations.schema_migrations` table and must be no-ops.
The checksum file is an integrity record, not a second applied-migration engine.

New SQL uses PostgreSQL 17 parsing, an atomic runner-owned transaction, a 5-second
lock timeout and a 120-second statement timeout. SQL may tighten these limits.
Historical dump settings and original migration transaction semantics are
grandfathered only while their content remains unchanged. Transaction-incompatible
operations need a separately reviewed execution policy; CI does not silently run
them without a transaction. Incremental INSERT and bounded UPDATE migrations are
supported through an explicit `dataChanges` array on the new migration's checksum
record. Each entry names `table`, `operation` (`insert` or `update`), `columns`,
`maxRows` and a meaningful `reason`. SQL must name columns explicitly; hidden
mutating CTEs and data-copying DDL are rejected. Row budgets run inside the same
transaction as SQL and migration history. Updates cannot declare primary-key
changes. Upgrade tests retain original row multiplicities and verify every
undeclared column; declared inserts cannot delete or replace existing rows.

The canonical `.squawk.toml` sets PostgreSQL 17, transaction assumptions, empty
rule/path exclusion lists, and explicit lock/statement timeout rules. Squawk
2.75.0 runs only on new migrations. All default rules block. Its package,
platform binary and integrity are pinned in the dedicated lockfile. Configuration
comes from the trusted checkout; inline suppressions and candidate configuration
cannot disable findings. The runner's timeout prefix is also supplied to Squawk.
Actual installed CLI behavior is tested with safe SQL, an unsafe index and an
attempted inline suppression. Supported documented default findings include
`constraint-missing-not-valid`, `disallowed-unique-constraint`,
`require-concurrent-index-creation`, `prefer-text-field`, `prefer-bigint-over-int`
and `prefer-identity`; no unsupported rule names are configured.

`reviewed-exceptions.json` permits only enumerated review findings, bound to an
exact file hash, a justification, and a schema-owner review PR. The policy must
already exist in the trusted target checkout. A migration PR cannot approve its
own exception. Hard failures involving credentials, internal schemas/history,
unsafe commands, syntax, or timeout bypass cannot be waived by that file. Squawk
exceptions are not currently supported: its findings remain blocking. SQL routine
safety parsing does not install or require a database function-lint extension.

## Required GitHub configuration — approval required before activation

Prepare these rules for `dev`, `qa-environment`, and `production` (the production
workflow identifies `production`; the remote branch also exists). Preserve any
existing application requirements. Do not apply this document to live settings
without approval.

| Setting | Required value |
| --- | --- |
| Changes through PRs | Required; direct pushes restricted |
| Required checks | migration-validation, seed-validation, squawk-validation, database-execution, database-required |
| Check source | Expected installed GitHub Actions app, plus an organization-required workflow from a reviewed source revision |
| Schema/seed/tooling review | CODEOWNER approval; verify listed owners have write access |
| Approval freshness | Dismiss stale approvals; require approval of the latest reviewable push |
| Merge freshness | Merge queue with merge_group validation, or strict up-to-date branch validation |
| Force pushes/deletion | Disabled |
| Bypass | No unauthorized actors, including administrator bypass |
| Trusted source | Organization-required workflow pinned to an approved revision outside PR control |

Requiring only a check **name** or the Actions app does not establish workflow
identity: a modified PR workflow can reuse that name. The repository workflow is
not capable of protecting its own definition. A source-bound organization-required
workflow/ruleset is necessary for the full self-validation threat model. Verify
subscription support and the available ruleset configuration before enabling it.

GitHub documents that skip directives leave required checks pending, so they block
merging when required checks are correctly enforced. A workflow alone cannot make
that guarantee. See [skip directives](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/skip-workflow-runs)
and [required checks](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks).
The always-running aggregate rejects a failed/cancelled/skipped validation matrix.
No path filters suppress database jobs. `synchronize` events trigger normal PR
revalidation; merge-group events validate the final candidate. Required workflow
source rules are described in [GitHub Enterprise Cloud ruleset documentation](https://docs.github.com/en/enterprise-cloud%40latest/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets).

Open-PR conflicts are checked through paginated read-only GitHub API requests.
This is an early warning, not an atomic reservation of timestamps. The final
target/merge-group check and merge freshness rules resolve races when two PRs
open or change simultaneously. API failure blocks the conflict audit.

## Branch-specific trusted bootstrap

1. PRs #1809 and #1806 were verified through authenticated read-only GitHub access:
   both are closed and unmerged, targeting `qa-environment`. Their bootstrap is
   incomplete; do not assume either PR established a trusted target.
2. Independently inventory each target's Git migration/seed history. The checked-in
   manifest in this change was prepared from QA commit
   `1c3f0d35f68c126008054ed6f7a61bc23e0251ca`; it must not be copied over DEV's
   different history.
3. Review the validators, dedicated dependency lockfile, image digest, checksum
   inventory, historical exceptions and CODEOWNERS with the schema owners.
4. Resolve all FAIL results and verify the bootstrap revision in disposable PG17.
   Obtain explicit merge approval for the bootstrap; do not introduce a CI bypass
   flag or make candidate code its own trust root.
5. Publish the reviewed bootstrap through the approved governance procedure, then
   configure required workflow identity and branch rules with explicit approval.
6. Rerun pending PRs against the initialized target. Missing target tooling or
   checksum records intentionally fail closed until this is complete.

No live repository protections, PR merges, database deployments, backups, drift
checks, remote database access, or data repairs are performed by these scripts.

## Verified repository configuration (2026-12-24)

The repository is public, its default branch is `qa-environment`, and the
organization reports the `free` plan. The current API credential has no repository
administrator permission. Classic branch-protection endpoints return 404; the
effective branch-rules endpoints were also checked to avoid confusing missing
classic protection with missing rulesets.

The active `lock` ruleset applies to DEV and QA. It requires one PR approval and
resolved review threads and restricts creation, deletion and non-fast-forward
updates. It does **not** require database status checks, CODEOWNER review, dismissal
of stale approvals, or latest-push approval. Production reports no effective
branch rules. A separate default-branch Copilot ruleset is disabled.

Basic repository rulesets are supported for this public repository on Free.
Organization-wide rulesets are a Team/Enterprise feature; required workflow-source
rules are documented under Enterprise Cloud. The stronger workflow-source
guarantee cannot be claimed under the observed Free setup.
An administrator must resolve the governance/plan requirement before the complete
CI security acceptance criteria can pass. See [ruleset availability](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets).

Both immutable snapshots contain exactly 81 orphaned rows under
`public.opportunities.opportunities_recruiter_id_fkey`. The approved-bootstrap
proposal records their exact constraint, count and snapshot checksums in
`historical-exceptions.json`. Before/after probes must match; new violations fail.
No orphan rows, sequence values or unrelated application data are repaired.
