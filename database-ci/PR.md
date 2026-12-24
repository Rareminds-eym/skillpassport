Title: Extend migration and seed CI integrity checks on disposable PostgreSQL 17

Historical seeds currently lack the same immutability protection as migrations,
and PR validation executes candidate tooling. Add a reviewed SHA-256 inventory,
target-sourced validators, PostgreSQL-aware SQL policies, pinned Squawk checks,
merge-candidate/merge-group validation, and isolated PostgreSQL 17 execution.
Extend existing hooks and CODEOWNERS while preserving migration/seed SQL,
application code, custom SSO, and disabled GoTrue.

Validation: 92 tests pass, including actual PostgreSQL 17 positive/negative cases.
All 25 migrations pass a fresh database run. DEV and production snapshots,
incremental seed reruns, sequence checks and upgrade/no-op tests also pass.
The 81 pre-existing orphan rows in each environment are documented and retained;
SQL files and application code are unchanged.

This draft is blocked on governance and the reviewed, branch-specific trusted
bootstrap. PRs #1809 and #1806 are closed and unmerged. Live DEV/QA rules require
neither database checks nor fresh CODEOWNER approval; production has no effective
branch rules. Current organization plan is Free, so trusted workflow-source
enforcement also needs supported governance. Missing target validators fail closed
in this PR's new workflow; candidate validators do not approve their own bootstrap.

`database-ci/VERIFICATION.md` reports PASS/FAIL/PARTIAL/BLOCKED for every requirement.
`database-ci/OPERATIONS.md` contains the concrete activation procedure and required
settings. No remote deployment, live branch-protection change or PR merge is included.
