-- ============================================================================
-- Move all SkillEcosystem Connect enums, functions, and tables from `connect`
-- schema into `public` schema (all tables already carry `connect_` prefix).
-- ============================================================================

-- 1. Move enum types to public
ALTER TYPE connect.session_mode SET SCHEMA public;
ALTER TYPE connect.policy_state SET SCHEMA public;
ALTER TYPE connect.source_system SET SCHEMA public;
ALTER TYPE connect.session_state SET SCHEMA public;
ALTER TYPE connect.provider_room_state SET SCHEMA public;
ALTER TYPE connect.participant_role SET SCHEMA public;
ALTER TYPE connect.admission_state SET SCHEMA public;
ALTER TYPE connect.approval_state SET SCHEMA public;
ALTER TYPE connect.admission_kind SET SCHEMA public;
ALTER TYPE connect.invitation_state SET SCHEMA public;
ALTER TYPE connect.permission_kind SET SCHEMA public;
ALTER TYPE connect.track_source SET SCHEMA public;
ALTER TYPE connect.media_grant_state SET SCHEMA public;
ALTER TYPE connect.attendance_quality SET SCHEMA public;
ALTER TYPE connect.reconciliation_state SET SCHEMA public;
ALTER TYPE connect.scan_state SET SCHEMA public;
ALTER TYPE connect.recording_state SET SCHEMA public;
ALTER TYPE connect.publication_state SET SCHEMA public;
ALTER TYPE connect.resource_kind SET SCHEMA public;
ALTER TYPE connect.resource_state SET SCHEMA public;
ALTER TYPE connect.event_state SET SCHEMA public;
ALTER TYPE connect.actor_type SET SCHEMA public;
ALTER TYPE connect.command_state SET SCHEMA public;
ALTER TYPE connect.outbox_state SET SCHEMA public;
ALTER TYPE connect.reservation_state SET SCHEMA public;
ALTER TYPE connect.usage_state SET SCHEMA public;
ALTER TYPE connect.channel_type SET SCHEMA public;
ALTER TYPE connect.channel_state SET SCHEMA public;
ALTER TYPE connect.message_state SET SCHEMA public;

-- 2. Rename and move trigger helper function to public (avoids collision with existing public.set_updated_at)
ALTER FUNCTION connect.set_updated_at() RENAME TO connect_set_updated_at;
ALTER FUNCTION connect.connect_set_updated_at() SET SCHEMA public;

-- 3. Move all 26 connect_* tables to public
ALTER TABLE connect.connect_policy_versions SET SCHEMA public;
ALTER TABLE connect.connect_mode_flags SET SCHEMA public;
ALTER TABLE connect.connect_containers SET SCHEMA public;
ALTER TABLE connect.connect_rooms SET SCHEMA public;
ALTER TABLE connect.connect_sessions SET SCHEMA public;
ALTER TABLE connect.connect_session_participants SET SCHEMA public;
ALTER TABLE connect.connect_session_audiences SET SCHEMA public;
ALTER TABLE connect.connect_participant_attribution SET SCHEMA public;
ALTER TABLE connect.connect_requests SET SCHEMA public;
ALTER TABLE connect.connect_invitations SET SCHEMA public;
ALTER TABLE connect.connect_session_permissions SET SCHEMA public;
ALTER TABLE connect.connect_media_grants SET SCHEMA public;
ALTER TABLE connect.connect_attendance_intervals SET SCHEMA public;
ALTER TABLE connect.connect_attendance_summary SET SCHEMA public;
ALTER TABLE connect.connect_recordings SET SCHEMA public;
ALTER TABLE connect.connect_recording_publications SET SCHEMA public;
ALTER TABLE connect.connect_resources SET SCHEMA public;
ALTER TABLE connect.connect_session_resources SET SCHEMA public;
ALTER TABLE connect.connect_webhook_events SET SCHEMA public;
ALTER TABLE connect.connect_commands SET SCHEMA public;
ALTER TABLE connect.connect_outbox SET SCHEMA public;
ALTER TABLE connect.connect_audit_logs SET SCHEMA public;
ALTER TABLE connect.connect_quota_reservations SET SCHEMA public;
ALTER TABLE connect.connect_usage_events SET SCHEMA public;
ALTER TABLE connect.connect_chat_channels SET SCHEMA public;
ALTER TABLE connect.connect_messages SET SCHEMA public;

-- 4. Least-privilege grants on moved tables (service_role only; RLS remains enabled)
REVOKE ALL ON
  public.connect_policy_versions,
  public.connect_mode_flags,
  public.connect_containers,
  public.connect_rooms,
  public.connect_sessions,
  public.connect_session_participants,
  public.connect_session_audiences,
  public.connect_participant_attribution,
  public.connect_requests,
  public.connect_invitations,
  public.connect_session_permissions,
  public.connect_media_grants,
  public.connect_attendance_intervals,
  public.connect_attendance_summary,
  public.connect_recordings,
  public.connect_recording_publications,
  public.connect_resources,
  public.connect_session_resources,
  public.connect_webhook_events,
  public.connect_commands,
  public.connect_outbox,
  public.connect_audit_logs,
  public.connect_quota_reservations,
  public.connect_usage_events,
  public.connect_chat_channels,
  public.connect_messages
FROM PUBLIC, anon, authenticated;

GRANT ALL ON
  public.connect_policy_versions,
  public.connect_mode_flags,
  public.connect_containers,
  public.connect_rooms,
  public.connect_sessions,
  public.connect_session_participants,
  public.connect_session_audiences,
  public.connect_participant_attribution,
  public.connect_requests,
  public.connect_invitations,
  public.connect_session_permissions,
  public.connect_media_grants,
  public.connect_attendance_intervals,
  public.connect_attendance_summary,
  public.connect_recordings,
  public.connect_recording_publications,
  public.connect_resources,
  public.connect_session_resources,
  public.connect_webhook_events,
  public.connect_commands,
  public.connect_outbox,
  public.connect_audit_logs,
  public.connect_quota_reservations,
  public.connect_usage_events,
  public.connect_chat_channels,
  public.connect_messages
TO service_role;

GRANT EXECUTE ON FUNCTION public.connect_set_updated_at() TO service_role;

-- 5. Drop now-empty connect schema
DROP SCHEMA IF EXISTS connect;
