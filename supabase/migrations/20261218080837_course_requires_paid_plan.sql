-- Courses: replace the legacy access tier (plan_type: freemium|basic|professional|premium)
-- with a single flag. The legacy tiers named plans that no longer exist; access now comes
-- from the subscriber's published plan grants (course_lte_assignments).
--   freemium / untagged            -> requires_paid_plan = false
--   basic / professional / premium -> requires_paid_plan = true

DROP INDEX IF EXISTS "public"."idx_courses_plan_type";

ALTER TABLE "public"."courses"
  ALTER COLUMN "plan_type" TYPE boolean
  USING coalesce("plan_type"::text IN ('basic', 'professional', 'premium'), false);

ALTER TABLE "public"."courses" RENAME COLUMN "plan_type" TO "requires_paid_plan";

ALTER TABLE "public"."courses"
  ALTER COLUMN "requires_paid_plan" SET DEFAULT false,
  ALTER COLUMN "requires_paid_plan" SET NOT NULL;

COMMENT ON COLUMN "public"."courses"."requires_paid_plan" IS
  'True when the course opens only for subscribers whose plan grants course access (course_lte_assignments).';

DROP TYPE "public"."plan_type";
