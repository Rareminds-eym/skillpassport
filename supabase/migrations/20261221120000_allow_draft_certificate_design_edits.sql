-- RQD-682: let the admin dashboard (sp-dash-2) correct the size or HTML of a draft certificate design.
--
-- Until now no saved design could change except its name and status, enforced by column permissions.
-- The backend may now also update html_template, width and height, and a trigger keeps the promise that
-- matters: a design that was ever published never changes, whichever code asks for it.
-- Apply this before deploying the dashboard that reads updated_at.

-- One transaction; give up after 5s instead of queueing behind a long query.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Lets the dashboard notice that someone else changed the design while it was open for editing.
ALTER TABLE public.certificate_templates
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();

CREATE TRIGGER update_certificate_templates_updated_at
  BEFORE UPDATE ON public.certificate_templates
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE FUNCTION public.protect_used_certificate_template()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  -- Back to draft would make a used design editable again.
  IF NEW.status = 'draft' THEN
    RAISE EXCEPTION 'A published or retired certificate design cannot become a draft again'
      USING ERRCODE = '23514';
  END IF;
  IF (NEW.html_template, NEW.width, NEW.height, NEW.labels, NEW.code, NEW.version)
     IS DISTINCT FROM (OLD.html_template, OLD.width, OLD.height, OLD.labels, OLD.code, OLD.version) THEN
    RAISE EXCEPTION 'Only a draft certificate design can change; upload a new design instead'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.protect_used_certificate_template() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER protect_used_certificate_template
  BEFORE UPDATE ON public.certificate_templates
  FOR EACH ROW WHEN (OLD.status <> 'draft')
  EXECUTE FUNCTION public.protect_used_certificate_template();

GRANT UPDATE (html_template, width, height) ON public.certificate_templates TO service_role;

COMMENT ON TABLE public.certificate_templates IS
'Certificate designs, from seed files or uploaded in the admin dashboard. The size and HTML can change only while a design is a draft; after that only its name and status can. Retired = deleted in the dashboard but still referenced by issued certificates.';

COMMIT;
