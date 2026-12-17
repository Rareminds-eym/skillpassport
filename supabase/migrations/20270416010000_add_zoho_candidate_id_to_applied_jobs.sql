-- ZOHO-WEBHOOK-01: link applied_jobs rows created via the Zoho Recruit
-- candidate-application webhook back to the Zoho Candidate they came from.
--
-- Zoho's Candidates module is one record per *person*, reused across every
-- job that person applies to, so zoho_candidate_id alone is not unique per
-- application. The natural key for "one application" is the pair
-- (zoho_candidate_id, opportunity_id). The unique index below is partial so
-- it only constrains Zoho-sourced rows and never affects applications
-- created directly inside SkillPassport (zoho_candidate_id IS NULL there).

ALTER TABLE "public"."applied_jobs"
  ADD COLUMN "zoho_candidate_id" "text";

CREATE UNIQUE INDEX "applied_jobs_zoho_candidate_opportunity_uidx"
  ON "public"."applied_jobs" ("zoho_candidate_id", "opportunity_id")
  WHERE "zoho_candidate_id" IS NOT NULL;
