# Migration and seed CI verification

## Trusted bootstrap/report failure investigation — latest local result

**Overall: PARTIAL / actual-target bootstrap: BLOCKED.** This task is not fully
done: actual QA cannot run the current validators until a separately reviewed
compatible bootstrap is approved and merged. No such merge, commit, push, PR edit,
workflow dispatch, protection change or deployment was performed here.

### Root causes verified independently

**Bootstrap:** the workflow correctly resolves PR base SHA
`1c3f0d35f68c126008054ed6f7a61bc23e0251ca` and checks out the repository root
into `trusted/`. Thus the expected entrypoint is
`trusted/scripts/checks/database-ci.mjs`, with dependencies under
`trusted/scripts/checks/database-tools/` and policy files under
`trusted/database-ci/`. There is no extra nested project directory to correct.
The target tree simply does not contain this toolchain. Twenty required paths
are absent, including its checksum inventory, parser/Squawk manifests and lock,
canonical config, runtime modules and tests. The full list and Git refs are in
`bootstrap-audit.json` and `bootstrap-fix-checks.json`.

GitHub connector reinspection confirms #1809 is closed and unmerged; #1829 is
still open and draft. #1809 supplied a different 11-file toolchain using
`database-safety.mjs`, `execute-database.mjs`, and Supabase CLI dependencies.
It does not supply #1829's `database-ci.mjs`/policy/inventory architecture.
Its unchanged merge is neither authorized nor sufficient. A changed checkout
path, candidate-code fallback, copied PR scripts or disabled guard would conceal
the problem and is not used.

**Report finalizer:** the published code successfully wrote a BLOCKED JSON
report, then deliberately called `process.exit(1)` for any non-PASS status.
The successful artifact publication confirms report generation was not the
failure. The failed bootstrap caused skipped validation, a missing source report,
and that intentional status exit. This was not an independently observed JSON,
artifact-path, or environment-variable failure. The prior minimal finalizer did
not validate commit identity or distinguish unstarted validation from a failed
validation attempt.

### Small secure local fixes

- Bootstrap diagnostics now explicitly name missing target tooling and the
  required reviewed QA bootstrap; no candidate fallback is added.
- `database-bootstrap.mjs` retains the complete regular-file/no-symlink contract
  and now checks dependency manifest/lockfile JSON, v3 lock format, exact versions,
  matching root/package records, npm registry URLs and SHA-512 integrity. Runtime
  dependency installation remains `npm ci --ignore-scripts --no-audit --no-fund
  --userconfig /dev/null` from the **trusted** checkout.
- Outcome IDs identify bootstrap, dependencies, tests, conflict audit and actual
  validation. Report generation and required PASS enforcement are separate steps.
  A successfully generated BLOCKED/FAIL/NOT RUN report no longer makes the
  generation step look broken. An independent always-running gate still rejects
  every non-PASS result and requires successful validation/report outcomes.
- Report generation remains inline workflow infrastructure, so it can report
  missing bootstrap without importing a missing target script or executing
  candidate bootstrap code. It records source commit identities and prerequisite
  outcomes, preserves valid validator results under `result`, validates mode,
  required fields, status enum and exact base/candidate identity, and rewrites
  malformed/missing/contradictory reports as FAIL. It never interprets skipped
  validation as PASS. Workflow-definition governance remains an external blocker.
- Status meanings: PASS = successful validation with matching complete report and
  required tests; FAIL = executed failure or invalid/missing executed-result
  report; BLOCKED = prerequisite failure; NOT RUN = validation was not attempted.
  A BLOCKED report also records `validationStatus: NOT RUN` for skipped validation.

### Commands and individual results

| Check / command | Status | Result |
| --- | --- | --- |
| `node --test scripts/checks/validate-database.test.mjs scripts/checks/database-ci.test.mjs scripts/checks/database-execution.test.mjs` | PASS | **100 passed, 0 failed, 0 skipped**; includes PostgreSQL 17 positive/negative and new report/dependency tests |
| `node scripts/checks/database-bootstrap.mjs .` | PASS | Local proposed contract has every file and valid locked dependencies; this is **not** a trusted QA certification |
| Git-tree bootstrap inspection of QA and #1809 | BLOCKED | Actual QA lacks 20 required paths; #1809 has incompatible architecture |
| Trusted validator tests on actual QA | BLOCKED | Missing target toolchain; candidate implementation tests above are local evidence only |
| `node scripts/checks/database-concurrency.mjs <root> <QA SHA>` | PASS | No new migration timestamps in #1829; no comparison needed. Positive/negative parallel-PR fixtures also pass |
| Candidate validation using actual trusted QA code | BLOCKED | Entrypoint does not exist; not attempted through candidate fallback |
| Local missing-target-manifest guard probe | PASS | Exits 1 with the exact reviewed-bootstrap-required error; explicitly not counted as trusted execution |
| Report generation and PASS gate | PASS | Success, failed/skipped prerequisites, NOT RUN, invalid mode/JSON/fields, missing result, wrong SHA and contradictory PASS tested |
| Existing Squawk suppression and rollback protection | PASS | Regression cases retained; no safety rules globally suppressed |
| `node database-ci/audit.mjs --base origin/qa-environment --execute` | PASS | Local full-chain/snapshot/upgrade evidence, distinct from trusted CI execution |
| Published GitHub run `51513981643` | BLOCKED | Connector confirms bootstrap failure, skipped tests/validation, successful reports and failed required aggregate; it does not include these unpushed changes |

The last completed full local audit is recorded in `local-execution-report.json`:
25 migrations and fresh no-op, separate DEV/production seed databases, incremental
reruns, constraint/dependency/sequence checks and existing-data upgrade checks.
No shared database is involved. The known 81 orphan rows per environment remain
unchanged. Cleanup is verified by the database tests and Docker inspection.

### Files changed for this request

`.github/workflows/ci.yml`, `scripts/checks/database-bootstrap.mjs`,
`scripts/checks/database-ci.test.mjs`, `database-ci/bootstrap-fix-checks.json`,
`database-ci/local-execution-report.json`, `database-ci/OPERATIONS.md`, and this report. Earlier local
continuation changes are preserved and listed in the following section; they
have not been staged, committed or pushed.

### Required governance / readiness for another run

Require these exact check names: `migration-validation`, `seed-validation`,
`squawk-validation`, `database-execution`, and `database-required`. Require
CODEOWNER approval, fresh approval after relevant changes, strict up-to-date
merge/queue validation, restricted direct/force pushes/deletion and unauthorized
bypasses, plus a trusted workflow source. Keep the PR as draft until those
mandatory criteria pass; draft-to-ready must be reviewed by authorized maintainers
and must not bypass approvals or required checks. Free public repository basic
rulesets do not by themselves establish required workflow-source identity.
The earlier verified branch rules/plan limitations remain recorded below.

**Ready for another green CI run: BLOCKED.** Rerunning against unchanged QA will
still fail correctly. First prepare a compatible tooling-only QA bootstrap using
the complete contract, have schema owners review it and explicitly approve its
merge, then refresh #1829 against that target and run new CI. Do not merge #1809
unchanged and do not use local inspection as approval. All fixes in this task are
local and await explicit permission before any publication.

## Continuation audit — local changes awaiting approval

This section supersedes the earlier published implementation results below.
PR #1829 remains a draft at `fc27d4d601bb472aaafda90d78f0707c18548a2a`.
Continuation changes are **uncommitted and unpushed**. No remote PR, repository
setting, deployment or shared database was changed during this continuation.

| Requested area | Status | Current evidence |
| --- | --- | --- |
| Trusted bootstrap status | BLOCKED | #1809 is closed, unmerged, and has only a COMMENTED review; no approval was observed |
| Exact QA tooling inventory | PASS | `bootstrap-audit.json` lists every missing runtime/config/test file against QA and #1809's actual head |
| Target validator isolation | PASS | Candidate files cannot substitute for the trusted checkout; complete bootstrap contract checks regular files and rejects symlinked parents |
| Revalidate after approved bootstrap merge | BLOCKED | The prerequisite merge has not happened; guard remains active |
| Squawk configuration/version/PG17 | PASS | Canonical root `.squawk.toml`, pinned 2.75.0 lockfile/platform packages, explicit PostgreSQL 17 and transaction settings |
| Squawk safety severity/exclusions | PASS | Findings remain blocking; no excluded rules or paths; timeout rules explicitly enabled |
| Squawk local/CI parity | PASS | Hooks, local audit and GitHub runner use the same wrapper and trusted config path |
| Squawk suppression handling | PASS | Actual ignore-file, ignore-rule and transaction-override comments blocked; matching literal text allowed |
| Nontransactional migrations | PASS | Concurrent indexes and other incompatible operations rejected; no nontransactional execution bypass |
| Historical baseline/new migration lint selection | PASS | Only target-new migrations are linted; no blanket baseline/path glob suppression |
| Migration filenames/timestamps/duplicates/order | PASS | Existing positive/negative Git tests retained |
| Deletion/modification/rename/baseline/checksums | PASS | Git target comparisons and SHA-256 regression cases retained; governance remains separately blocked |
| PostgreSQL syntax/dangerous commands | PASS | Parser and execution tests retained; internal sequence targets cannot use the review-exception path |
| Incremental data migrations | PASS | Explicit per-table/operation/column/reason/maxRows policy; transactional budgets, rollback/history checks and undeclared-data preservation tests |
| Seed ordering/isolation/immutability/checksums | PASS | Existing ordering, environment, policy and tampering tests retained |
| Seed duplicates/FKs/sequences | PASS | Real PostgreSQL constraints and sequence probes; historical 81-row FK exception preserved exactly |
| Initial/incremental/rerun/rollback behavior | PASS | One-time snapshots, repeatable increments, partial import rollback and report counts verified |
| Fresh PostgreSQL 17 chain/history/rerun | PASS | All 25 migrations, valid indexes, FK and sequence probes; fresh chain engine rerun is a no-op |
| Existing upgrade and separate DEV/production databases | PASS | Full audit against latest QA target passes; synthetic new schema/data migrations exercise upgrade behavior |
| Resource cleanup | PASS | Owned containers removed; temporary migration files and preservation schemas cleaned; failure cleanup tested |
| Actual published merge-candidate workflow | PARTIAL | Published run executes PR merge checkout but stops at trusted bootstrap; local continuation has not been published |
| Required checks / --no-verify / skip-ci merge blocking | FAIL | Live required database status checks are absent; workflows cannot enforce merge protection by themselves |
| Protected validators/workflows/CODEOWNERS | PARTIAL | Ownership patterns include canonical Squawk and tooling; live CODEOWNER review is false |
| Fresh approval | FAIL | Dismiss-stale-review and latest-push approval settings remain false |
| Parallel PR conflict detection | PARTIAL | Implementation/tests retained; mandatory server enforcement awaits bootstrap and branch rules |
| Missing/skipped jobs fail closed | PASS | Published aggregate failed after bootstrap failures; BLOCKED artifacts uploaded for all four jobs |
| Trusted check source | BLOCKED | Observed checks originate from GitHub Actions app 15368; no source-bound required-workflow governance is active |
| Actual GitHub plan | PASS | Read-only API confirms public repo, organization Free, non-admin credential; basic public repo rulesets are supported |
| Scope preservation | PASS | Historical SQL, app code, SSO, disabled GoTrue and unrelated deployment job untouched; no CD/function-lint/RLS requirements added |

### Bootstrap compatibility finding

Latest QA is still `1c3f0d35f68c126008054ed6f7a61bc23e0251ca`. Its tree lacks
the dedicated dependency manifests, canonical Squawk configuration, all three
database policy/inventory JSON files, and the new database runtime/test modules.
The complete 20-path list is in `bootstrap-audit.json`.

#1809 head `94e5097b6f93cf76b8967b7f5ec9e18590f7d7e0` uses a different
implementation (`database-safety.mjs`, `execute-database.mjs`, and different tests).
It lacks 17 paths required by the continuation contract. Therefore approving and
merging #1809 unchanged would **not** unblock #1829. Schema owners must review a
compatible bootstrap first; no merge is authorized here. DEV must still receive
its own history-preserving inventory, never QA's history.

The mandatory `database-ci.mjs` entrypoint no longer accepts a bootstrap-audit
mode. The separate local audit refuses GitHub Actions execution. Local auditing
against a missing target manifest is evidence for review, not a trusted CI PASS.

### Squawk review

The previous comments-only `database-ci/squawk.toml` moved to root `.squawk.toml`.
It explicitly sets `pg_version="17.0"`, `assume_in_transaction=true`, empty
`excluded_rules`/`excluded_paths`, and includes lock/statement timeout rules.
The shared wrapper supplies the execution runner's timeout prefix. It does not
read candidate config or accept rule exclusions. Official Squawk documents its
configuration and real suppression syntax in its [CLI documentation](https://squawkhq.com/docs/cli/).

### Files changed in this continuation

- `.squawk.toml` added; `database-ci/squawk.toml` removed: one explicit canonical configuration.
- `.github/workflows/ci.yml`, `.github/CODEOWNERS`: complete trusted bootstrap verification and Squawk ownership.
- `scripts/checks/database-bootstrap.mjs` added: auditable complete target-file contract.
- `scripts/checks/database-data-changes.mjs` added: declared data scopes, same-transaction row budgets, protected-data snapshots and cleanup.
- `scripts/checks/database-ci.mjs`, `database-hook.mjs`, `database-policy.mjs`, `validate-database.js`: shared Squawk enforcement, incremental DML support, internal-sequence protection and removal of the CI bootstrap bypass mode.
- `scripts/checks/database-ci.test.mjs`, `database-execution.test.mjs`: new positive/negative cases and cleanup assertions.
- `database-ci/audit.mjs`: explicit target ref, working-tree provenance, Squawk checks, and refusal to act as GitHub validation.
- `database-ci/bootstrap-audit.json`, `github-verification.json`: sanitized read-only target/PR/rules/check-origin evidence.
- `database-ci/local-execution-report.json`, `OPERATIONS.md`, this report: refreshed execution evidence and instructions.

### GitHub verification and remaining configuration

`github-verification.json` records PR statuses, effective rules, check origins and
the completed published run. All four database jobs and their aggregate fail;
existing lint succeeds, deployment is skipped. Four BLOCKED reports upload
successfully. PR #1829 is open and draft. No re-run or remote write was requested.

DEV/QA still require only one PR approval and resolved threads; production has no
effective rules. An authorized administrator must configure required database
checks and their aggregate, expected app, strict merge freshness/queue,
CODEOWNER approval, stale approval dismissal, latest-push approval, and restricted
bypass/direct/force pushes/deletion. Source-bound workflow enforcement needs a
supported organization governance feature; it is not established by check names
or the Actions app. Public repository rulesets are supported on Free, whereas
organization-level rulesets require Team/Enterprise. Verify the specific required
workflow feature before selecting a plan; do not infer support from basic rulesets.
See [GitHub ruleset availability](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets)
and [organization rulesets](https://docs.github.com/en/organizations/managing-organization-settings/creating-rulesets-for-repositories-in-your-organization).

GitHub's [skip-directive documentation](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/skip-workflow-runs)
states skipped required checks stay pending. That prevents merging only when
required checks actually exist; live bypass protection therefore remains FAIL.
No live skip/bypass probe was performed because this continuation authorizes no
commits, pushes, PR writes or protection changes.

Final continuation regression command: `node --test scripts/checks/validate-database.test.mjs scripts/checks/database-ci.test.mjs scripts/checks/database-execution.test.mjs`:
**99 passed, 0 failed, 0 skipped**. The dedicated locked dependency reinstall,
workflow YAML parsing, unchanged deployment-job comparison, whitespace check,
empty index and unchanged historical SQL/application diff also pass. No owned
test containers remain after completion.

Full local execution against QA: PASS, including 79,913 DEV and 43,248 production
inserted records, incremental reruns, exact historical FK counts, sequence checks,
and migration no-op behavior. Overall remains **PARTIAL**, with bootstrap and governance
**BLOCKED**. Do not mark the draft ready or merge it.

## Earlier published implementation record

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


## QA integration investigation ? preservation-first follow-up

### Git status and preservation

Branch: `ci/database-integrity-hardening`. HEAD remains
`fc27d4d601bb472aaafda90d78f0707c18548a2a`. Initial status contained exactly 20 local
changes (modified, deleted and untracked). All existing file bytes and the
intentional deletion were recorded before fetch or documentation changes. A
byte-for-byte safety copy exists outside the repository at:

`C:\Users\Vishal\AppData\Local\Temp\sp-qa-integration-preserve-q1ppj_su`

No reset, clean, stash, checkout, merge, commit, push or discard was performed.
The only repository file changed by this follow-up is this report: its complete
previous contents remain intact as a prefix, with this section appended. All
other 19 initial paths remain byte-identical or retain their original deletion
state. The index remains untouched. Existing local fixes are preserved.

Initial paths/status:

```text
 M .github/CODEOWNERS
 M .github/workflows/ci.yml
 M database-ci/OPERATIONS.md
 M database-ci/VERIFICATION.md
 M database-ci/audit.mjs
 M database-ci/local-execution-report.json
 D database-ci/squawk.toml
 M scripts/checks/database-ci.mjs
 M scripts/checks/database-ci.test.mjs
 M scripts/checks/database-execution.test.mjs
 M scripts/checks/database-hook.mjs
 M scripts/checks/database-policy.mjs
 M scripts/checks/validate-database.js
?? .squawk.toml
?? database-ci/bootstrap-audit.json
?? database-ci/bootstrap-fix-checks.json
?? database-ci/continuation-checks.json
?? database-ci/github-verification.json
?? scripts/checks/database-bootstrap.mjs
?? scripts/checks/database-data-changes.mjs
```

### QA integration

`git fetch origin` completed successfully. QA remains
`1c3f0d35f68c126008054ed6f7a61bc23e0251ca`. `git merge-base --is-ancestor
origin/qa-environment HEAD` exits 0. `git log HEAD..origin/qa-environment
--oneline` is empty: **zero QA commits are missing**. The reverse comparison
lists precisely:

```text
fc27d4d60 Report blocked CI initialization and verify nested seed operations
af7618517 Extend database CI integrity and disposable PostgreSQL validation
```

Therefore `git pull origin qa-environment` returning Already up to date is
correct: QA is already an ancestor of the feature branch. The branches are not
identical; the feature branch is two commits ahead and additionally has local
working-tree changes. Repeating pull cannot publish feature-only validators to
QA or make untracked local files available to GitHub Actions. No integration
merge or rebase is necessary under the observed refs.

### Exact missing-file mapping

The initial 20 local changes and these 20 target-missing files are different
sets. All required files exist locally; 17 are committed on HEAD and three
(`.squawk.toml`, `database-bootstrap.mjs`, `database-data-changes.mjs`) exist only
in the untracked working tree. None exists in QA at another nested project
path. Git tree inspection, not assumptions about VS Code, produced this mapping.

| Required file | QA branch exists? | Current branch exists? | Expected CI path | Root cause |
| --- | --- | --- | --- | --- |
| `.squawk.toml` | No | Local only (untracked) | `trusted/.squawk.toml` | Unpublished local tooling absent from QA |
| `database-ci/integrity.json` | No | Committed + local | `trusted/database-ci/integrity.json` | Feature-only tooling absent from QA |
| `database-ci/historical-exceptions.json` | No | Committed + local | `trusted/database-ci/historical-exceptions.json` | Feature-only tooling absent from QA |
| `database-ci/reviewed-exceptions.json` | No | Committed + local | `trusted/database-ci/reviewed-exceptions.json` | Feature-only tooling absent from QA |
| `scripts/checks/database-bootstrap.mjs` | No | Local only (untracked) | `trusted/scripts/checks/database-bootstrap.mjs` | Unpublished local tooling absent from QA |
| `scripts/checks/database-ci.mjs` | No | Committed + local | `trusted/scripts/checks/database-ci.mjs` | Feature-only tooling absent from QA |
| `scripts/checks/database-ci.test.mjs` | No | Committed + local | `trusted/scripts/checks/database-ci.test.mjs` | Feature-only tooling absent from QA |
| `scripts/checks/database-concurrency.mjs` | No | Committed + local | `trusted/scripts/checks/database-concurrency.mjs` | Feature-only tooling absent from QA |
| `scripts/checks/database-container.mjs` | No | Committed + local | `trusted/scripts/checks/database-container.mjs` | Feature-only tooling absent from QA |
| `scripts/checks/database-data-changes.mjs` | No | Local only (untracked) | `trusted/scripts/checks/database-data-changes.mjs` | Unpublished local tooling absent from QA |
| `scripts/checks/database-execution.test.mjs` | No | Committed + local | `trusted/scripts/checks/database-execution.test.mjs` | Feature-only tooling absent from QA |
| `scripts/checks/database-historical-policy.mjs` | No | Committed + local | `trusted/scripts/checks/database-historical-policy.mjs` | Feature-only tooling absent from QA |
| `scripts/checks/database-hook.mjs` | No | Committed + local | `trusted/scripts/checks/database-hook.mjs` | Feature-only tooling absent from QA |
| `scripts/checks/database-integrity.mjs` | No | Committed + local | `trusted/scripts/checks/database-integrity.mjs` | Feature-only tooling absent from QA |
| `scripts/checks/database-policy.mjs` | No | Committed + local | `trusted/scripts/checks/database-policy.mjs` | Feature-only tooling absent from QA |
| `scripts/checks/database-review-policy.mjs` | No | Committed + local | `trusted/scripts/checks/database-review-policy.mjs` | Feature-only tooling absent from QA |
| `scripts/checks/database-seed-metrics.mjs` | No | Committed + local | `trusted/scripts/checks/database-seed-metrics.mjs` | Feature-only tooling absent from QA |
| `scripts/checks/database-state.mjs` | No | Committed + local | `trusted/scripts/checks/database-state.mjs` | Feature-only tooling absent from QA |
| `scripts/checks/database-tools/package.json` | No | Committed + local | `trusted/scripts/checks/database-tools/package.json` | Feature-only tooling absent from QA |
| `scripts/checks/database-tools/package-lock.json` | No | Committed + local | `trusted/scripts/checks/database-tools/package-lock.json` | Feature-only tooling absent from QA |

### Root cause and secure fix assessment

`actions/checkout` places the actual PR merge candidate in `candidate/`, then
checks out the exact target base SHA into `trusted/`. `trusted/` is a checkout
destination, not a directory that should exist in the developer's repository.
Repository-relative `scripts/checks/database-ci.mjs` correctly becomes
`trusted/scripts/checks/database-ci.mjs` in the runner. The checkout path is
already correct and was not changed in this follow-up.

QA has the older filename/history and encoding validators but lacks the new
runtime, inventories, policies, canonical Squawk configuration and dedicated
locked dependencies. The committed PR fails at its old entrypoint guard; the
local version deliberately checks the complete contract. Neither failure is
fixed by adding a second `trusted/` directory or pointing trusted validation at
`candidate/`. Existing local bootstrap diagnostics, regular-file/symlink checks,
exact dependency lock verification, outcome-aware reports and separate mandatory
PASS gate are retained without further code changes.

GitHub read-only reinspection confirms #1809 remains closed/unmerged and #1829
remains open/draft at the same HEAD and QA base. #1809's historical toolchain
uses incompatible entrypoints and cannot be copied or merged unchanged. The
remaining safe remedy is a separately reviewed compatible tooling-only QA
bootstrap, approved by the maintainers before merging, followed by validation
of #1829 against that actual target. This task does not authorize that merge.

### Validation results

| Check | Status | Evidence |
| --- | --- | --- |
| Regression/validator suite | PASS | 100 passed, 0 failed, 0 skipped; includes PostgreSQL 17 positive/negative, rollback, hooks and report tests |
| Local proposed bootstrap/files/dependency lock | PASS | Full working-tree contract and deterministic lock records verified |
| Actual trusted QA bootstrap/tests | BLOCKED | QA lacks the required entrypoints/dependencies; local evidence does not establish target trust |
| Fresh baseline/25 migrations/history/no-op | PASS | Full disposable PostgreSQL 17 run against the actual QA SHA |
| Separate DEV and production snapshots/upgrades | PASS | Both environments pass; original historical exceptions retained |
| Migration/seed integrity and sequence checks | PASS | Full static and execution audit; no SQL changed |
| Rollback/partial imports | PASS | Positive/negative real PostgreSQL test cases included in the full suite |
| Open-PR timestamp CLI | PASS | No new migrations in this PR; no timestamps require comparison; conflict fixtures pass |
| Candidate using actual trusted target code | BLOCKED | Actual target code absent; no candidate fallback attempted |
| Missing-target guard probe | PASS | Local probe rejects absent trusted manifest with exit 1; not represented as target validation |
| Mandatory report generation/status gate | PASS | PASS/FAIL/BLOCKED/NOT RUN and adversarial report cases verified |
| Workflow YAML/deployment preservation/diff | PASS | YAML parses; unrelated deployment job unchanged; whitespace check passes |
| Cleanup | PASS | Owned test containers removed; evidence stored outside repo |
| New GitHub Actions run | NOT RUN | No dispatch, push, commit or merge authorized/performed |

The report finalizer's positive/negative tests cover PASS, FAIL, BLOCKED and
NOT RUN, missing/malformed result JSON, missing fields/environment, wrong
commit identities, failed/skipped prerequisites and contradictory PASS results.
Reports publish from the runner workspace as `database-${mode}-report.json`;
validation is not successful merely because a report was generated. The separate
gate rejects non-PASS or unsuccessful validation/report outcomes.

Commands executed: requested git fetch/status/branch/log comparisons and
ancestry check; Git tree/bootstrap inspection; local bootstrap CLI; full three-file
Node regression suite; full disposable execution through the existing static,
Squawk and execution functions against the QA SHA; open-PR timestamp CLI; local
missing-target guard probe; YAML/deployment preservation check; git diff checks;
byte-hash preservation comparisons; Docker cleanup inspection. All generated
execution/test evidence was saved outside the repository in the preservation
directory, leaving existing report artifacts untouched.

### Remaining blockers and recommendation

Overall **PARTIAL**. Actual trusted QA bootstrap and candidate validation are
**BLOCKED**, not PASS. Existing required-check/approval/workflow-source governance
requirements remain outstanding; no live protection settings were changed.

It is safe in scope to rerun the validation workflow, but a green result is
**not expected** against unchanged QA: it must fail closed again. No workflow
was dispatched here. A useful passing rerun requires a compatible reviewed
bootstrap to land on QA with explicit approval, then a new merge-candidate
validation against that target. Keep #1829 a draft. Publishing these local
changes, merging either PR, and enabling enforcement all require separate
authorization. No shared database was accessed and no deployment occurred.
