-- Certificate rules are set per learner type only. The "Everyone" rule (learner_group NULL) is removed:
-- learners pick their type after their first login, so a rule for every learner type is enough.
-- A learner without a type gets no certificate until they pick one.

-- Rules for every learner, from the seed files or saved in the admin dashboard before this change.
-- Learner types without a rule of their own get the default for their type instead.
DELETE FROM public.certificate_template_assignments WHERE learner_group IS NULL;

ALTER TABLE public.certificate_template_assignments ALTER COLUMN learner_group SET NOT NULL;

COMMENT ON TABLE public.certificate_template_assignments IS
'Which design a learner gets, per learner type. course_id NULL = the default for every course.';
