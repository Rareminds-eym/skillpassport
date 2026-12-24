# Migration and seed CI verification

Date: 2026-12-24. Feature branch: `ci/database-integrity-hardening`.
Audit baseline: QA commit `1c3f0d35f68c126008054ed6f7a61bc23e0251ca`.

**Overall: PARTIAL. Local implementation and disposable database verification
pass. Mandatory GitHub enforcement and trusted bootstrap remain incomplete.**
PASS in the implementation tables means implemented and exercised locally;
it does not assert that an unmerged workflow or live branch rule is active.

## Existing implementation audit

The existing `ci.yml` ran filename/history tests and SQL encoding checks from the
PR head checkout. `validate-database.js` already protected historical migrations,
validated calendar timestamps, rejected duplicate/new out-of-order versions and
enforced the existing schema-only migration policy. Initial snapshot filenames
were grandfathered. The pre-commit hook checked generated role types; there was
no tracked pre-push hook. CODEOWNERS covered itself and the review configuration.

Missing functionality included approved-seed immutability, stored checksums,
trusted-checkout execution, PostgreSQL-aware safety parsing, Squawk execution,
actual merge/merge-group validation, concurrent-PR timestamp queries, explicit
seed policies, transaction/sequence checks and disposable execution tests.

The superseding read-only authenticated audit verified:

- [PR #1809](https://github.com/Rareminds-eym/skillpassport/pull/1809): closed,
  **not merged**; `bootstrap/database-validators-qa` -> `qa-environment`.
- [PR #1806](https://github.com/Rareminds-eym/skillpassport/pull/1806): closed,
  **not merged**; `feat/ci_cd_validation` -> `qa-environment`.
- Public repository, default branch `qa-environment`, organization plan `free`.
- Effective DEV/QA rules require one approval but no required database checks,
  CODEOWNER review, stale-approval dismissal, or latest-push approval.
- Production has no effective branch rules. Current credential is not an admin.

Initial unauthenticated API requests returned 403; subsequent authenticated
requests through the repository's existing Git credential succeeded. No token
was logged, written to files, or passed into a database container.

## Changed files and purpose

| Files | Purpose |
| --- | --- |
| `.github/workflows/ci.yml` | Four database checks plus aggregate; target-sourced validators; merge candidate and merge-group handling; pinned new actions/runtime; read-only permissions |
| `.github/CODEOWNERS` | Database SQL, policies, validators, workflows, hooks and dependency lockfile ownership |
| `.githooks/pre-commit`, `.githooks/pre-push` | Staged-content and outgoing-reference checks; preserve role validation |
| `scripts/checks/validate-database.js` and its tests | Extend existing implementation for approved seeds, empty/UTF-8 checks, future seed timestamps and multipart initial snapshots |
| `scripts/checks/validate-sql-encoding.js` | Record bounded corruption counts in the immutable replacement snapshots |
| `scripts/checks/database-integrity.mjs` | Canonical LF SHA-256 inventory and target-history verification; seed planning |
| `scripts/checks/database-policy.mjs`, `database-review-policy.mjs` | PG17 AST safety checks; hash-bound trusted review exceptions |
| `scripts/checks/database-concurrency.mjs` | Paginated read-only parallel-PR timestamp conflict checks |
| `scripts/checks/database-container.mjs` | Disposable, unexposed Supabase-compatible PG17 lifecycle and minimal platform bootstrap |
| `scripts/checks/database-ci.mjs`, `database-state.mjs` | Fresh/upgrade execution, engine no-op, dependency/constraint/sequence checks and stable data fingerprints |
| `scripts/checks/database-seed-metrics.mjs` | Temporary record counters for inserts, updates, skips and rolled-back attempts |
| `scripts/checks/database-historical-policy.mjs` | Snapshot-bound historical exception verification |
| `scripts/checks/database-ci.test.mjs`, `database-execution.test.mjs` | Positive/negative static, Git, workflow-contract and actual PG17 regression tests |
| `scripts/checks/database-tools/package*.json` | Dedicated pinned parser/Squawk dependency inventory and integrity lockfile |
| `database-ci/integrity.json` | Checksums and execution policy for 25 migrations and eight approved seed/manual SQL files |
| `database-ci/historical-exceptions.json`, `reviewed-exceptions.json`, `squawk.toml` | Narrow trusted policy; no candidate-controlled suppressions |
| `database-ci/audit.mjs`, `local-execution-report.json` | Repeatable local bootstrap audit and sanitized actual execution evidence |
| `database-ci/OPERATIONS.md`, `PR.md`, this report | Governance/bootstrap procedure, PR draft and requirement-by-requirement results |

No application code, historical migration SQL or seed SQL was changed. Existing
frontend deployment and unrelated CI configuration were preserved.

## A. Migration integrity

| ID | Requirement | Status | Evidence/limit |
| --- | --- | --- | --- |
| A1 | Protect merged files from deletion/modification/rename | PASS | Exact-target Git comparison, content checks and real Git fixture tests |
| A2 | Store trusted SHA-256 records | PASS | Reviewed-bootstrap inventory, canonical LF bytes; all other bytes significant |
| A3 | Protect checksum records from regeneration/modification | PARTIAL | Target manifest comparison rejects tampering; live reviewer/workflow governance is not active |
| A4 | Duplicate timestamps across parallel PRs | PASS | Paginated API implementation; positive/negative API fixtures; final target check closes merge races |
| A5 | Compare against latest target timestamp | PASS | Exact-target comparison and conflicting-timestamp Git tests |
| A6 | Revalidate final merge candidate ordering | PARTIAL | Merge checkout and merge-group configuration tested; live required workflow/merge freshness not enabled |
| A7 | Transaction compatibility | PASS | PG17 parsing plus actual atomic execution and rollback cases |
| A8 | Lock/statement timeout policy | PASS | New SQL gets 5s/120s defaults; only tighter settings allowed; actual timeout tests |
| A9 | Detect nontransactional operations | PASS | AST rules and PG17 execution reject incompatible operations |
| A10 | Function/trigger/view/table/constraint dependencies | PASS | Fresh chain and explicit missing/valid dependency cases; no required function-lint extension |
| A11 | Preserve encoding checks | PASS | Existing mojibake check retained; new UTF-8 rejection; bounded historical exceptions tested |
| A12 | Unsafe sequences and identity conflicts | PASS | Catalog checks, explicit-ID/identity conflict and sequence synchronization tests |
| A13 | Intended rerun behavior | PASS | Migration engine rerun is a verified no-op; SQL files are not blindly reapplied |
| A14 | Complete ordered chain | PASS | Target prefix and complete standard history-table comparison; all 25 migrations execute |

## B. Seed integrity and execution

| ID | Requirement | Status | Evidence/limit |
| --- | --- | --- | --- |
| B1 | Protect approved seed deletion/modification/rename | PASS | Target Git and checksum checks; all operations tested |
| B2 | SHA-256 approved seeds | PASS | Snapshot/incremental/manual records; record tampering tested |
| B3 | Distinguish initial/incremental | PASS | Explicit manifest kind and rerun policy |
| B4 | Preserve environment directories | PASS | Existing DEV, production and manual locations retained |
| B5 | Deterministic ordering | PASS | Sorted plans, contiguous initial parts, unique incremental versions; nested new SQL rejected |
| B6 | Parent-child dependencies | PASS | Actual imports, ordered valid fixture and missing-parent negative case |
| B7 | Duplicate PK/unique values | PASS | PostgreSQL constraint enforcement with duplicate fixtures |
| B8 | Foreign keys | PASS | Post-import probes catch replica-mode imports; known 81-row exception is checksum/count-bound |
| B9 | ON CONFLICT/upserts | PASS | Insert/update/skip execution and exact reporting tests |
| B10 | Sequence synchronization after explicit IDs | PASS | Unsafe state detected, explicit synchronization fixture succeeds; no automatic repair |
| B11 | Transactions/partial failure | PASS | Runner-owned transaction for new scripts; explicit-commit escape is stripped; failed-import rollback tested |
| B12 | Repeatable vs one-time | PASS | Metadata, repeated incremental scripts and deliberate non-idempotent snapshot test |
| B13 | Do not force snapshot idempotence | PASS | Snapshots run once; rerunning a non-idempotent snapshot is tested as an expected failure |
| B14 | Prevent cross-environment execution | PASS | Explicit environment plan and runner path guard; positive/negative tests |
| B15 | Credentials/tokens/passwords/sensitive production data | PARTIAL | AST credential fields, token/key patterns and non-synthetic email rejection tested; arbitrary sensitive business data still requires schema-owner review |
| B16 | Inserted/updated/skipped/failed report | PASS | Temporary counters distinguish upsert behavior and rolled-back observed attempts; no SQL values logged |
| B17 | No automatic full imports to shared databases | PASS | No database URL accepted; no network, published ports or host volumes; only owned disposable containers |

## C. CI security

| ID | Requirement | Status | Evidence/limit |
| --- | --- | --- | --- |
| C1 | --no-verify cannot bypass mandatory GitHub validation | FAIL | Hook-bypass rejection tested locally, but live DEV/QA/production rules require no database checks |
| C2 | skip-ci cannot bypass required checks | FAIL | Proposed required-check policy blocks missing results; live required checks are absent |
| C3 | Protect validators/lockfiles/workflows/CODEOWNERS | PARTIAL | Ownership entries added; effective rules do not require CODEOWNER review |
| C4 | Validate actual PR merge candidate | PARTIAL | GitHub merge candidate's tree matches locally tested tree; existing lint passes; mandatory execution stops at missing target bootstrap |
| C5 | PR cannot validate itself with altered tooling | BLOCKED | Validator checkout is isolated to target; workflow-definition identity still needs stronger external governance |
| C6 | Revalidate new commits | PARTIAL | PR workflow observed; synchronize/merge-group triggers configured; complete server-side validation awaits trusted bootstrap |
| C7 | Fresh approval after schema/seed changes | FAIL | Live stale-approval dismissal and latest-push approval are both false |
| C8 | Parallel PR conflicts | PARTIAL | Detection and race-closing target checks implemented/tested; live enforcement awaits bootstrap/protection |
| C9 | Missing/skipped mandatory checks block merge | FAIL | Aggregate rejects skipped/failed jobs; live branches do not require that aggregate or its checks |
| C10 | Required checks have trusted workflow origin | BLOCKED | No source-bound organization-required workflow; observed organization plan is Free |

No live rules were changed. Public repository rulesets are available on Free;
organization-level rulesets require Team/Enterprise, and workflow-source rules are
documented under Enterprise Cloud. The observed Free setup lacks that guarantee.
Requiring a check name or only the Actions app does not prove workflow identity.
The current non-admin credential cannot activate the proposed protection policy.
See the linked GitHub sources and concrete configuration in `OPERATIONS.md`.

## D. Supabase compatibility

| ID | Requirement | Status | Evidence/limit |
| --- | --- | --- | --- |
| D1 | PostgreSQL 17 | PASS | Actual server version checked; image 17.6.1.143 pinned by verified digest |
| D2 | Required extension/role/schema order | PASS | Image roles/schemas, pg_cron template preparation, webhook audit schema/sequence, helpers, baseline, then chain |
| D3 | Custom SSO | PASS | No app/SSO changes; claims-based helper behavior tested |
| D4 | GoTrue stays disabled | PASS | Existing config unchanged; no GoTrue service started |
| D5 | auth.uid()/auth.jwt() | PASS | Claims and legacy-sub compatible disposable helpers; actual claim extraction tests |
| D6 | No mandatory RLS | PASS | No RLS requirement introduced; fixtures without RLS execute |
| D7 | Internal schemas/history protected | PASS | AST/table/function/schema tests; normal standard migration history maintained only by the runner |
| D8 | Historical inconsistencies preserved/documented | PASS | Exactly 81 existing orphan rows per snapshot retained; mojibake allowances DEV=1, production=2 lines |
| D9 | No silent unrelated repairs | PASS | Fingerprints/count comparisons; no repair/synchronization commands against project data |

The Supabase image includes minimal auth schema objects but not GoTrue. The local
bootstrap supplies compatible claim helpers. DEV also needs the standard webhook
audit table/sequence installed separately by Supabase's CLI/Docker bootstrap;
the original seed SQL remains unchanged. The hooks-table definition follows
[Supabase's bootstrap source](https://github.com/supabase/supabase/blob/master/docker/volumes/db/webhooks.sql).

## E. Testing and scope

| ID | Requirement | Status | Evidence/limit |
| --- | --- | --- | --- |
| E1 | Positive/negative tests for new rules | PARTIAL | 94 local tests pass; live workflow-identity, skip-directive and approval enforcement cannot be verified under current governance |
| E2 | Initial/incremental/order/sequence/conflict/rollback/checksum/deletion/modification/concurrency cases | PASS | Git fixtures, mocked paginated API boundary and actual PostgreSQL 17 execution |
| E3 | All database tests use disposable PostgreSQL 17 | PASS | Same digest-pinned isolated container runner; static/Git tests require no database |
| E4 | No shared DEV/QA/production database access | PASS | No URLs/ports/volumes; network disabled; remote seed utility never invoked |
| E5 | Status for every requirement | PASS | A1–D9 and E1–E7 tables in this report |
| E6 | No historical SQL/app/unrelated check changes | PASS | Scoped Git diff; deployment job preserved |
| E7 | No CD/backups/drift/remote deployment | PASS | Not implemented or activated |

## Actual verification results

- Dedicated locked dependency install with lifecycle scripts disabled: PASS.
- `node --test scripts/checks/validate-database.test.mjs scripts/checks/database-ci.test.mjs scripts/checks/database-execution.test.mjs`: **94 passed, 0 failed, 0 skipped**.
- Full local bootstrap/static audit: PASS.
- All 25 historical migrations on fresh PG17, complete history and engine no-op: PASS.
- DEV snapshot (79,913 inserted records including incremental seed), repeatable incremental execution, constraint/sequence checks and upgrade/no-op: PASS.
- Production snapshot (43,248 inserted records including incremental seed), repeatable incremental execution, constraint/sequence checks and upgrade/no-op: PASS.
- Known foreign-key orphan count remains exactly 81 in both environment tests; no unsafe public sequence states detected.
- Squawk pinned version and positive/negative blocking tests: PASS; all default rules remain enabled.
- Hooks: staged index vs unstaged malicious SQL, multiple outgoing refs, target tampering and bypass-followed-by-server-validator rejection: PASS.
- Workflow YAML parsing and scoped whitespace/diff checks: PASS.
- Live GitHub database workflow execution: FAIL as expected at `Verify trusted bootstrap`; QA lacks the reviewed target tooling. The aggregate also fails, rather than accepting skipped validation.
- Live branch protection acceptance: FAIL as documented in section C; approval/configuration and plan support are required.

The exact record counts and sanitized per-file results are in
`local-execution-report.json`. A seeded synthetic upgrade exercises a newly added
migration; the full repository audit exercises its current unchanged target chain.
New workflow tooling is Node 24.13.0, matching the locally verified runtime.

## Remaining blockers and publication

The QA bootstrap PRs were not merged. Bootstrap each target independently, keeping
DEV's own checksum inventory and history. Do not merge QA history into DEV. Do not
merge this change or claim mandatory CI enforcement before resolving the live
requirements in section C. `OPERATIONS.md` contains the exact settings and approval
procedure. `PR.md` contains the prepared review description.

No shared database, remote database, VPS, repository protection setting or existing
SQL file was modified. No deployment or merge was performed.

## Published PR and server-side evidence

[Draft PR #1829](https://github.com/Rareminds-eym/skillpassport/pull/1829) targets
`qa-environment`. Initial implementation commit: `af76185176ecfda3ceebb2b428c7f89eedb26495`.
The GitHub merge candidate `8e5495260f777dbc7491238cc7498244e69a9c71` and that
commit have the same tree, `6c2ec7e914d7ec8cd7d9b78d6f65c88468baf4d9`.

The initial [GitHub CI run](https://github.com/Rareminds-eym/skillpassport/actions/runs/51513126344)
passed `lint-and-validate`. All four new database jobs failed at the missing
trusted bootstrap; `database-required` also failed, and deployment was skipped.
The follow-up finalizer writes an explicit BLOCKED artifact when initialization
prevents validation, and accepts only a PASS report. Positive/negative tests
exercise that workflow code. Neither candidate tooling nor an insecure bootstrap
flag was used to make those checks green.
