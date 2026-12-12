-- Notify learner when an admin approves or rejects their submitted
-- experience, trainings, projects, skills, education, or certificates.

CREATE OR REPLACE FUNCTION "public"."notify_learner_on_approval_status_change"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
    learner_record RECORD;
    notification_type TEXT;
    notification_title TEXT;
    notification_message TEXT;
    item_label TEXT;
    is_approved BOOLEAN;
    is_rejected BOOLEAN;
    status_changed BOOLEAN := FALSE;
BEGIN
    IF TG_OP <> 'UPDATE' THEN
        RETURN NEW;
    END IF;

    is_approved := NEW.approval_status IN ('approved', 'verified');
    is_rejected := NEW.approval_status = 'rejected';

    IF NOT (is_approved OR is_rejected) THEN
        RETURN NEW;
    END IF;

    status_changed := (
        (OLD.approval_status = 'pending' AND NEW.approval_status IS DISTINCT FROM 'pending')
        OR (
            COALESCE(OLD.has_pending_edit, FALSE) IS TRUE
            AND COALESCE(NEW.has_pending_edit, FALSE) IS FALSE
            AND (
                NEW.approval_status IS DISTINCT FROM OLD.approval_status
                OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
                OR NEW.rejected_at IS DISTINCT FROM OLD.rejected_at
                OR NEW.approval_notes IS DISTINCT FROM OLD.approval_notes
            )
        )
    );

    IF NOT status_changed THEN
        RETURN NEW;
    END IF;

    SELECT s.name, s.user_id
    INTO learner_record
    FROM public.learners s
    WHERE s.id = NEW.learner_id;

    IF learner_record IS NULL OR learner_record.user_id IS NULL THEN
        RETURN NEW;
    END IF;

    IF TG_TABLE_NAME = 'experience' THEN
        item_label := COALESCE(NEW.role, 'Untitled Experience');
        IF is_approved THEN
            notification_type := 'experience_approved';
            notification_title := 'Experience Approved';
            notification_message := format('Your experience "%s" has been approved', item_label);
        ELSE
            notification_type := 'experience_rejected';
            notification_title := 'Experience Rejected';
            notification_message := format('Your experience "%s" was rejected', item_label);
        END IF;
    ELSIF TG_TABLE_NAME = 'trainings' THEN
        item_label := COALESCE(NEW.title, 'Untitled Training');
        IF is_approved THEN
            notification_type := 'training_approved';
            notification_title := 'Training Approved';
            notification_message := format('Your training "%s" has been approved', item_label);
        ELSE
            notification_type := 'training_rejected';
            notification_title := 'Training Rejected';
            notification_message := format('Your training "%s" was rejected', item_label);
        END IF;
    ELSIF TG_TABLE_NAME = 'projects' THEN
        item_label := COALESCE(NEW.title, 'Untitled Project');
        IF is_approved THEN
            notification_type := 'project_approved';
            notification_title := 'Project Approved';
            notification_message := format('Your project "%s" has been approved', item_label);
        ELSE
            notification_type := 'project_rejected';
            notification_title := 'Project Rejected';
            notification_message := format('Your project "%s" was rejected', item_label);
        END IF;
    ELSIF TG_TABLE_NAME = 'skills' THEN
        item_label := COALESCE(NEW.name, 'Untitled Skill');
        IF NEW.type = 'soft' THEN
            IF is_approved THEN
                notification_type := 'soft_skill_approved';
                notification_title := 'Soft Skill Approved';
                notification_message := format('Your soft skill "%s" has been approved', item_label);
            ELSE
                notification_type := 'soft_skill_rejected';
                notification_title := 'Soft Skill Rejected';
                notification_message := format('Your soft skill "%s" was rejected', item_label);
            END IF;
        ELSE
            IF is_approved THEN
                notification_type := 'technical_skill_approved';
                notification_title := 'Technical Skill Approved';
                notification_message := format('Your technical skill "%s" has been approved', item_label);
            ELSE
                notification_type := 'technical_skill_rejected';
                notification_title := 'Technical Skill Rejected';
                notification_message := format('Your technical skill "%s" was rejected', item_label);
            END IF;
        END IF;
    ELSIF TG_TABLE_NAME = 'education' THEN
        item_label := COALESCE(
            NULLIF(TRIM(COALESCE(NEW.degree, '')), ''),
            NULLIF(TRIM(COALESCE(NEW.level, '')), ''),
            'Education'
        );
        IF is_approved THEN
            notification_type := 'education_approved';
            notification_title := 'Education Approved';
            notification_message := format('Your education "%s" has been approved', item_label);
        ELSE
            notification_type := 'education_rejected';
            notification_title := 'Education Rejected';
            notification_message := format('Your education "%s" was rejected', item_label);
        END IF;
    ELSIF TG_TABLE_NAME = 'certificates' THEN
        item_label := COALESCE(NEW.title, 'Untitled Certificate');
        IF is_approved THEN
            notification_type := 'certificate_approved';
            notification_title := 'Certificate Approved';
            notification_message := format('Your certificate "%s" has been approved', item_label);
        ELSE
            notification_type := 'certificate_rejected';
            notification_title := 'Certificate Rejected';
            notification_message := format('Your certificate "%s" was rejected', item_label);
        END IF;
    ELSE
        IF is_approved THEN
            notification_type := 'submission_approved';
            notification_title := 'Submission Approved';
            notification_message := 'Your submission has been approved';
        ELSE
            notification_type := 'submission_rejected';
            notification_title := 'Submission Rejected';
            notification_message := 'Your submission was rejected';
        END IF;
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
            learner_record.user_id,
            notification_type,
            notification_title,
            notification_message,
            FALSE,
            NOW()
        );
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'notify_learner_on_approval_status_change failed (%): %', notification_type, SQLERRM;
    END;

    RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."notify_learner_on_approval_status_change"() OWNER TO "postgres";

DROP TRIGGER IF EXISTS "trigger_notify_learner_experience_status" ON "public"."experience";
CREATE TRIGGER "trigger_notify_learner_experience_status"
    AFTER UPDATE ON "public"."experience"
    FOR EACH ROW
    EXECUTE FUNCTION "public"."notify_learner_on_approval_status_change"();

DROP TRIGGER IF EXISTS "trigger_notify_learner_trainings_status" ON "public"."trainings";
CREATE TRIGGER "trigger_notify_learner_trainings_status"
    AFTER UPDATE ON "public"."trainings"
    FOR EACH ROW
    EXECUTE FUNCTION "public"."notify_learner_on_approval_status_change"();

DROP TRIGGER IF EXISTS "trigger_notify_learner_projects_status" ON "public"."projects";
CREATE TRIGGER "trigger_notify_learner_projects_status"
    AFTER UPDATE ON "public"."projects"
    FOR EACH ROW
    EXECUTE FUNCTION "public"."notify_learner_on_approval_status_change"();

DROP TRIGGER IF EXISTS "trigger_notify_learner_skills_status" ON "public"."skills";
CREATE TRIGGER "trigger_notify_learner_skills_status"
    AFTER UPDATE ON "public"."skills"
    FOR EACH ROW
    EXECUTE FUNCTION "public"."notify_learner_on_approval_status_change"();

DROP TRIGGER IF EXISTS "trigger_notify_learner_education_status" ON "public"."education";
CREATE TRIGGER "trigger_notify_learner_education_status"
    AFTER UPDATE ON "public"."education"
    FOR EACH ROW
    EXECUTE FUNCTION "public"."notify_learner_on_approval_status_change"();

DROP TRIGGER IF EXISTS "trigger_notify_learner_certificates_status" ON "public"."certificates";
CREATE TRIGGER "trigger_notify_learner_certificates_status"
    AFTER UPDATE ON "public"."certificates"
    FOR EACH ROW
    EXECUTE FUNCTION "public"."notify_learner_on_approval_status_change"();
