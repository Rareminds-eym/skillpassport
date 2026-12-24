# Purpose

Introduce the compatible trusted database validator bootstrap required by draft
PR #1829, on a separate branch based on current QA
`1c3f0d35f68c126008054ed6f7a61bc23e0251ca`. No migration, seed, application,
root dependency, Git hook, active workflow or deployment change is included.

# Changes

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

Required supporting changes: three existing validator files, the local audit
entrypoint, an inactive consumer-workflow test fixture, four integration checks,
CODEOWNERS, source provenance, sanitized test results and verification documentation.
The QA standalone schema-only guard remains in force. Full trusted validation
supports declared incremental data migrations through its stronger parser and
transaction checks. The dedicated package requires the locally tested Node 24.13
runtime and preserves exact dependency versions/integrity in its lockfile.

# Security

The target-branch trust model is unchanged: after this reviewed bootstrap merges,
#1829 checks out an exact QA base SHA and executes validators/dependencies from
that separate checkout. It never substitutes candidate scripts, installs candidate
root packages, exposes deployment secrets, or bypasses missing prerequisites.
This bootstrap does not execute its own new scripts as a trusted PR validator.
QA's active workflow remains unchanged. The explicit consumer fixture is outside
Actions' workflow directory; its report/gate code is regression tested locally.
The checksum inventory covers QA's exact existing history. No DEV history is
merged or overwritten. Historic 81-row FK exceptions and bounded encoding defects
are checksum/count constrained, documented and left unrepaired.

# Testing

- **104 passed, 0 failed, 0 skipped**, including actual PostgreSQL 17 positive/
  negative cases, rollback, sequences, seed isolation, checksums, SQL safety,
  suppression protections and outcome-aware mandatory report generation.
- Full disposable audit passes all 25 migrations, fresh/no-op history, DEV and
  production full snapshots/incremental reruns/upgrades (79,913 / 43,248 inserts).
- All 20 files, relative imports, Node version and dependency lock contract pass.
- Existing QA filename/history and SQL encoding CLI checks pass.
- Local committed-source simulation passes all four consumer modes and exact
  report/PASS-gate code against #1829; this is not an actual GitHub workflow run.
- Source feature worktree remains unchanged; root manifests, active workflow,
  SQL, hooks and application diff are untouched.

# Compatibility

#1809 is closed/unmerged and uses an incompatible older toolchain. This branch
selectively integrates the complete current #1829 runtime/test dependency closure,
including the three previously untracked files. No placeholder scripts or blind
merge/cherry-pick are used. File-by-file provenance/adaptations and detailed
results are in `database-ci/bootstrap-source.json` and `database-ci/VERIFICATION.md`.

# Risks and rollout

GitHub Actions for this new bootstrap has **not run**: publication requires explicit
approval. Local fixture tests do not establish active server-side enforcement.
The actual QA trust root changes only after reviewed, explicitly approved merge.
Then refresh #1829 against the new target and rerun checks; do not merge #1829
here. Branch protection/CODEOWNER/fresh approval/source-bound required workflows
remain separate administrator requirements. No deployments, shared databases,
repository settings, automatic merges or force pushes are involved.
