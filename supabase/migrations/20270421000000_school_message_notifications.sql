-- RQD-588: persistent notifications for school messages in both directions.
-- One notification per message; realtime publishing reads this exact saved row.
CREATE UNIQUE INDEX IF NOT EXISTS notifications_message_once
  ON public.notifications ((metadata->>'message_id'))
  WHERE type = 'new_message' AND metadata ? 'message_id';

CREATE OR REPLACE FUNCTION public.create_message_notification()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $function$
DECLARE
  recipient uuid;
  sender_name text;
  preference jsonb;
  target text;
  tab text;
BEGIN
  IF NOT (
    NEW.receiver_type = 'learner'
    OR (NEW.receiver_type = 'school_admin' AND NEW.sender_type IN ('learner', 'educator'))
    OR (NEW.receiver_type = 'educator' AND NEW.sender_type IN ('school_admin', 'learner'))
  ) THEN RETURN NEW; END IF;

  -- Current messages use login IDs; support historical profile IDs as well.
  SELECT id INTO recipient FROM public.users WHERE id = NEW.receiver_id;
  IF recipient IS NULL AND NEW.receiver_type = 'educator' THEN
    SELECT user_id INTO recipient FROM public.school_educators WHERE id = NEW.receiver_id;
  ELSIF recipient IS NULL AND NEW.receiver_type = 'learner' THEN
    SELECT user_id INTO recipient FROM public.learners WHERE id = NEW.receiver_id;
  END IF;
  IF recipient IS NULL THEN
    RAISE WARNING 'message_notification_recipient_missing message_id=% receiver_type=%', NEW.id, NEW.receiver_type;
    RETURN NEW;
  END IF;

  -- The existing setting explicitly controls recruiters, not school communication.
  IF NEW.receiver_type = 'learner' AND NEW.sender_type = 'recruiter' THEN
    SELECT notification_preferences->'recruitingMessages' INTO preference
      FROM public.user_settings WHERE user_id = recipient;
    IF preference = 'false'::jsonb THEN RETURN NEW; END IF;
  END IF;

  IF NEW.sender_type = 'educator' THEN
    SELECT coalesce(nullif(btrim(concat_ws(' ', first_name, last_name)), ''), email)
      INTO sender_name FROM public.school_educators
      WHERE user_id = NEW.sender_id OR id = NEW.sender_id
      ORDER BY (user_id = NEW.sender_id) DESC NULLS LAST LIMIT 1;
  ELSIF NEW.sender_type = 'learner' THEN
    SELECT coalesce(nullif(name, ''), nullif(profile->>'name', ''), email)
      INTO sender_name FROM public.learners
      WHERE user_id = NEW.sender_id OR id = NEW.sender_id
      ORDER BY (user_id = NEW.sender_id) DESC NULLS LAST LIMIT 1;
  ELSIF NEW.sender_type = 'recruiter' THEN
    SELECT coalesce(nullif(name, ''), email) INTO sender_name FROM public.recruiters WHERE id = NEW.sender_id;
  ELSE
    SELECT coalesce(nullif(btrim(concat_ws(' ', "firstName", "lastName")), ''), email)
      INTO sender_name FROM public.users WHERE id = NEW.sender_id;
  END IF;

  IF NEW.receiver_type = 'school_admin' THEN
    tab := CASE WHEN NEW.sender_type = 'educator' THEN 'educators' ELSE 'learners' END;
    target := '/school-admin/communication/messages-learner?tab=' || tab;
  ELSIF NEW.receiver_type = 'educator' THEN
    tab := CASE WHEN NEW.sender_type = 'school_admin' THEN 'admin' ELSE 'learners' END;
    target := '/educator/communication?tab=' || tab;
  ELSE
    tab := CASE NEW.sender_type WHEN 'school_admin' THEN 'admin' WHEN 'educator' THEN 'educators'
      WHEN 'college_admin' THEN 'college_admin' ELSE 'recruiters' END;
    target := '/learner/messages?tab=' || tab;
  END IF;
  -- Conversation IDs are generated identifiers; encode reserved URL characters.
  target := target || '&conversation=' || replace(replace(replace(replace(replace(
    NEW.conversation_id::text, '%', '%25'), '&', '%26'), '#', '%23'), '?', '%3F'), '+', '%2B');

  INSERT INTO public.notifications (recipient_id, type, title, message, read, action_url, metadata)
  VALUES (recipient, 'new_message', 'New message from ' || coalesce(sender_name, 'Someone'),
    substring(NEW.message_text FROM 1 FOR 100), false, target,
    jsonb_build_object('message_id', NEW.id::text, 'conversation_id', NEW.conversation_id::text))
  ON CONFLICT ((metadata->>'message_id')) WHERE type = 'new_message' AND metadata ? 'message_id' DO NOTHING;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Preserve message delivery, but expose the failed notification and SQLSTATE.
  RAISE WARNING 'message_notification_failed message_id=% receiver_type=% sqlstate=% error=%',
    NEW.id, NEW.receiver_type, SQLSTATE, SQLERRM;
  RETURN NEW;
END;
$function$;
