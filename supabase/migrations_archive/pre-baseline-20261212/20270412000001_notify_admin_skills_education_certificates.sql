-- Notify College Admin or School Admin when a learner adds or updates
-- skills (soft/technical), education, or certificates with pending approval.

CREATE OR REPLACE FUNCTION "public"."notify_admin_profile_submission"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
    learner_record RECORD;
    admin_id UUID;
    notif_type TEXT;
    notif_title TEXT;
    notif_message TEXT;
    skill_label TEXT;
    edu_name TEXT;
    should_notify BOOLEAN := FALSE;
BEGIN
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;

    IF TG_OP = 'INSERT' THEN
        should_notify := COALESCE(NEW.approval_status, 'pending') = 'pending';
    ELSIF TG_OP = 'UPDATE' THEN
        should_notify := (
            (NEW.approval_status = 'pending' AND OLD.approval_status IS DISTINCT FROM 'pending')
            OR (COALESCE(NEW.has_pending_edit, FALSE) IS TRUE AND COALESCE(OLD.has_pending_edit, FALSE) IS DISTINCT FROM TRUE)
        );
    END IF;

    IF NOT should_notify THEN
        RETURN NEW;
    END IF;

    SELECT id, name, college_id, school_id
    INTO learner_record
    FROM public.learners
    WHERE id = NEW.learner_id;

    IF NOT FOUND THEN
        RETURN NEW;
    END IF;

    admin_id := NULL;

    IF learner_record.college_id IS NOT NULL THEN
        SELECT org.admin_id INTO admin_id
        FROM public.organizations org
        WHERE org.id = learner_record.college_id
          AND org.admin_id IS NOT NULL
        LIMIT 1;
    ELSIF learner_record.school_id IS NOT NULL THEN
        SELECT org.admin_id INTO admin_id
        FROM public.organizations org
        WHERE org.id = learner_record.school_id
          AND org.admin_id IS NOT NULL
        LIMIT 1;
    END IF;

    IF admin_id IS NULL THEN
        RETURN NEW;
    END IF;

    IF TG_TABLE_NAME = 'skills' THEN
        IF NEW.type = 'soft' THEN
            notif_type := 'soft_skill_approval';
            notif_title := 'New Soft Skill Submission';
            skill_label := 'soft skill';
        ELSE
            notif_type := 'technical_skill_approval';
            notif_title := 'New Technical Skill Submission';
            skill_label := 'technical skill';
        END IF;
        notif_message := format(
            'Learner %s submitted %s "%s"',
            COALESCE(learner_record.name, 'Unknown Learner'),
            skill_label,
            COALESCE(NEW.name, 'Unknown Skill')
        );
    ELSIF TG_TABLE_NAME = 'education' THEN
        notif_type := 'education_approval';
        notif_title := 'New Education Submission';
        edu_name := COALESCE(
            NULLIF(TRIM(COALESCE(NEW.degree, '')), ''),
            NULLIF(TRIM(COALESCE(NEW.level, '')), ''),
            'Education'
        );
        IF NEW.university IS NOT NULL AND TRIM(NEW.university) <> '' THEN
            notif_message := format(
                'Learner %s submitted education "%s" at "%s"',
                COALESCE(learner_record.name, 'Unknown Learner'),
                edu_name,
                NEW.university
            );
        ELSE
            notif_message := format(
                'Learner %s submitted education "%s"',
                COALESCE(learner_record.name, 'Unknown Learner'),
                edu_name
            );
        END IF;
    ELSIF TG_TABLE_NAME = 'certificates' THEN
        notif_type := 'certificate_approval';
        notif_title := 'New Certificate Submission';
        IF NEW.issuer IS NOT NULL AND TRIM(NEW.issuer) <> '' THEN
            notif_message := format(
                'Learner %s submitted certificate "%s" from "%s"',
                COALESCE(learner_record.name, 'Unknown Learner'),
                COALESCE(NEW.title, 'Unknown Certificate'),
                NEW.issuer
            );
        ELSE
            notif_message := format(
                'Learner %s submitted certificate "%s"',
                COALESCE(learner_record.name, 'Unknown Learner'),
                COALESCE(NEW.title, 'Unknown Certificate')
            );
        END IF;
    ELSE
        RETURN NEW;
    END IF;

    BEGIN
        INSERT INTO public.notifications (
            id,
            recipient_id,
            type,
            title,
            message,
            read,
            created_at
        ) VALUES (
            gen_random_uuid(),
            admin_id,
            notif_type,
            notif_title,
            notif_message,
            FALSE,
            NOW()
        );
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'notify_admin_profile_submission failed (%): %', notif_type, SQLERRM;
    END;

    RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."notify_admin_profile_submission"() OWNER TO "postgres";

DROP TRIGGER IF EXISTS "trigger_notify_admin_skills" ON "public"."skills";
CREATE TRIGGER "trigger_notify_admin_skills"
    AFTER INSERT OR UPDATE ON "public"."skills"
    FOR EACH ROW
    EXECUTE FUNCTION "public"."notify_admin_profile_submission"();

DROP TRIGGER IF EXISTS "trigger_notify_admin_education" ON "public"."education";
CREATE TRIGGER "trigger_notify_admin_education"
    AFTER INSERT OR UPDATE ON "public"."education"
    FOR EACH ROW
    EXECUTE FUNCTION "public"."notify_admin_profile_submission"();

DROP TRIGGER IF EXISTS "trigger_notify_admin_certificates" ON "public"."certificates";
CREATE TRIGGER "trigger_notify_admin_certificates"
    AFTER INSERT OR UPDATE ON "public"."certificates"
    FOR EACH ROW
    EXECUTE FUNCTION "public"."notify_admin_profile_submission"();
