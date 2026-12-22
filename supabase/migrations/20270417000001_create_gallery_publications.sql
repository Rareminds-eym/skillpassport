-- ============================================================
-- Migration: Create gallery_publications table
-- TSD: TSD-1 - Learner Upload & Institution Admin Verification
-- Date: 2027-04-17
-- Description:
--   Single table to handle gallery publication for both
--   projects and certificates. Uses content_type enum + direct
--   FK references to projects and certificates tables.
-- ============================================================

-- ─────────────────────────────────────────────
-- 1. CREATE ENUM TYPES
-- ─────────────────────────────────────────────

CREATE TYPE public.gallery_content_type AS ENUM (
  'project',
  'certificate'
);

COMMENT ON TYPE public.gallery_content_type IS
  'Type of content in gallery_publications: project or certificate';

CREATE TYPE public.gallery_status_type AS ENUM (
  'none',
  'pending',
  'approved',
  'published',
  'withdrawn'
);

COMMENT ON TYPE public.gallery_status_type IS
  'Gallery workflow status: none=not opted, pending=waiting SP admin, approved=SP admin approved, published=live on website, withdrawn=learner withdrew';

-- ─────────────────────────────────────────────
-- 2. CREATE gallery_publications TABLE
-- ─────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.gallery_publications (

  -- Primary Key
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Content Type & References
  -- content_type tells which FK is used
  -- project_id is set when content_type = 'project'
  -- certificate_id is set when content_type = 'certificate'
  content_type              public.gallery_content_type NOT NULL,
  project_id                UUID REFERENCES public.projects(id) ON DELETE CASCADE,
  certificate_id            UUID REFERENCES public.certificates(id) ON DELETE CASCADE,

  -- User reference (references users table directly via user_id)
  user_id                   UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,

  -- Gallery Media
  gallery_cover_image       TEXT,
  gallery_images            TEXT[],
  gallery_description       TEXT,
  gallery_video_url         TEXT,

  -- Gallery Publication Control
  enable_gallery            BOOLEAN DEFAULT false NOT NULL,
  gallery_consent_at        TIMESTAMP WITH TIME ZONE,
  gallery_consent_by        UUID REFERENCES public.users(id),

  -- SP Admin Approval (TSD-2)
  gallery_approved_at       TIMESTAMP WITH TIME ZONE,
  gallery_approved_by       UUID REFERENCES public.users(id),

  -- Publication (TSD-3)
  gallery_published_at      TIMESTAMP WITH TIME ZONE,

  -- Gallery Workflow Status
  gallery_status            public.gallery_status_type NOT NULL DEFAULT 'none',
  gallery_rejection_reason  TEXT,

  -- Timestamps
  created_at                TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  updated_at                TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,

  -- One gallery record per project or certificate
  UNIQUE (content_type, project_id),
  UNIQUE (content_type, certificate_id),

  -- Data integrity: content_type must match exactly one FK column
  -- Projects: content_type='project' AND project_id IS NOT NULL AND certificate_id IS NULL
  -- Certificates: content_type='certificate' AND certificate_id IS NOT NULL AND project_id IS NULL
  CHECK (
    (content_type = 'project' AND project_id IS NOT NULL AND certificate_id IS NULL)
    OR
    (content_type = 'certificate' AND certificate_id IS NOT NULL AND project_id IS NULL)
  )

);

ALTER TABLE public.gallery_publications OWNER TO postgres;

-- ─────────────────────────────────────────────
-- 3. INDEXES FOR PERFORMANCE
-- ─────────────────────────────────────────────

-- SP Admin gallery queue — fetch pending items
CREATE INDEX IF NOT EXISTS idx_gallery_publications_status
  ON public.gallery_publications(gallery_status)
  WHERE enable_gallery = true;

-- Learner dashboard — fetch own gallery items by user_id
CREATE INDEX IF NOT EXISTS idx_gallery_publications_user
  ON public.gallery_publications(user_id, gallery_status);

-- Fetch by content type for filtering
CREATE INDEX IF NOT EXISTS idx_gallery_publications_content_type
  ON public.gallery_publications(content_type, gallery_status);

-- Rareminds website — fetch approved items
CREATE INDEX IF NOT EXISTS idx_gallery_publications_approved
  ON public.gallery_publications(gallery_status, gallery_approved_at)
  WHERE gallery_status = 'approved';

-- ─────────────────────────────────────────────
-- 4. UPDATED_AT TRIGGER
-- ─────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.gallery_publications_set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER gallery_publications_updated_at
  BEFORE UPDATE ON public.gallery_publications
  FOR EACH ROW
  EXECUTE FUNCTION public.gallery_publications_set_updated_at();

-- ─────────────────────────────────────────────
-- 5. ROW LEVEL SECURITY
-- ─────────────────────────────────────────────

ALTER TABLE public.gallery_publications ENABLE ROW LEVEL SECURITY;

-- Learner manages own gallery publications
CREATE POLICY "Learner can manage own gallery publications"
  ON public.gallery_publications
  FOR ALL
  TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- Institution admin reads gallery publications from their org
-- JOIN via learners.user_id = gallery_publications.user_id
-- NOTE: learners has school_id / college_id (no organization_id column),
-- so use COALESCE(l.school_id, l.college_id) to resolve the org.
CREATE POLICY "Institution admin can read org gallery publications"
  ON public.gallery_publications
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.learners l
      JOIN public.user_roles_shadow urs ON urs.user_id = auth.uid()
      WHERE l.user_id = public.gallery_publications.user_id
        AND COALESCE(l.school_id, l.college_id) = urs.organization_id
        AND urs.role_name IN ('school_admin', 'college_admin')
    )
  );

-- SP Admin (Rareminds) can read and update all gallery publications
-- (used in TSD-2 for gallery approval queue)
-- Note: SP Admin uses supabaseAdmin client (service_role) in sp-dash-2
-- so this policy is for completeness and future authenticated access
CREATE POLICY "SP Admin can manage all gallery publications"
  ON public.gallery_publications
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.user_roles_shadow
      WHERE user_id = auth.uid()
        AND role_name IN ('super_admin', 'rm_admin', 'rm_manager')
    )
  );

-- Public (anon) can read approved gallery items
-- Used by Rareminds Website (TSD-3) via skillpassportClient anon key
-- gallery_status = 'approved' means SP Admin approved → auto-visible on website
CREATE POLICY "Public can read approved gallery items"
  ON public.gallery_publications
  FOR SELECT
  TO anon
  USING (
    gallery_status = 'approved'
    AND enable_gallery = true
  );

-- ─────────────────────────────────────────────
-- 6. GRANTS
-- ─────────────────────────────────────────────

GRANT SELECT ON public.gallery_publications TO anon;
GRANT ALL ON public.gallery_publications TO authenticated;
GRANT ALL ON public.gallery_publications TO service_role;

-- ─────────────────────────────────────────────
-- 7. COLUMN COMMENTS
-- ─────────────────────────────────────────────

COMMENT ON TABLE public.gallery_publications IS
  'Single table for gallery publication records for both projects and certificates. Uses content_type enum + direct FK references.';

COMMENT ON COLUMN public.gallery_publications.content_type IS
  'Type of content: project or certificate';

COMMENT ON COLUMN public.gallery_publications.project_id IS
  'FK to projects table — set when content_type = project, NULL otherwise';

COMMENT ON COLUMN public.gallery_publications.certificate_id IS
  'FK to certificates table — set when content_type = certificate, NULL otherwise';

COMMENT ON COLUMN public.gallery_publications.user_id IS
  'FK to users table (users.id) — owner of the content. To get learner details use INNER JOIN learners ON learners.user_id = gallery_publications.user_id';

COMMENT ON COLUMN public.gallery_publications.gallery_cover_image IS
  'Cover image URL for gallery display (recommended 1200x630px, max 5MB)';

COMMENT ON COLUMN public.gallery_publications.gallery_images IS
  'Array of gallery image URLs (max 10, 5MB each)';

COMMENT ON COLUMN public.gallery_publications.gallery_description IS
  'Public-facing description for gallery (max 1000 chars)';

COMMENT ON COLUMN public.gallery_publications.gallery_video_url IS
  'Demo video URL for gallery (max 100MB) — applicable for projects only';

COMMENT ON COLUMN public.gallery_publications.enable_gallery IS
  'Learner opt-in for gallery publication — auto-set true on institution admin approval (B2B) or immediately (B2C)';

COMMENT ON COLUMN public.gallery_publications.gallery_consent_at IS
  'Timestamp when gallery consent was given — auto-set on institution admin approval';

COMMENT ON COLUMN public.gallery_publications.gallery_consent_by IS
  'User id who gave consent — set to learner id on approval';

COMMENT ON COLUMN public.gallery_publications.gallery_approved_at IS
  'Timestamp when SP Admin (Rareminds) approved for gallery — TSD-2';

COMMENT ON COLUMN public.gallery_publications.gallery_approved_by IS
  'SP Admin user id who approved for gallery — TSD-2';

COMMENT ON COLUMN public.gallery_publications.gallery_published_at IS
  'Timestamp when published to Rareminds website — TSD-3';

COMMENT ON COLUMN public.gallery_publications.gallery_status IS
  'Gallery workflow status: none | pending | approved | published | withdrawn';

COMMENT ON COLUMN public.gallery_publications.gallery_rejection_reason IS
  'Rejection reason from SP Admin if gallery request was rejected — TSD-2';
