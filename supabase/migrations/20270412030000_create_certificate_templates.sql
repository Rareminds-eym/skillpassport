-- Dynamic certificates: certificate designs and the rules that decide who gets which design.
--
-- certificate_templates             one row per version of a design (HTML with {{placeholders}})
-- certificate_template_assignments  course and learner type -> design
--
-- Only the backend (service_role) can reach these tables. Designs come from the seed files or are uploaded by
-- admins in the admin dashboard (sp-dash-2), which saves them with the service_role key. The learner's browser
-- renders a design's HTML, so sp-dash-2 checks every design against the same safety rules SkillPassport applies
-- (renderCertificateTemplate.ts), and SkillPassport checks again at every render.
-- A saved design never changes except its name and status (draft -> published -> retired, or back to published):
-- to change a design, upload a new one. A design that rules or issued certificates point to cannot be deleted
-- (ON DELETE RESTRICT): the dashboard retires it instead, so issued certificates keep their design reference.
-- Starting rows live in supabase/seed/{dev,production}/20270412030000_seed_certificate_templates.sql.
-- There is no built-in design: a learner with no matching rule gets no certificate and no certificate button,
-- so apply the seed together with this migration.

-- One transaction; give up after 5s instead of queueing behind a long query on the live certificates table.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE public.certificate_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL CHECK (code ~ '^[a-z0-9_]{3,64}$'),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  name text NOT NULL CHECK (btrim(name) <> ''),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'retired')),
  html_template text NOT NULL CHECK (length(html_template) BETWEEN 1 AND 200000),
  labels jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(labels) = 'object'),
  width integer NOT NULL CHECK (width BETWEEN 100 AND 8000),
  height integer NOT NULL CHECK (height BETWEEN 100 AND 8000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (code, version)
);

CREATE UNIQUE INDEX certificate_templates_one_published_idx
  ON public.certificate_templates (code) WHERE status = 'published';

COMMENT ON TABLE public.certificate_templates IS
'Certificate designs, from seed files or uploaded in the admin dashboard. A saved row never changes except its name and status. Retired = deleted in the dashboard but still referenced by issued certificates.';
COMMENT ON COLUMN public.certificate_templates.labels IS
'Wording that depends on the course type: {"course": {"placeholder": "text"}, "webinar": {"placeholder": "text"}}.';

CREATE TABLE public.certificate_template_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id uuid NOT NULL REFERENCES public.certificate_templates(id) ON DELETE RESTRICT,
  course_id uuid REFERENCES public.courses(course_id) ON DELETE CASCADE,
  -- The learner types SkillPassport offers. Events get their own design through their courses' rules.
  -- Every rule is for one learner type: a learner without a type gets no certificate until they pick one.
  learner_group text NOT NULL CHECK (learner_group IN ('school_learner', 'college_learner', 'teacher')),
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- One rule per course + learner type, so there is never more than one answer. course_id NULL (the default)
  -- counts as equal, so each learner type has at most one default.
  CONSTRAINT certificate_template_assignments_scope_key UNIQUE NULLS NOT DISTINCT (course_id, learner_group)
);

CREATE INDEX certificate_template_assignments_template_idx
  ON public.certificate_template_assignments (template_id);

CREATE TRIGGER update_certificate_template_assignments_updated_at
  BEFORE UPDATE ON public.certificate_template_assignments
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

COMMENT ON TABLE public.certificate_template_assignments IS
'Which design a learner gets, per learner type. course_id NULL = the default for every course.';
COMMENT ON COLUMN public.certificate_template_assignments.updated_by IS
'Admin who last changed the rule. NULL for seeded rules.';

-- Which design an issued certificate used. NULL for certificates issued before this migration.
ALTER TABLE public.certificates
  ADD COLUMN template_id uuid REFERENCES public.certificate_templates(id) ON DELETE RESTRICT;
-- Lets the ON DELETE RESTRICT check find a design's certificates without reading the whole table.
-- Only rows with a design are indexed, so building it is instant on existing data (all NULL).
CREATE INDEX certificates_template_id_idx
  ON public.certificates (template_id) WHERE template_id IS NOT NULL;

ALTER TABLE public.certificate_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.certificate_template_assignments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.certificate_templates, public.certificate_template_assignments
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, DELETE ON public.certificate_templates TO service_role;
GRANT UPDATE (name, status) ON public.certificate_templates TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.certificate_template_assignments TO service_role;

COMMIT;
