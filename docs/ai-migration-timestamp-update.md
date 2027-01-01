# AI migration timestamp update

Six branch-specific AI migrations were regenerated with Supabase CLI on 2027-01-01. SQL contents and dependency order are unchanged. The new timestamps follow the latest tracked QA migration, 20261226063224_fix_school_exam_attendance_notification_role_lookup.sql.

| Previous filename | CLI-generated filename |
| --- | --- |
| 20270422000000_message_notification_delivery_integrity.sql | QA version retained: [20261222000001_message_notification_delivery_integrity.sql](../supabase/migrations/20261222000001_message_notification_delivery_integrity.sql) |
| 20270422000001_remove_career_ai_quota.sql | [20270101051529_remove_career_ai_quota.sql](../supabase/migrations/20270101051529_remove_career_ai_quota.sql) |
| 20270422000002_career_ai_turn_intents.sql | [20270101051535_career_ai_turn_intents.sql](../supabase/migrations/20270101051535_career_ai_turn_intents.sql) |
| 20270422000003_credit_accounts_cache.sql | [20270101051540_credit_accounts_cache.sql](../supabase/migrations/20270101051540_credit_accounts_cache.sql) |
| 20270422000004_credit_cache_monotonic.sql | [20270101051546_credit_cache_monotonic.sql](../supabase/migrations/20270101051546_credit_cache_monotonic.sql) |
| 20270422000005_admin_course_ai_access.sql | [20270101051552_admin_course_ai_access.sql](../supabase/migrations/20270101051552_admin_course_ai_access.sql) |
| 20270422000006_archive_retired_credit_cache.sql | [20270101051558_archive_retired_credit_cache.sql](../supabase/migrations/20270101051558_archive_retired_credit_cache.sql) |


Updated scripts/test-course-ai-db.mjs and the cross-repository SSO wallet test to use the new paths.

No database migrations, resets, history repairs or deployments were performed. Already-applied versions require migration history reconciliation before renamed files are applied.

## Validation

- All seven SQL blobs match HEAD exactly; new timestamps are unique and follow tracked QA.
- Wallet SQL suite: 33/33 passed, including SkillPassport cache archive coverage.
- Course AI database test script syntax and git diff whitespace checks passed. The Docker-based course AI suite was not executed.

Merge resolution: retained QA migration filename and contents for notification delivery integrity; removed the duplicate CLI-renamed copy. The six AI migration timestamps remain unchanged.
