-- Dynamic certificates: certificate designs and the rules that decide who gets which design.
--
-- certificate_templates             one row per version of a design (HTML with {{placeholders}})
-- certificate_template_assignments  course and/or learner group -> design
--
-- Only the backend (service_role) can reach these tables. It can read designs but never write them:
-- designs are added by reviewed seed files, because the browser renders their HTML.
-- Starting rows live in supabase/seed/{dev,production}/20270412030000_seed_certificate_templates.sql.
-- There is no built-in design: a learner with no matching rule gets no certificate and no certificate button,
-- so apply the seed together with this migration.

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
'Certificate designs. Do not edit a published row: add the next version, retire the old one and point its assignments at the new row.';
COMMENT ON COLUMN public.certificate_templates.labels IS
'Wording that depends on the course type: {"course": {"placeholder": "text"}, "webinar": {"placeholder": "text"}}.';

CREATE TABLE public.certificate_template_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id uuid NOT NULL REFERENCES public.certificate_templates(id) ON DELETE RESTRICT,
  course_id uuid REFERENCES public.courses(course_id) ON DELETE CASCADE,
  -- The learner types SkillPassport offers. Events get their own design through their courses' rules.
  learner_group text CHECK (learner_group IN ('school_learner', 'college_learner', 'teacher')),
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- One rule per course + group, so there is never more than one answer. NULLs count as equal.
  CONSTRAINT certificate_template_assignments_scope_key UNIQUE NULLS NOT DISTINCT (course_id, learner_group)
);

CREATE INDEX certificate_template_assignments_template_idx
  ON public.certificate_template_assignments (template_id);

CREATE TRIGGER update_certificate_template_assignments_updated_at
  BEFORE UPDATE ON public.certificate_template_assignments
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

COMMENT ON TABLE public.certificate_template_assignments IS
'Which design a learner gets. course_id NULL = every course, learner_group NULL = every learner, both NULL = default.';
COMMENT ON COLUMN public.certificate_template_assignments.updated_by IS
'Admin who last changed the rule. NULL for seeded rules.';

-- Which design an issued certificate used. NULL for certificates issued before this migration.
ALTER TABLE public.certificates
  ADD COLUMN template_id uuid REFERENCES public.certificate_templates(id) ON DELETE RESTRICT;

ALTER TABLE public.certificate_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.certificate_template_assignments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.certificate_templates, public.certificate_template_assignments
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.certificate_templates TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.certificate_template_assignments TO service_role;
