-- notify_training_admin still read public.users.role, which 20261209114323 dropped.
-- It runs on every trainings insert/update; a completed course inserts a trainings row
-- (create_skills_from_internal_course), so the error rolled back course completion and
-- the course never reached My Learning. The Rareminds admin now comes from
-- public.user_roles_shadow, as the 20261209 permission plan intended: a super_admin of the
-- platform organization, the same rule sso-worker uses (PLATFORM_ORG_ID), so a super_admin
-- of another organization is never picked. The notification is a side effect: if it fails,
-- a warning is logged and the trainings row is still saved. The admin is looked up only when
-- a notification will be sent. Nothing else changes.
CREATE OR REPLACE FUNCTION public.notify_training_admin()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    admin_id UUID;
    notification_message TEXT;
    human_type TEXT := 'training';
BEGIN
    -- Notify only on insert or when approval_status changes to pending;
    -- any other trainings write needs no admin lookup.
    IF NOT (TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NEW.approval_status = 'pending' AND OLD.approval_status IS DISTINCT FROM 'pending')) THEN
        RETURN NEW;
    END IF;

    -- 1️⃣ Determine which admin to notify
    admin_id := NULL;

    IF NEW.approval_authority = 'college_admin' THEN
        SELECT org.admin_id
        INTO admin_id
        FROM public.organizations org
        JOIN public.learners s ON s.college_id = org.id
        WHERE s.id = NEW.learner_id
        LIMIT 1;

    ELSIF NEW.approval_authority = 'school_admin' THEN
        SELECT org.admin_id
        INTO admin_id
        FROM public.organizations org
        JOIN public.learners s ON s.school_id = org.id
        WHERE s.id = NEW.learner_id
        LIMIT 1;

    ELSIF NEW.approval_authority = 'rareminds_admin' THEN
        -- Resolve notification recipients from the SSO-synced role shadow.
        SELECT u.id
        INTO admin_id
        FROM public.users u
        WHERE u."isActive" IS TRUE
          AND EXISTS (
              SELECT 1 FROM public.user_roles_shadow r
              WHERE r.user_id = u.id AND r.role_name = 'super_admin'
                AND r.organization_id = '00000000-0000-0000-0000-000000000001'::uuid -- platform org
          )
        ORDER BY u."createdAt" ASC, u.id
        LIMIT 1;

    ELSE
        RAISE NOTICE '⚠️ Unknown approval_authority: %', NEW.approval_authority;
        RETURN NEW;
    END IF;

    -- 2️⃣ Only notify if admin exists
    IF admin_id IS NOT NULL THEN

        notification_message := format(
            'Learner submitted training "%s" at "%s"',
            COALESCE(NEW.title, 'Unknown Training'),
            COALESCE(NEW.organization, 'Unknown Organization')
        );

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
            human_type || '_approval',
            'New Training Submission',
            notification_message,
            FALSE,
            NOW()
        );

        RAISE NOTICE '✅ Admin notification created for %', admin_id;
    ELSE
        RAISE NOTICE '⚠️ No admin found for learner %', NEW.learner_id;
    END IF;

    RETURN NEW;
EXCEPTION WHEN OTHERS THEN
    -- A failed notification must not undo the trainings write (e.g. course completion).
    RAISE WARNING 'notify_training_admin: notification skipped for training %: %', NEW.id, SQLERRM;
    RETURN NEW;
END;
$function$;
