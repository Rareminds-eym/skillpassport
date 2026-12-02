-- ============================================================================
-- Migration: Add metadata column to courses table for initiative support
-- 
-- Purpose: Enable course-specific certificate types for initiatives like
--          100k Learners and 100k Educators
-- 
-- Features:
--   1. Adds metadata JSONB column to courses table
--   2. Adds CHECK constraint for data validation
--   3. Adds documentation comment
-- ============================================================================

-- 1. Add metadata column to courses table
ALTER TABLE courses 
ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb;

-- 2. Add CHECK constraint to ensure only valid initiative values
ALTER TABLE courses 
ADD CONSTRAINT check_initiative_values 
CHECK (
  (metadata->>'initiative') IS NULL OR 
  (metadata->>'initiative') IN ('100k_learners', '100k_educators')
);

-- 3. Add documentation comment
COMMENT ON COLUMN courses.metadata IS 
'Course metadata including initiative marking. Use "initiative" field to mark courses as part of special initiatives (e.g., "100k_learners", "100k_educators") which determines the certificate template used for completion.';

-- ============================================================================
-- Example Usage (Commented - For Reference Only)
-- ============================================================================

/*
-- Mark a course as part of 100k Learners initiative
UPDATE courses 
SET metadata = jsonb_set(
  COALESCE(metadata, '{}'::jsonb),
  '{initiative}',
  '"100k_learners"',
  true
)
WHERE course_id = 'course-uuid-here';

-- Mark a course as part of 100k Educators initiative
UPDATE courses 
SET metadata = jsonb_set(
  COALESCE(metadata, '{}'::jsonb),
  '{initiative}',
  '"100k_educators"',
  true
)
WHERE course_id = 'course-uuid-here';

-- Query courses with initiative
SELECT 
  course_id,
  title,
  course_type,
  metadata->>'initiative' as initiative
FROM courses
WHERE metadata->>'initiative' IS NOT NULL;

-- Certificate template logic (metadata-only approach)
SELECT 
  course_id,
  title,
  course_type,
  metadata->>'initiative' as initiative,
  CASE 
    WHEN metadata->>'initiative' = '100k_learners' THEN '100k Learners Certificate'
    WHEN metadata->>'initiative' = '100k_educators' THEN '100k Educators Certificate'
    ELSE 'Standard Certificate'
  END as certificate_type,
  CASE 
    WHEN course_type = 'webinar' THEN 'OF PARTICIPATION'
    ELSE 'OF COMPLETION'
  END as certificate_subtype
FROM courses
LIMIT 10;
*/

