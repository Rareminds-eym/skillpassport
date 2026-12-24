# QA trusted database bootstrap verification

Date: 2026-12-24. Integration branch: `ci/qa-trusted-database-bootstrap`.
Base: `1c3f0d35f68c126008054ed6f7a61bc23e0251ca` (`origin/qa-environment`).
Worktree: `E:/Rareminds/SkillPassport/skillpassport-qa-trusted-database-bootstrap`.

## Outcome and trust status

**Local preparation: PASS. Actual QA trust activation/GitHub validation: BLOCKED pending approval and publication.**
All 20 requested files are integrated, imports and locked dependencies resolve,
and 104 tests pass. Fresh migrations and separate DEV/production disposable
seed/upgrade execution also pass. This is initialization tooling, not deployment.

The original feature worktree remains at
`fc27d4d601bb472aaafda90d78f0707c18548a2a`, with all 20 pre-existing local changes
preserved byte-for-byte. Its index and branch commit are unchanged. No wholesale
merge or cherry-pick was used. Source file hashes and documented adaptations are
recorded in `bootstrap-source.json`; locally inspected source is not owner approval.

## Root cause and compatibility

QA already contained every shared ancestor needed by #1829, but none of the 20
new validator paths. `trusted/` is the checkout destination for the exact target
SHA, so the path `trusted/scripts/checks/database-ci.mjs` was correct. Pulling QA
into #1829 cannot promote feature-only or uncommitted validators into QA.
PR #1809 is closed/unmerged and has incompatible older entrypoints and policies;
it was inspected, not merged or used as an unchecked source.

All required scripts now exist at the repository-relative paths expected under
`trusted/` after checkout. The dedicated package lock pins `libpg-query` 17.8.3,
Squawk 2.75.0 and platform binaries. The validator package declares
`node >=24.13.0 <25`; the proposed consumer workflow selects 24.13.0. QA's existing
Node 22 workflow is unchanged and does not install or execute the new toolchain.
Root package manifests/lockfile are untouched.

## The 20 requested files

| Required file | Purpose |
| --- | --- |
| `.squawk.toml` | Canonical PostgreSQL 17/transaction lint policy with no global exclusions. |
| `database-ci/integrity.json` | SHA-256 inventory and run policy for QA migrations and seeds. |
| `database-ci/historical-exceptions.json` | Exact, snapshot-bound 81-row historical FK exception. |
| `database-ci/reviewed-exceptions.json` | Initially empty trusted destructive-SQL review policy. |
| `scripts/checks/database-bootstrap.mjs` | Complete file/symlink/dependency-lock preflight contract. |
| `scripts/checks/database-ci.mjs` | Trusted validator entrypoint, migration engine, seed/upgrade execution and reports. |
| `scripts/checks/database-ci.test.mjs` | Positive/negative SQL, Git, checksum, hook, workflow-fixture and report tests. |
| `scripts/checks/database-concurrency.mjs` | Paginated parallel-PR migration timestamp audit. |
| `scripts/checks/database-container.mjs` | Owned, digest-pinned, network-isolated Supabase-compatible PostgreSQL 17. |
| `scripts/checks/database-data-changes.mjs` | Declared incremental DML scopes, transactional row budgets and data preservation. |
| `scripts/checks/database-execution.test.mjs` | Actual PostgreSQL 17 success/failure, rollback, dependency, sequence and rerun tests. |
| `scripts/checks/database-historical-policy.mjs` | Enforce exact historical exception identity/count and snapshot hashes. |
| `scripts/checks/database-hook.mjs` | Staged and outgoing-content validation helper; QA hooks themselves remain unchanged. |
| `scripts/checks/database-integrity.mjs` | Trusted Git/checksum immutability and ordered environment seed plans. |
| `scripts/checks/database-policy.mjs` | PostgreSQL AST SQL/timeout/credential/internal-schema safety. |
| `scripts/checks/database-review-policy.mjs` | Narrow hash-bound reviewed exceptions; hard failures cannot be waived. |
| `scripts/checks/database-seed-metrics.mjs` | Temporary inserted/updated/skipped/failed row counters. |
| `scripts/checks/database-state.mjs` | Foreign-key and sequence probes without data repair. |
| `scripts/checks/database-tools/package.json` | Dedicated exact dependencies; tested Node 24.13.x runtime family. |
| `scripts/checks/database-tools/package-lock.json` | Exact platform packages and registry integrity digests. |

## Necessary support and narrowly scoped adaptations

- Three existing validator files were updated for imported APIs and regression
  expectations: `validate-database.js`, its test, and `validate-sql-encoding.js`.
  Encoding exceptions remain bounded at DEV=1 and production=2 lines in immutable
  original snapshots. No SQL file is changed.
- QA's standalone schema-only DML rejection remains enabled by default. Only the
  full trusted PG17 parser/data-scope/execution path explicitly opts into declared
  incremental DML. Initialization does not weaken QA's legacy gate.
- `database-ci/audit.mjs` is the existing complete local audit entrypoint required
  by the regression tests; it refuses to act as mandatory GitHub validation.
- `database-ci/consumer-workflow.yml` is an explicit **non-active test fixture**
  containing only the proposed database consumer jobs. Three workflow-reading
  tests were adapted to read this fixture, retaining every assertion and outcome
  test. It is outside `.github/workflows/` and cannot run in Actions.
- The complete bootstrap file contract includes the audit entrypoint and consumer
  fixture so missing test resources fail explicitly.
- `database-bootstrap-integration.test.mjs` adds four initializer checks: active
  workflow/SQL/application/root-dependency preservation, complete imports/files,
  consumer provenance/gate contract, and retained standalone schema-only safety.
- CODEOWNERS adds only bootstrap, policy, validator, lock and workflow ownership.
  Actual required owner approval must still be enabled by an authorized admin.
- Provenance/results, this verification document and the prepared PR description
  are included for review. Full transient logs stay outside the worktree.

## Active workflow versus consumer fixture

The active `.github/workflows/ci.yml` is byte-equivalent to QA after Git newline
normalization; no new job, trigger, deployment, bypass or workflow is enabled.
This is deliberate: bootstrap cannot securely certify itself by using candidate
validator code as the existing target trust root. QA's existing CI and manually
gated frontend deployment job remain unchanged.

The fixture tests future consumer behavior: checkout the actual PR merge
candidate in `candidate/`; independently checkout the exact target SHA in
`trusted/`; verify its complete contract; install only its locked dependencies;
execute its validators against candidate SQL; finalize a versioned PASS/FAIL/
BLOCKED/NOT RUN report; upload it; enforce a separate PASS gate and aggregate.
No candidate fallback, `pull_request_target` execution, deployment secrets,
mutable rule exclusions or skipped-check success is introduced.

The fixture is a reviewable contract, **not evidence of a GitHub Actions run**.
Actual server-side consumer execution remains NOT RUN until publication,
approval, bootstrap merge and #1829 refresh. The source-bound workflow governance
requirements cannot be implemented by a self-modifying PR workflow alone.

## Test and execution results

| Check | Status | Evidence |
| --- | --- | --- |
| 20 requested files | PASS | Every path is present and non-placeholder |
| Complete bootstrap and exact locked dependencies | PASS | Preflight CLI succeeds in the clean QA worktree |
| Locked reinstall without lifecycle scripts | PASS | npm ci on dedicated lockfile |
| Full available suite | PASS | **104 passed, 0 failed, 0 skipped** (100 existing + 4 integration checks) |
| PostgreSQL 17 positive/negative/rollback/dependency cases | PASS | Real digest-pinned disposable container tests |
| Fresh baseline + 25 migration chain + engine no-op | PASS | Full isolated execution; no invalid index/FK/sequence state |
| DEV full snapshots + incremental seed/upgrade | PASS | 79,913 inserted records; incremental repeatability verified |
| Production full snapshots + incremental seed/upgrade | PASS | 43,248 inserted records; incremental repeatability verified |
| Existing historical exceptions | PASS | 81 orphaned opportunities per environment retained exactly; no repair |
| Sequence synchronization and identity conflicts | PASS | Explicit-ID rejection/synchronization fixtures and real snapshot probes |
| Squawk rule/suppression/transaction behavior | PASS | Pinned binary, same root config, real suppression directive negatives |
| Mandatory report and independent gate | PASS | Fixture code executed in tests for PASS/FAIL/BLOCKED/NOT RUN, wrong/missing identity, missing/malformed result and skipped prerequisites |
| Legacy QA filename/history + encoding checks | PASS | Both standalone CLI checks succeed against QA base |
| Active workflow and application preservation | PASS | Exact base workflow comparison; empty SQL/app/root-package/hook diff |
| Original feature worktree preservation | PASS | Original HEAD/index/status and every pre-existing changed-file hash retained |
| GitHub Actions run for this bootstrap | NOT RUN | No push, PR creation or workflow dispatch authorized |
| Actual QA trusted entrypoint activation | BLOCKED | Tooling is not yet approved/merged into the real QA branch |
| Live required checks/owner approval/workflow source | BLOCKED | No repository protection mutation authorized |

Sanitized per-file counts and historical exceptions are in `bootstrap-results.json`.
Source SQL and application code are unchanged. The full local audit report was
moved to the external preservation/evidence directory rather than committed as
a temporary test output. Owned containers are removed by the runner.

## Commands executed

All integration commands run in the new worktree unless stated otherwise:

```sh
git status --short --branch
git rev-parse HEAD
git worktree list
git branch --list ci/qa-trusted-database-bootstrap
git fetch origin
git worktree add -b ci/qa-trusted-database-bootstrap E:/Rareminds/SkillPassport/skillpassport-qa-trusted-database-bootstrap origin/qa-environment
git branch --unset-upstream
npm ci --prefix scripts/checks/database-tools --ignore-scripts --no-audit --no-fund
node scripts/checks/database-bootstrap.mjs .
node --test scripts/checks/validate-database.test.mjs scripts/checks/database-ci.test.mjs scripts/checks/database-execution.test.mjs scripts/checks/database-bootstrap-integration.test.mjs
node scripts/checks/validate-database.js --base origin/qa-environment --exact-base
node scripts/checks/validate-sql-encoding.js
node database-ci/audit.mjs --base origin/qa-environment --execute
git diff --check
git status --short
git diff --stat
```

The dedicated lockfile was updated only to record the Node engines requirement:
`npm install --prefix scripts/checks/database-tools --package-lock-only --ignore-scripts --no-audit --no-fund`.
All installed dependency versions and integrity records remained unchanged.
Additional Python inspections generated provenance/evidence, compared source
hashes, parsed both YAML files, and verified base-file/allowlist preservation.
GitHub connector calls for #1809 and #1829 were read-only.

## Review and remaining requirements

Require the future checks `migration-validation`, `seed-validation`,
`squawk-validation`, `database-execution`, and `database-required`; require
CODEOWNER and fresh/latest-push approval, merge freshness or queue validation,
restricted direct/force pushes/deletion and bypass, and a trusted workflow source.
These settings are not active merely because this bootstrap exists. The observed
public repository is on the organization's Free plan; source-bound organization
workflow governance requires a supported feature/plan and administrator review.
No live protection settings were changed.

Next: approve publication of this separate bootstrap PR, obtain schema-owner
review, and explicitly approve its merge. Do not merge #1809 or #1829 as part of
this task. After the bootstrap lands, refresh #1829 against that exact QA commit
and rerun candidate checks with this target code. Keep #1829 separate and draft.
The current local consumer improvements still need their own approved publication.

No shared DEV/QA/production database, VPS or deployment was accessed or changed.
No external push, PR creation, merge, force push or automatic merge occurred.

## Committed-source consumer simulation

**PASS (local simulation only).** Runtime source commit
`0006a2613d36df22c34960c292c187a1f8349eff` was tested against #1829 candidate
`fc27d4d601bb472aaafda90d78f0707c18548a2a` in the original worktree, without
executing candidate validator code or changing either worktree's SQL.

All four entrypoint modes (`migration`, `seed`, `squawk`, `execution`) exit 0,
then the exact consumer-fixture report finalizer and independent PASS gate also
exit 0. Reports bind to the expected bootstrap/candidate SHA pair. The timestamp
CLI reports no new migration timestamps. Execution again verifies fresh/DEV/
production databases and removes its owned container. Sanitized outcomes are
recorded in `bootstrap-results.json`; raw transient reports remain outside Git.

Reproduction commands (run from an external temporary evidence directory so no
transient reports enter the PR):

```sh
node <bootstrap-worktree>/scripts/checks/database-concurrency.mjs <feature-worktree> 0006a2613d36df22c34960c292c187a1f8349eff
node <bootstrap-worktree>/scripts/checks/database-ci.mjs migration <feature-worktree> 0006a2613d36df22c34960c292c187a1f8349eff
node <bootstrap-worktree>/scripts/checks/database-ci.mjs seed <feature-worktree> 0006a2613d36df22c34960c292c187a1f8349eff
node <bootstrap-worktree>/scripts/checks/database-ci.mjs squawk <feature-worktree> 0006a2613d36df22c34960c292c187a1f8349eff
node <bootstrap-worktree>/scripts/checks/database-ci.mjs execution <feature-worktree> 0006a2613d36df22c34960c292c187a1f8349eff
```

The finalizer and gate inline Node programs from `consumer-workflow.yml` were
executed with MODE set per mode, TARGET_SHA set to the bootstrap commit,
CANDIDATE_SHA set to the feature commit and prerequisite outcomes from the
successful local tests/installation/conflict audit. This is compatibility
evidence, **not** an assertion that QA already trusts this commit or that GitHub
Actions has run it. QA still points to `1c3f0d35f` until an explicitly approved
merge. No GitHub run was dispatched and no enforcement setting was changed.

Local integration commit command: `git commit -m "ci: add trusted database validation bootstrap"`.
A documentation-only follow-up records these post-commit simulation results.
The branch is prepared for publication with 27 added files and four modified
infrastructure files, including all 20 requested files and required support.
The original feature branch/head/index and all 20 existing local changes remain
unchanged. Local commit preparation is complete; pushing and creating the new
PR require the user's explicit approval under task section 10.
