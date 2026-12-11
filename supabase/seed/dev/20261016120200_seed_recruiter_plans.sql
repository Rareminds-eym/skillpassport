-- Migration: Seed Features Catalog, Recruiter Plans & Entitlements
-- Source: skillpassport/skill_ecosystem_recruiter_subscription_model_final 1.md
-- Date: 2026-10-16

BEGIN;

-- ============================================================
-- 1. SEED FEATURES CATALOG
-- ============================================================
INSERT INTO public.features (feature_key, display_name, feature_type, category, description) VALUES
  ('active_job_posts', 'Active Job Posts', 'numeric_limit', 'hiring', 'Maximum number of simultaneously active published job vacancies.'),
  ('recruiter_seats', 'Recruiter Seats', 'numeric_limit', 'team', 'Number of team members with recruiter dashboard access.'),
  ('contact_unlocks', 'Contact Unlocks', 'metered', 'credits', 'Direct candidate contact access (email, phone, direct messaging).'),
  ('candidate_invites', 'Candidate Invites', 'metered', 'credits', 'Outreach invitations sent directly to matching talent.'),
  ('job_boost_credits', 'Job Boost Credits', 'metered', 'credits', 'Each credit boosts job visibility in the learner feed for a limited period (spec section 6).'),
  ('ai_credits', 'AI Shortlist Credits', 'metered', 'credits', 'Credits for generating AI role-specific candidate shortlists (spec section 6).'),
  ('featured_employer', 'Featured Employer', 'boolean', 'branding', 'Enhanced employer branding across candidate search and job listings (add-on grant).'),
  ('employer_profile', 'Employer Profile & Branding', 'boolean', 'branding', 'Company profile with logo, description, and website.'),
  ('candidate_search', 'Candidate Search & Discovery', 'boolean', 'sourcing', 'Search verified candidate database with basic filters.'),
  ('advanced_skill_filters', 'Advanced Skill & Portfolio Filters', 'boolean', 'sourcing', 'Filter by verified skill credentials, portfolio proof, and experience depth.'),
  ('readiness_score_view', 'Readiness Score View', 'boolean', 'evaluation', 'View candidate skill-readiness and benchmark scores.'),
  ('full_assessment_insights', 'Full Assessment & Psychometric Insights', 'boolean', 'evaluation', 'Detailed breakdown of candidate assessment test results and sub-skill metrics.'),
  ('ai_candidate_recommendations', 'AI Candidate Shortlists & Recommendations', 'boolean', 'ai', 'Automated AI matching recommendations for open roles.'),
  ('shortlist_folders', 'Shortlist Folders & Tagging', 'boolean', 'workflow', 'Organize and track shortlisted applicants with custom tags.'),
  ('bulk_actions', 'Bulk Shortlist & Invite Actions', 'boolean', 'workflow', 'Batch invite and shortlist operations for high-volume hiring.'),
  ('role_wise_hiring_reports', 'Role-wise Hiring Reports', 'boolean', 'analytics', 'Pipeline conversion and applicant analytics per role.'),
  ('advanced_hiring_analytics', 'Advanced Team & Pipeline Analytics', 'boolean', 'analytics', 'Comprehensive recruiter performance and hiring velocity analytics.'),
  ('campus_talent_access', 'Campus & Institution Talent Access', 'boolean', 'enterprise', 'Direct hiring access to affiliated college and university batches.'),
  ('ats_api_integration', 'ATS & API Integration', 'boolean', 'enterprise', 'Webhook and REST API sync with external ATS platforms.'),
  ('dedicated_account_manager', 'Dedicated Account Manager', 'boolean', 'enterprise', 'Assigned customer success manager with priority SLA support.')
ON CONFLICT (feature_key) DO UPDATE SET
  display_name = EXCLUDED.display_name,
  feature_type = EXCLUDED.feature_type,
  category = EXCLUDED.category,
  description = EXCLUDED.description,
  updated_at = NOW();

-- 2. Recruiter plan rows retired with the legacy catalog mirror (WS3 slice 22).
--    Plan entitlements below remain the local entitlement seed; catalog authority is SSO Gen2.

-- ============================================================
-- 3. SEED PLAN ENTITLEMENTS (Matrix mapping plans to features)
-- ============================================================

-- Helper procedure to map plan entitlements cleanly
DO $$
DECLARE
  v_plan_free UUID := 'b0000000-0000-4000-8000-000000000010';
  v_plan_lite UUID := 'b0000000-0000-4000-8000-000000000020';
  v_plan_starter UUID := 'b0000000-0000-4000-8000-000000000030';
  v_plan_growth UUID := 'b0000000-0000-4000-8000-000000000040';
  v_plan_pro UUID := 'b0000000-0000-4000-8000-000000000050';
  v_plan_enterprise UUID := 'b0000000-0000-4000-8000-000000000060';

  v_feat RECORD;
BEGIN
  -- 1. Active Job Posts
  SELECT id INTO v_feat FROM public.features WHERE feature_key = 'active_job_posts';
  INSERT INTO public.plan_entitlements (plan_id, feature_id, is_enabled, value_numeric) VALUES
    (v_plan_free, v_feat.id, true, 1),
    (v_plan_lite, v_feat.id, true, 3),
    (v_plan_starter, v_feat.id, true, 7),
    (v_plan_growth, v_feat.id, true, 15),
    (v_plan_pro, v_feat.id, true, 40),
    (v_plan_enterprise, v_feat.id, true, 100)
  ON CONFLICT (plan_id, feature_id) DO UPDATE SET value_numeric = EXCLUDED.value_numeric, is_enabled = true;

  -- 2. Recruiter Seats
  SELECT id INTO v_feat FROM public.features WHERE feature_key = 'recruiter_seats';
  INSERT INTO public.plan_entitlements (plan_id, feature_id, is_enabled, value_numeric) VALUES
    (v_plan_free, v_feat.id, true, 1),
    (v_plan_lite, v_feat.id, true, 1),
    (v_plan_starter, v_feat.id, true, 1),
    (v_plan_growth, v_feat.id, true, 3),
    (v_plan_pro, v_feat.id, true, 5),
    (v_plan_enterprise, v_feat.id, true, 10)
  ON CONFLICT (plan_id, feature_id) DO UPDATE SET value_numeric = EXCLUDED.value_numeric, is_enabled = true;

  -- 3. Contact Unlocks
  SELECT id INTO v_feat FROM public.features WHERE feature_key = 'contact_unlocks';
  INSERT INTO public.plan_entitlements (plan_id, feature_id, is_enabled, value_numeric) VALUES
    (v_plan_free, v_feat.id, false, 0),
    (v_plan_lite, v_feat.id, true, 25),
    (v_plan_starter, v_feat.id, true, 75),
    (v_plan_growth, v_feat.id, true, 200),
    (v_plan_pro, v_feat.id, true, 500),
    (v_plan_enterprise, v_feat.id, true, 2000)
  ON CONFLICT (plan_id, feature_id) DO UPDATE SET value_numeric = EXCLUDED.value_numeric, is_enabled = EXCLUDED.is_enabled;

  -- 4. Candidate Invites
  SELECT id INTO v_feat FROM public.features WHERE feature_key = 'candidate_invites';
  INSERT INTO public.plan_entitlements (plan_id, feature_id, is_enabled, value_numeric) VALUES
    (v_plan_free, v_feat.id, true, 25),
    (v_plan_lite, v_feat.id, true, 100),
    (v_plan_starter, v_feat.id, true, 300),
    (v_plan_growth, v_feat.id, true, 1000),
    (v_plan_pro, v_feat.id, true, 3000),
    (v_plan_enterprise, v_feat.id, true, 10000)
  ON CONFLICT (plan_id, feature_id) DO UPDATE SET value_numeric = EXCLUDED.value_numeric, is_enabled = true;

  -- 4a. Job Boost Credits (metered; spec §5: Starter 5, Growth 20, Pro 75; Enterprise custom placeholder)
  SELECT id INTO v_feat FROM public.features WHERE feature_key = 'job_boost_credits';
  INSERT INTO public.plan_entitlements (plan_id, feature_id, is_enabled, value_numeric) VALUES
    (v_plan_free, v_feat.id, false, 0),
    (v_plan_lite, v_feat.id, false, 0),
    (v_plan_starter, v_feat.id, true, 5),
    (v_plan_growth, v_feat.id, true, 20),
    (v_plan_pro, v_feat.id, true, 75),
    (v_plan_enterprise, v_feat.id, true, 100)
  ON CONFLICT (plan_id, feature_id) DO UPDATE SET value_numeric = EXCLUDED.value_numeric, is_enabled = EXCLUDED.is_enabled;

  -- 4b. AI Shortlist Credits (metered; spec §5: Free/Lite no; Starter add-on-only; Growth 10 limited;
  -- Pro 100 included; Enterprise custom placeholder)
  SELECT id INTO v_feat FROM public.features WHERE feature_key = 'ai_credits';
  INSERT INTO public.plan_entitlements (plan_id, feature_id, is_enabled, value_numeric) VALUES
    (v_plan_free, v_feat.id, false, 0),
    (v_plan_lite, v_feat.id, false, 0),
    (v_plan_starter, v_feat.id, false, 0),
    (v_plan_growth, v_feat.id, true, 10),
    (v_plan_pro, v_feat.id, true, 100),
    (v_plan_enterprise, v_feat.id, true, 200)
  ON CONFLICT (plan_id, feature_id) DO UPDATE SET value_numeric = EXCLUDED.value_numeric, is_enabled = EXCLUDED.is_enabled;

  -- 5. Employer Profile
  SELECT id INTO v_feat FROM public.features WHERE feature_key = 'employer_profile';
  INSERT INTO public.plan_entitlements (plan_id, feature_id, is_enabled) VALUES
    (v_plan_free, v_feat.id, true),
    (v_plan_lite, v_feat.id, true),
    (v_plan_starter, v_feat.id, true),
    (v_plan_growth, v_feat.id, true),
    (v_plan_pro, v_feat.id, true),
    (v_plan_enterprise, v_feat.id, true)
  ON CONFLICT (plan_id, feature_id) DO UPDATE SET is_enabled = true;

  -- 6. Candidate Search
  SELECT id INTO v_feat FROM public.features WHERE feature_key = 'candidate_search';
  INSERT INTO public.plan_entitlements (plan_id, feature_id, is_enabled) VALUES
    (v_plan_free, v_feat.id, false),
    (v_plan_lite, v_feat.id, true),
    (v_plan_starter, v_feat.id, true),
    (v_plan_growth, v_feat.id, true),
    (v_plan_pro, v_feat.id, true),
    (v_plan_enterprise, v_feat.id, true)
  ON CONFLICT (plan_id, feature_id) DO UPDATE SET is_enabled = EXCLUDED.is_enabled;

  -- 7. Advanced Skill Filters
  SELECT id INTO v_feat FROM public.features WHERE feature_key = 'advanced_skill_filters';
  INSERT INTO public.plan_entitlements (plan_id, feature_id, is_enabled) VALUES
    (v_plan_free, v_feat.id, false),
    (v_plan_lite, v_feat.id, false),
    (v_plan_starter, v_feat.id, false),
    (v_plan_growth, v_feat.id, true),
    (v_plan_pro, v_feat.id, true),
    (v_plan_enterprise, v_feat.id, true)
  ON CONFLICT (plan_id, feature_id) DO UPDATE SET is_enabled = EXCLUDED.is_enabled;

  -- 8. Readiness Score View
  SELECT id INTO v_feat FROM public.features WHERE feature_key = 'readiness_score_view';
  INSERT INTO public.plan_entitlements (plan_id, feature_id, is_enabled) VALUES
    (v_plan_free, v_feat.id, false),
    (v_plan_lite, v_feat.id, true),
    (v_plan_starter, v_feat.id, true),
    (v_plan_growth, v_feat.id, true),
    (v_plan_pro, v_feat.id, true),
    (v_plan_enterprise, v_feat.id, true)
  ON CONFLICT (plan_id, feature_id) DO UPDATE SET is_enabled = EXCLUDED.is_enabled;

  -- 9. Full Assessment Insights
  SELECT id INTO v_feat FROM public.features WHERE feature_key = 'full_assessment_insights';
  INSERT INTO public.plan_entitlements (plan_id, feature_id, is_enabled) VALUES
    (v_plan_free, v_feat.id, false),
    (v_plan_lite, v_feat.id, false),
    (v_plan_starter, v_feat.id, false),
    (v_plan_growth, v_feat.id, false),
    (v_plan_pro, v_feat.id, true),
    (v_plan_enterprise, v_feat.id, true)
  ON CONFLICT (plan_id, feature_id) DO UPDATE SET is_enabled = EXCLUDED.is_enabled;

  -- 10. AI Candidate Recommendations
  SELECT id INTO v_feat FROM public.features WHERE feature_key = 'ai_candidate_recommendations';
  INSERT INTO public.plan_entitlements (plan_id, feature_id, is_enabled) VALUES
    (v_plan_free, v_feat.id, false),
    (v_plan_lite, v_feat.id, false),
    (v_plan_starter, v_feat.id, false),
    (v_plan_growth, v_feat.id, true),
    (v_plan_pro, v_feat.id, true),
    (v_plan_enterprise, v_feat.id, true)
  ON CONFLICT (plan_id, feature_id) DO UPDATE SET is_enabled = EXCLUDED.is_enabled;

  -- 11. Shortlist Folders
  SELECT id INTO v_feat FROM public.features WHERE feature_key = 'shortlist_folders';
  INSERT INTO public.plan_entitlements (plan_id, feature_id, is_enabled) VALUES
    (v_plan_free, v_feat.id, false),
    (v_plan_lite, v_feat.id, true),
    (v_plan_starter, v_feat.id, true),
    (v_plan_growth, v_feat.id, true),
    (v_plan_pro, v_feat.id, true),
    (v_plan_enterprise, v_feat.id, true)
  ON CONFLICT (plan_id, feature_id) DO UPDATE SET is_enabled = EXCLUDED.is_enabled;

  -- 12. Bulk Actions
  SELECT id INTO v_feat FROM public.features WHERE feature_key = 'bulk_actions';
  INSERT INTO public.plan_entitlements (plan_id, feature_id, is_enabled) VALUES
    (v_plan_free, v_feat.id, false),
    (v_plan_lite, v_feat.id, false),
    (v_plan_starter, v_feat.id, false),
    (v_plan_growth, v_feat.id, false),
    (v_plan_pro, v_feat.id, true),
    (v_plan_enterprise, v_feat.id, true)
  ON CONFLICT (plan_id, feature_id) DO UPDATE SET is_enabled = EXCLUDED.is_enabled;

  -- 13. Role-wise Hiring Reports
  SELECT id INTO v_feat FROM public.features WHERE feature_key = 'role_wise_hiring_reports';
  INSERT INTO public.plan_entitlements (plan_id, feature_id, is_enabled) VALUES
    (v_plan_free, v_feat.id, false),
    (v_plan_lite, v_feat.id, false),
    (v_plan_starter, v_feat.id, false),
    (v_plan_growth, v_feat.id, true),
    (v_plan_pro, v_feat.id, true),
    (v_plan_enterprise, v_feat.id, true)
  ON CONFLICT (plan_id, feature_id) DO UPDATE SET is_enabled = EXCLUDED.is_enabled;

  -- 14. Advanced Hiring Analytics
  SELECT id INTO v_feat FROM public.features WHERE feature_key = 'advanced_hiring_analytics';
  INSERT INTO public.plan_entitlements (plan_id, feature_id, is_enabled) VALUES
    (v_plan_free, v_feat.id, false),
    (v_plan_lite, v_feat.id, false),
    (v_plan_starter, v_feat.id, false),
    (v_plan_growth, v_feat.id, false),
    (v_plan_pro, v_feat.id, true),
    (v_plan_enterprise, v_feat.id, true)
  ON CONFLICT (plan_id, feature_id) DO UPDATE SET is_enabled = EXCLUDED.is_enabled;

  -- 15. Campus Talent Access
  SELECT id INTO v_feat FROM public.features WHERE feature_key = 'campus_talent_access';
  INSERT INTO public.plan_entitlements (plan_id, feature_id, is_enabled) VALUES
    (v_plan_free, v_feat.id, false),
    (v_plan_lite, v_feat.id, false),
    (v_plan_starter, v_feat.id, false),
    (v_plan_growth, v_feat.id, false),
    (v_plan_pro, v_feat.id, false),
    (v_plan_enterprise, v_feat.id, true)
  ON CONFLICT (plan_id, feature_id) DO UPDATE SET is_enabled = EXCLUDED.is_enabled;

  -- 16. ATS API Integration
  SELECT id INTO v_feat FROM public.features WHERE feature_key = 'ats_api_integration';
  INSERT INTO public.plan_entitlements (plan_id, feature_id, is_enabled) VALUES
    (v_plan_free, v_feat.id, false),
    (v_plan_lite, v_feat.id, false),
    (v_plan_starter, v_feat.id, false),
    (v_plan_growth, v_feat.id, false),
    (v_plan_pro, v_feat.id, false),
    (v_plan_enterprise, v_feat.id, true)
  ON CONFLICT (plan_id, feature_id) DO UPDATE SET is_enabled = EXCLUDED.is_enabled;

  -- 17. Dedicated Account Manager
  SELECT id INTO v_feat FROM public.features WHERE feature_key = 'dedicated_account_manager';
  INSERT INTO public.plan_entitlements (plan_id, feature_id, is_enabled) VALUES
    (v_plan_free, v_feat.id, false),
    (v_plan_lite, v_feat.id, false),
    (v_plan_starter, v_feat.id, false),
    (v_plan_growth, v_feat.id, false),
    (v_plan_pro, v_feat.id, false),
    (v_plan_enterprise, v_feat.id, true)
  ON CONFLICT (plan_id, feature_id) DO UPDATE SET is_enabled = EXCLUDED.is_enabled;

END $$;

COMMIT;
