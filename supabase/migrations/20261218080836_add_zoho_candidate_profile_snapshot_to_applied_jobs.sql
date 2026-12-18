-- ZOHO-WEBHOOK-01: store a snapshot of candidate-profile fields (expected
-- salary, experience, current job title) that Zoho sends alongside each
-- candidate-application webhook event, so the Applications page can display
-- them without a separate lookup. Nullable and additive only - does not
-- affect applications created directly inside SkillPassport.

ALTER TABLE "public"."applied_jobs"
  ADD COLUMN "zoho_candidate_profile" "jsonb";

COMMENT ON COLUMN "public"."applied_jobs"."zoho_candidate_profile" IS
  'Snapshot of candidate-profile fields from Zoho Recruit at the time of the most recent webhook event: { expected_salary, experience_years, current_job_title }. Null for applications not sourced from Zoho.';
