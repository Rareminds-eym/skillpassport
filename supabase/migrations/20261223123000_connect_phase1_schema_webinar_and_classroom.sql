-- ============================================================================
-- SkillEcosystem Connect — Phase 1 Database Schema
-- Isolated schema: connect (26 tables, 29 custom ENUM types)
-- Additive migration: does NOT modify any existing public.* tables or flows.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS connect;

-- ============================================================================
-- 1. Custom PostgreSQL ENUM Types (29 ENUMs)
-- ============================================================================

DO $$ BEGIN CREATE TYPE connect.session_mode AS ENUM ('classroom', 'webinar'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.policy_state AS ENUM ('draft', 'approved', 'retired'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.source_system AS ENUM ('lms', 'lte'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.session_state AS ENUM ('draft', 'scheduled', 'starting', 'live', 'ending', 'ended', 'cancelled', 'start_failed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.provider_room_state AS ENUM ('creating', 'active', 'closing', 'closed', 'failed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.participant_role AS ENUM ('teacher', 'learner', 'host', 'co_host', 'presenter', 'moderator', 'attendee'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.admission_state AS ENUM ('assigned', 'admitted', 'removed', 'revoked'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.approval_state AS ENUM ('pending', 'approved', 'rejected', 'revoked', 'expired'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.admission_kind AS ENUM ('invitation', 'registration'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.invitation_state AS ENUM ('pending', 'accepted', 'rejected', 'revoked', 'expired'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.permission_kind AS ENUM ('administrative', 'media'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.track_source AS ENUM ('camera', 'microphone', 'screen_share'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.media_grant_state AS ENUM ('pending', 'issued', 'revoked', 'failed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.attendance_quality AS ENUM ('verified', 'incomplete'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.reconciliation_state AS ENUM ('pending', 'processing', 'reconciled', 'incomplete', 'failed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.scan_state AS ENUM ('pending', 'passed', 'failed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.recording_state AS ENUM ('requested', 'recording', 'processing', 'ready', 'failed', 'deletion_pending', 'deleted'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.publication_state AS ENUM ('unpublished', 'published', 'expired', 'revoked'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.resource_kind AS ENUM ('file', 'link'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.resource_state AS ENUM ('pending', 'ready', 'revoked', 'deleted'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.event_state AS ENUM ('pending', 'processing', 'processed', 'failed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.actor_type AS ENUM ('user', 'system'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.command_state AS ENUM ('pending', 'running', 'succeeded', 'failed', 'uncertain'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.outbox_state AS ENUM ('pending', 'processing', 'delivered', 'failed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.reservation_state AS ENUM ('held', 'committed', 'released', 'uncertain'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.usage_state AS ENUM ('estimated', 'final'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.channel_type AS ENUM ('group', 'org', 'section', 'moderator', 'announcements', 'qna'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.channel_state AS ENUM ('open', 'closed', 'archived'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE connect.message_state AS ENUM ('visible', 'hidden', 'pending', 'removed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Shared updated_at trigger helper
CREATE OR REPLACE FUNCTION connect.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- ============================================================================
-- A. Policy and Configuration (Tables 01 - 02)
-- ============================================================================

-- Table 01: connect_policy_versions
CREATE TABLE IF NOT EXISTS connect.connect_policy_versions (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_org_id         UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  mode                 connect.session_mode NOT NULL,
  version              BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  status               connect.policy_state NOT NULL DEFAULT 'draft',
  max_participants     INTEGER NOT NULL CHECK (max_participants > 0),
  max_duration_seconds INTEGER NOT NULL CHECK (max_duration_seconds > 0),
  recording_enabled    BOOLEAN NOT NULL DEFAULT false,
  chat_enabled         BOOLEAN NOT NULL DEFAULT false,
  screen_share_enabled BOOLEAN NOT NULL DEFAULT false,
  approved_by          UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  approved_at          TIMESTAMPTZ,
  created_by           UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by           UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_connect_policy_org_mode_ver UNIQUE (owner_org_id, mode, version),
  CONSTRAINT chk_connect_policy_approved CHECK (
    status <> 'approved' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_connect_policy_active_approved
  ON connect.connect_policy_versions (owner_org_id, mode)
  WHERE status = 'approved';

CREATE INDEX IF NOT EXISTS idx_connect_policy_org_mode_status
  ON connect.connect_policy_versions (owner_org_id, mode, status);

CREATE TRIGGER trg_connect_policy_versions_updated_at
  BEFORE UPDATE ON connect.connect_policy_versions
  FOR EACH ROW EXECUTE FUNCTION connect.set_updated_at();

-- Table 02: connect_mode_flags
CREATE TABLE IF NOT EXISTS connect.connect_mode_flags (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  mode       connect.session_mode NOT NULL,
  enabled    BOOLEAN NOT NULL DEFAULT false,
  version    BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_by UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_connect_mode_flags_org_mode UNIQUE (org_id, mode)
);

CREATE TRIGGER trg_connect_mode_flags_updated_at
  BEFORE UPDATE ON connect.connect_mode_flags
  FOR EACH ROW EXECUTE FUNCTION connect.set_updated_at();

-- ============================================================================
-- B. Session Management (Tables 03 - 05)
-- ============================================================================

-- Table 03: connect_containers
CREATE TABLE IF NOT EXISTS connect.connect_containers (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_org_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  title        TEXT NOT NULL CHECK (length(trim(title)) > 0),
  description  TEXT,
  version      BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by   UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by   UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_by  UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  archived_at  TIMESTAMPTZ,
  CONSTRAINT chk_connect_containers_archive CHECK (
    (archived_by IS NULL AND archived_at IS NULL) OR (archived_by IS NOT NULL AND archived_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_connect_containers_org_created
  ON connect.connect_containers (owner_org_id, created_at);

CREATE TRIGGER trg_connect_containers_updated_at
  BEFORE UPDATE ON connect.connect_containers
  FOR EACH ROW EXECUTE FUNCTION connect.set_updated_at();

-- Table 04: connect_rooms
CREATE TABLE IF NOT EXISTS connect.connect_rooms (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  container_id UUID NOT NULL REFERENCES connect.connect_containers(id) ON DELETE RESTRICT,
  title        TEXT NOT NULL CHECK (length(trim(title)) > 0),
  description  TEXT,
  version      BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by   UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by   UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_by  UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  archived_at  TIMESTAMPTZ,
  CONSTRAINT chk_connect_rooms_archive CHECK (
    (archived_by IS NULL AND archived_at IS NULL) OR (archived_by IS NOT NULL AND archived_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_connect_rooms_container_archived
  ON connect.connect_rooms (container_id, archived_at);

CREATE TRIGGER trg_connect_rooms_updated_at
  BEFORE UPDATE ON connect.connect_rooms
  FOR EACH ROW EXECUTE FUNCTION connect.set_updated_at();

-- Table 05: connect_sessions
CREATE TABLE IF NOT EXISTS connect.connect_sessions (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  logical_room_id     UUID REFERENCES connect.connect_rooms(id) ON DELETE RESTRICT,
  policy_version_id   UUID NOT NULL REFERENCES connect.connect_policy_versions(id) ON DELETE RESTRICT,
  sponsor_scope       TEXT NOT NULL,
  sponsor_ref         TEXT NOT NULL,
  title               TEXT NOT NULL CHECK (length(trim(title)) > 0),
  description         TEXT,
  source_system       connect.source_system,
  source_key          TEXT,
  scheduled_start     TIMESTAMPTZ NOT NULL,
  scheduled_end       TIMESTAMPTZ NOT NULL,
  time_zone           TEXT NOT NULL,
  actual_start        TIMESTAMPTZ,
  actual_end          TIMESTAMPTZ,
  state               connect.session_state NOT NULL DEFAULT 'draft',
  provider_project    TEXT,
  provider_room_name  TEXT,
  provider_room_sid   TEXT,
  provider_state      connect.provider_room_state,
  provider_created_at TIMESTAMPTZ,
  provider_closed_at  TIMESTAMPTZ,
  audience_version    BIGINT CHECK (audience_version IS NULL OR audience_version > 0),
  version             BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by          UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by          UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_by        UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  cancelled_at        TIMESTAMPTZ,
  cancellation_reason TEXT,
  CONSTRAINT chk_connect_sessions_sched_window CHECK (scheduled_end > scheduled_start),
  CONSTRAINT chk_connect_sessions_actual_window CHECK (
    actual_start IS NULL OR actual_end IS NULL OR actual_end >= actual_start
  ),
  CONSTRAINT chk_connect_sessions_source_pair CHECK (
    (source_system IS NULL AND source_key IS NULL) OR (source_system IS NOT NULL AND source_key IS NOT NULL)
  ),
  CONSTRAINT uq_connect_sessions_provider_name UNIQUE (provider_project, provider_room_name),
  CONSTRAINT uq_connect_sessions_provider_sid UNIQUE (provider_project, provider_room_sid)
);

CREATE INDEX IF NOT EXISTS idx_connect_sessions_state_start
  ON connect.connect_sessions (state, scheduled_start);
CREATE INDEX IF NOT EXISTS idx_connect_sessions_room_start
  ON connect.connect_sessions (logical_room_id, scheduled_start);
CREATE INDEX IF NOT EXISTS idx_connect_sessions_source_start
  ON connect.connect_sessions (source_system, source_key, scheduled_start);
CREATE INDEX IF NOT EXISTS idx_connect_sessions_policy
  ON connect.connect_sessions (policy_version_id);

CREATE TRIGGER trg_connect_sessions_updated_at
  BEFORE UPDATE ON connect.connect_sessions
  FOR EACH ROW EXECUTE FUNCTION connect.set_updated_at();

-- ============================================================================
-- C. Audience and Access Management (Tables 06 - 11)
-- ============================================================================

-- Table 06: connect_session_participants
CREATE TABLE IF NOT EXISTS connect.connect_session_participants (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id        UUID NOT NULL REFERENCES connect.connect_sessions(id) ON DELETE RESTRICT,
  user_id           UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  member_org_id     UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  assignment_ref    TEXT,
  role              connect.participant_role NOT NULL,
  grant_state       connect.admission_state NOT NULL DEFAULT 'assigned',
  version           BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by        UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  admitted_by       UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  admitted_at       TIMESTAMPTZ,
  revoked_by        UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  revoked_at        TIMESTAMPTZ,
  revocation_reason TEXT,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_connect_participants_session_user UNIQUE (session_id, user_id),
  CONSTRAINT uq_connect_participants_session_id UNIQUE (session_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_connect_participants_primary_host
  ON connect.connect_session_participants (session_id)
  WHERE role IN ('teacher', 'host') AND grant_state IN ('assigned', 'admitted');

CREATE INDEX IF NOT EXISTS idx_connect_participants_user_state
  ON connect.connect_session_participants (user_id, grant_state);
CREATE INDEX IF NOT EXISTS idx_connect_participants_session_org_state
  ON connect.connect_session_participants (session_id, member_org_id, grant_state);

CREATE TRIGGER trg_connect_session_participants_updated_at
  BEFORE UPDATE ON connect.connect_session_participants
  FOR EACH ROW EXECUTE FUNCTION connect.set_updated_at();

-- Table 07: connect_session_audiences
CREATE TABLE IF NOT EXISTS connect.connect_session_audiences (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id          UUID NOT NULL REFERENCES connect.connect_sessions(id) ON DELETE RESTRICT,
  target_org_id       UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  group_type          TEXT NOT NULL,
  group_key           TEXT NOT NULL,
  snapshot_version    BIGINT NOT NULL DEFAULT 1 CHECK (snapshot_version > 0),
  approval_status     connect.approval_state NOT NULL DEFAULT 'pending',
  requested_by        UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  requested_at        TIMESTAMPTZ,
  decided_by          UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  decided_at          TIMESTAMPTZ,
  approval_expires_at TIMESTAMPTZ,
  decision_reason     TEXT,
  version             BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by          UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_connect_audiences_session_id UNIQUE (session_id, id),
  CONSTRAINT uq_connect_audiences_target UNIQUE (session_id, target_org_id, group_type, group_key, snapshot_version),
  CONSTRAINT chk_connect_audiences_decision CHECK (
    approval_status NOT IN ('approved', 'rejected') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_connect_audiences_session_snapshot
  ON connect.connect_session_audiences (session_id, snapshot_version);
CREATE INDEX IF NOT EXISTS idx_connect_audiences_org_group
  ON connect.connect_session_audiences (target_org_id, group_type, group_key);

CREATE TRIGGER trg_connect_session_audiences_updated_at
  BEFORE UPDATE ON connect.connect_session_audiences
  FOR EACH ROW EXECUTE FUNCTION connect.set_updated_at();

-- Table 08: connect_participant_attribution
CREATE TABLE IF NOT EXISTS connect.connect_participant_attribution (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id     UUID NOT NULL REFERENCES connect.connect_sessions(id) ON DELETE RESTRICT,
  participant_id UUID NOT NULL,
  audience_id    UUID NOT NULL,
  attributed_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_connect_attribution_part_aud UNIQUE (participant_id, audience_id),
  CONSTRAINT fk_connect_attr_participant FOREIGN KEY (session_id, participant_id)
    REFERENCES connect.connect_session_participants(session_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_connect_attr_audience FOREIGN KEY (session_id, audience_id)
    REFERENCES connect.connect_session_audiences(session_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_connect_attr_session_participant
  ON connect.connect_participant_attribution (session_id, participant_id);
CREATE INDEX IF NOT EXISTS idx_connect_attr_session_audience
  ON connect.connect_participant_attribution (session_id, audience_id);

-- Table 09: connect_requests
CREATE TABLE IF NOT EXISTS connect.connect_requests (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id       UUID REFERENCES connect.connect_sessions(id) ON DELETE RESTRICT,
  requester_org_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  target_org_id    UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  requested_mode   connect.session_mode NOT NULL,
  summary          TEXT NOT NULL CHECK (length(trim(summary)) > 0),
  status           connect.approval_state NOT NULL DEFAULT 'pending',
  requested_by     UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  requested_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by       UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  decided_at       TIMESTAMPTZ,
  decision_reason  TEXT,
  expires_at       TIMESTAMPTZ,
  version          BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_connect_requests_decision CHECK (
    status NOT IN ('approved', 'rejected') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_connect_requests_target_status
  ON connect.connect_requests (target_org_id, status, requested_at);
CREATE INDEX IF NOT EXISTS idx_connect_requests_requester
  ON connect.connect_requests (requester_org_id, requested_at);
CREATE INDEX IF NOT EXISTS idx_connect_requests_session
  ON connect.connect_requests (session_id);

CREATE TRIGGER trg_connect_requests_updated_at
  BEFORE UPDATE ON connect.connect_requests
  FOR EACH ROW EXECUTE FUNCTION connect.set_updated_at();

-- Table 10: connect_invitations
CREATE TABLE IF NOT EXISTS connect.connect_invitations (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  participant_id UUID NOT NULL REFERENCES connect.connect_session_participants(id) ON DELETE RESTRICT,
  admission_kind connect.admission_kind NOT NULL,
  status         connect.invitation_state NOT NULL DEFAULT 'pending',
  invited_by     UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at     TIMESTAMPTZ NOT NULL,
  accepted_at    TIMESTAMPTZ,
  decided_by     UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  decided_at     TIMESTAMPTZ,
  revoked_by     UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  revoked_at     TIMESTAMPTZ,
  version        BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_connect_invitations_expiry CHECK (expires_at > created_at),
  CONSTRAINT chk_connect_invitations_accepted CHECK (status <> 'accepted' OR accepted_at IS NOT NULL),
  CONSTRAINT chk_connect_invitations_revoked CHECK (status <> 'revoked' OR (revoked_by IS NOT NULL AND revoked_at IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_connect_invitations_active
  ON connect.connect_invitations (participant_id)
  WHERE status IN ('pending', 'accepted');

CREATE INDEX IF NOT EXISTS idx_connect_invitations_part_status
  ON connect.connect_invitations (participant_id, status, expires_at);

CREATE TRIGGER trg_connect_invitations_updated_at
  BEFORE UPDATE ON connect.connect_invitations
  FOR EACH ROW EXECUTE FUNCTION connect.set_updated_at();

-- Table 11: connect_session_permissions
CREATE TABLE IF NOT EXISTS connect.connect_session_permissions (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id                UUID NOT NULL REFERENCES connect.connect_sessions(id) ON DELETE RESTRICT,
  participant_id            UUID NOT NULL,
  granted_by_participant_id UUID NOT NULL,
  permission_kind           connect.permission_kind NOT NULL,
  action_key                TEXT,
  track_source              connect.track_source,
  granted_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at                TIMESTAMPTZ NOT NULL,
  revoked_at                TIMESTAMPTZ,
  revoked_by                UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  revocation_reason         TEXT,
  CONSTRAINT fk_connect_perm_participant FOREIGN KEY (session_id, participant_id)
    REFERENCES connect.connect_session_participants(session_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_connect_perm_grantor FOREIGN KEY (session_id, granted_by_participant_id)
    REFERENCES connect.connect_session_participants(session_id, id) ON DELETE RESTRICT,
  CONSTRAINT chk_connect_perm_not_self CHECK (participant_id <> granted_by_participant_id),
  CONSTRAINT chk_connect_perm_expiry CHECK (expires_at > granted_at),
  CONSTRAINT chk_connect_perm_kind_fields CHECK (
    (permission_kind = 'administrative' AND action_key IS NOT NULL AND track_source IS NULL)
    OR
    (permission_kind = 'media' AND track_source IS NOT NULL AND action_key IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_connect_perm_active_admin
  ON connect.connect_session_permissions (session_id, participant_id, action_key)
  WHERE permission_kind = 'administrative' AND revoked_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_connect_perm_active_media
  ON connect.connect_session_permissions (session_id, participant_id, track_source)
  WHERE permission_kind = 'media' AND revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_connect_perm_session_part_exp
  ON connect.connect_session_permissions (session_id, participant_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_connect_perm_grantor
  ON connect.connect_session_permissions (session_id, granted_by_participant_id);

-- ============================================================================
-- D. Media and Attendance (Tables 12 - 14)
-- ============================================================================

-- Table 12: connect_media_grants
CREATE TABLE IF NOT EXISTS connect.connect_media_grants (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  participant_id      UUID NOT NULL REFERENCES connect.connect_session_participants(id) ON DELETE RESTRICT,
  provider_identity   TEXT NOT NULL UNIQUE,
  participant_version BIGINT NOT NULL CHECK (participant_version > 0),
  state               connect.media_grant_state NOT NULL DEFAULT 'pending',
  issued_at           TIMESTAMPTZ,
  expires_at          TIMESTAMPTZ NOT NULL,
  revoked_at          TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_connect_media_issued CHECK (state <> 'issued' OR (issued_at IS NOT NULL AND expires_at > issued_at)),
  CONSTRAINT chk_connect_media_revoked CHECK (state <> 'revoked' OR revoked_at IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_connect_media_grants_part_state
  ON connect.connect_media_grants (participant_id, state, expires_at);

CREATE TRIGGER trg_connect_media_grants_updated_at
  BEFORE UPDATE ON connect.connect_media_grants
  FOR EACH ROW EXECUTE FUNCTION connect.set_updated_at();

-- Table 13: connect_attendance_intervals
CREATE TABLE IF NOT EXISTS connect.connect_attendance_intervals (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  media_grant_id           UUID NOT NULL REFERENCES connect.connect_media_grants(id) ON DELETE RESTRICT,
  provider_participant_sid TEXT NOT NULL,
  join_event_key           TEXT NOT NULL,
  joined_at                TIMESTAMPTZ NOT NULL,
  left_at                  TIMESTAMPTZ,
  quality                  connect.attendance_quality NOT NULL,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_connect_att_interval_key UNIQUE (media_grant_id, join_event_key),
  CONSTRAINT chk_connect_att_interval_times CHECK (left_at IS NULL OR left_at >= joined_at)
);

CREATE INDEX IF NOT EXISTS idx_connect_att_intervals_grant_joined
  ON connect.connect_attendance_intervals (media_grant_id, joined_at);

CREATE TRIGGER trg_connect_attendance_intervals_updated_at
  BEFORE UPDATE ON connect.connect_attendance_intervals
  FOR EACH ROW EXECUTE FUNCTION connect.set_updated_at();

-- Table 14: connect_attendance_summary
CREATE TABLE IF NOT EXISTS connect.connect_attendance_summary (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  participant_id       UUID NOT NULL UNIQUE REFERENCES connect.connect_session_participants(id) ON DELETE RESTRICT,
  first_join           TIMESTAMPTZ,
  last_leave           TIMESTAMPTZ,
  connected_seconds    BIGINT NOT NULL DEFAULT 0 CHECK (connected_seconds >= 0),
  reconciliation_state connect.reconciliation_state NOT NULL DEFAULT 'pending',
  computed_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  revision             BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
  CONSTRAINT chk_connect_att_summary_times CHECK (
    first_join IS NULL OR last_leave IS NULL OR last_leave >= first_join
  )
);

CREATE INDEX IF NOT EXISTS idx_connect_att_summary_state
  ON connect.connect_attendance_summary (reconciliation_state, computed_at);

-- ============================================================================
-- E. Recording and Resources (Tables 15 - 18)
-- ============================================================================

-- Table 15: connect_recordings
CREATE TABLE IF NOT EXISTS connect.connect_recordings (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id         UUID NOT NULL REFERENCES connect.connect_sessions(id) ON DELETE RESTRICT,
  owner_org_id       UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  sponsor_scope      TEXT NOT NULL,
  sponsor_ref        TEXT NOT NULL,
  title              TEXT NOT NULL CHECK (length(trim(title)) > 0),
  consent_ref        TEXT NOT NULL,
  provider_egress_id TEXT,
  storage_key        TEXT UNIQUE,
  mime_type          TEXT,
  size_bytes         BIGINT CHECK (size_bytes IS NULL OR size_bytes >= 0),
  checksum           TEXT,
  duration_seconds   INTEGER CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
  scan_state         connect.scan_state NOT NULL DEFAULT 'pending',
  state              connect.recording_state NOT NULL DEFAULT 'requested',
  started_by         UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  started_at         TIMESTAMPTZ,
  stopped_by         UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  stopped_at         TIMESTAMPTZ,
  version            BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_by         UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  deleted_at         TIMESTAMPTZ,
  CONSTRAINT chk_connect_rec_times CHECK (started_at IS NULL OR stopped_at IS NULL OR stopped_at >= started_at),
  CONSTRAINT chk_connect_rec_ready CHECK (
    state <> 'ready' OR (storage_key IS NOT NULL AND scan_state = 'passed')
  )
);

CREATE INDEX IF NOT EXISTS idx_connect_recordings_session_state
  ON connect.connect_recordings (session_id, state);
CREATE INDEX IF NOT EXISTS idx_connect_recordings_org_created
  ON connect.connect_recordings (owner_org_id, created_at);

CREATE TRIGGER trg_connect_recordings_updated_at
  BEFORE UPDATE ON connect.connect_recordings
  FOR EACH ROW EXECUTE FUNCTION connect.set_updated_at();

-- Table 16: connect_recording_publications
CREATE TABLE IF NOT EXISTS connect.connect_recording_publications (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recording_id      UUID NOT NULL UNIQUE REFERENCES connect.connect_recordings(id) ON DELETE RESTRICT,
  policy_version_id UUID NOT NULL REFERENCES connect.connect_policy_versions(id) ON DELETE RESTRICT,
  approval_ref      TEXT,
  status            connect.publication_state NOT NULL DEFAULT 'unpublished',
  published_by      UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  published_at      TIMESTAMPTZ,
  expires_at        TIMESTAMPTZ,
  revoked_by        UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  revoked_at        TIMESTAMPTZ,
  version           BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_connect_pub_published CHECK (
    status <> 'published' OR (published_by IS NOT NULL AND published_at IS NOT NULL)
  ),
  CONSTRAINT chk_connect_pub_expiry CHECK (
    expires_at IS NULL OR published_at IS NULL OR expires_at > published_at
  )
);

CREATE INDEX IF NOT EXISTS idx_connect_pub_status_expiry
  ON connect.connect_recording_publications (status, expires_at);
CREATE INDEX IF NOT EXISTS idx_connect_pub_policy
  ON connect.connect_recording_publications (policy_version_id);

CREATE TRIGGER trg_connect_recording_publications_updated_at
  BEFORE UPDATE ON connect.connect_recording_publications
  FOR EACH ROW EXECUTE FUNCTION connect.set_updated_at();

-- Table 17: connect_resources
CREATE TABLE IF NOT EXISTS connect.connect_resources (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_org_id      UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  title             TEXT NOT NULL CHECK (length(trim(title)) > 0),
  resource_kind     connect.resource_kind NOT NULL,
  storage_key       TEXT UNIQUE,
  external_url      TEXT,
  mime_type         TEXT,
  size_bytes        BIGINT CHECK (size_bytes IS NULL OR size_bytes >= 0),
  checksum          TEXT,
  scan_state        connect.scan_state,
  state             connect.resource_state NOT NULL DEFAULT 'pending',
  upload_expires_at TIMESTAMPTZ,
  created_by        UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by        UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_connect_res_kind CHECK (
    (resource_kind = 'file' AND storage_key IS NOT NULL AND external_url IS NULL AND scan_state IS NOT NULL)
    OR
    (resource_kind = 'link' AND external_url IS NOT NULL AND storage_key IS NULL AND scan_state IS NULL)
  ),
  CONSTRAINT chk_connect_res_ready_file CHECK (
    NOT (resource_kind = 'file' AND state = 'ready') OR scan_state = 'passed'
  )
);

CREATE INDEX IF NOT EXISTS idx_connect_resources_org_state
  ON connect.connect_resources (owner_org_id, state);

CREATE TRIGGER trg_connect_resources_updated_at
  BEFORE UPDATE ON connect.connect_resources
  FOR EACH ROW EXECUTE FUNCTION connect.set_updated_at();

-- Table 18: connect_session_resources
CREATE TABLE IF NOT EXISTS connect.connect_session_resources (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id  UUID NOT NULL REFERENCES connect.connect_sessions(id) ON DELETE RESTRICT,
  resource_id UUID NOT NULL REFERENCES connect.connect_resources(id) ON DELETE RESTRICT,
  attached_by UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  attached_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_by  UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  revoked_at  TIMESTAMPTZ,
  CONSTRAINT uq_connect_session_resource UNIQUE (session_id, resource_id),
  CONSTRAINT chk_connect_session_resource_revoke CHECK (
    (revoked_by IS NULL AND revoked_at IS NULL) OR (revoked_by IS NOT NULL AND revoked_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_connect_session_resources_res
  ON connect.connect_session_resources (resource_id);

-- ============================================================================
-- F. Backend Operations (Tables 19 - 22)
-- ============================================================================

-- Table 19: connect_webhook_events
CREATE TABLE IF NOT EXISTS connect.connect_webhook_events (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_project  TEXT NOT NULL,
  provider_event_id TEXT NOT NULL,
  event_type        TEXT NOT NULL,
  room_sid          TEXT,
  payload           JSONB NOT NULL,
  state             connect.event_state NOT NULL DEFAULT 'pending',
  attempts          INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  occurred_at       TIMESTAMPTZ,
  received_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  next_attempt_at   TIMESTAMPTZ,
  processed_at      TIMESTAMPTZ,
  lease_expires_at  TIMESTAMPTZ,
  last_error        TEXT,
  CONSTRAINT uq_connect_webhook_event UNIQUE (provider_project, provider_event_id),
  CONSTRAINT chk_connect_webhook_processed CHECK (state <> 'processed' OR processed_at IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_connect_webhook_state_next
  ON connect.connect_webhook_events (state, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_connect_webhook_state_lease
  ON connect.connect_webhook_events (state, lease_expires_at);
CREATE INDEX IF NOT EXISTS idx_connect_webhook_room
  ON connect.connect_webhook_events (provider_project, room_sid);

-- Table 20: connect_commands
CREATE TABLE IF NOT EXISTS connect.connect_commands (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_type       connect.actor_type NOT NULL,
  actor_user_id    UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  service_identity TEXT,
  scope_key        TEXT NOT NULL,
  operation_key    TEXT NOT NULL,
  request_hash     TEXT NOT NULL,
  session_id       UUID REFERENCES connect.connect_sessions(id) ON DELETE RESTRICT,
  recording_id     UUID REFERENCES connect.connect_recordings(id) ON DELETE RESTRICT,
  action_key       TEXT NOT NULL,
  state            connect.command_state NOT NULL DEFAULT 'pending',
  result_ref       TEXT,
  safe_response    JSONB,
  last_error       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at     TIMESTAMPTZ,
  expires_at       TIMESTAMPTZ,
  CONSTRAINT chk_connect_cmd_actor CHECK (
    (actor_type = 'user' AND actor_user_id IS NOT NULL AND service_identity IS NULL)
    OR
    (actor_type = 'system' AND service_identity IS NOT NULL AND actor_user_id IS NULL)
  ),
  CONSTRAINT uq_connect_cmd_user UNIQUE (actor_user_id, scope_key, operation_key),
  CONSTRAINT uq_connect_cmd_service UNIQUE (service_identity, scope_key, operation_key)
);

CREATE INDEX IF NOT EXISTS idx_connect_commands_session
  ON connect.connect_commands (session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_connect_commands_recording
  ON connect.connect_commands (recording_id, created_at);
CREATE INDEX IF NOT EXISTS idx_connect_commands_state
  ON connect.connect_commands (state, updated_at);

CREATE TRIGGER trg_connect_commands_updated_at
  BEFORE UPDATE ON connect.connect_commands
  FOR EACH ROW EXECUTE FUNCTION connect.set_updated_at();

-- Table 21: connect_outbox
CREATE TABLE IF NOT EXISTS connect.connect_outbox (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_key         TEXT NOT NULL UNIQUE,
  aggregate_type    TEXT NOT NULL,
  aggregate_id      UUID NOT NULL,
  aggregate_version BIGINT NOT NULL CHECK (aggregate_version > 0),
  event_type        TEXT NOT NULL,
  payload           JSONB NOT NULL,
  state             connect.outbox_state NOT NULL DEFAULT 'pending',
  attempts          INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  available_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  lease_expires_at  TIMESTAMPTZ,
  delivered_at      TIMESTAMPTZ,
  last_error        TEXT,
  CONSTRAINT chk_connect_outbox_delivered CHECK (state <> 'delivered' OR delivered_at IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_connect_outbox_state_avail
  ON connect.connect_outbox (state, available_at);
CREATE INDEX IF NOT EXISTS idx_connect_outbox_state_lease
  ON connect.connect_outbox (state, lease_expires_at);

-- Table 22: connect_audit_logs
CREATE TABLE IF NOT EXISTS connect.connect_audit_logs (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id       UUID REFERENCES connect.connect_sessions(id) ON DELETE RESTRICT,
  actor_type       connect.actor_type NOT NULL,
  actor_user_id    UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  service_identity TEXT,
  org_id           UUID REFERENCES public.organizations(id) ON DELETE RESTRICT,
  action_key       TEXT NOT NULL,
  entity_type      TEXT NOT NULL,
  entity_id        TEXT,
  reason           TEXT,
  before_safe      JSONB,
  after_safe       JSONB,
  request_id       TEXT NOT NULL,
  occurred_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_connect_audit_actor CHECK (
    (actor_type = 'user' AND actor_user_id IS NOT NULL AND service_identity IS NULL)
    OR
    (actor_type = 'system' AND service_identity IS NOT NULL AND actor_user_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_connect_audit_session
  ON connect.connect_audit_logs (session_id, occurred_at);
CREATE INDEX IF NOT EXISTS idx_connect_audit_org
  ON connect.connect_audit_logs (org_id, occurred_at);
CREATE INDEX IF NOT EXISTS idx_connect_audit_actor
  ON connect.connect_audit_logs (actor_user_id, occurred_at);

-- ============================================================================
-- G. Subscription and Usage (Tables 23 - 24)
-- ============================================================================

-- Table 23: connect_quota_reservations
CREATE TABLE IF NOT EXISTS connect.connect_quota_reservations (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  command_id     UUID NOT NULL REFERENCES connect.connect_commands(id) ON DELETE RESTRICT,
  participant_id UUID REFERENCES connect.connect_session_participants(id) ON DELETE RESTRICT,
  resource_key   TEXT NOT NULL,
  amount         BIGINT NOT NULL CHECK (amount > 0),
  unit           TEXT NOT NULL,
  state          connect.reservation_state NOT NULL DEFAULT 'held',
  receipt_ref    TEXT,
  expires_at     TIMESTAMPTZ NOT NULL,
  committed_at   TIMESTAMPTZ,
  released_at    TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_connect_quota_cmd_res UNIQUE (command_id, resource_key),
  CONSTRAINT chk_connect_quota_expiry CHECK (expires_at > created_at),
  CONSTRAINT chk_connect_quota_committed CHECK (state <> 'committed' OR committed_at IS NOT NULL),
  CONSTRAINT chk_connect_quota_released CHECK (state <> 'released' OR released_at IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_connect_quota_state_exp
  ON connect.connect_quota_reservations (state, expires_at);
CREATE INDEX IF NOT EXISTS idx_connect_quota_participant
  ON connect.connect_quota_reservations (participant_id);

CREATE TRIGGER trg_connect_quota_reservations_updated_at
  BEFORE UPDATE ON connect.connect_quota_reservations
  FOR EACH ROW EXECUTE FUNCTION connect.set_updated_at();

-- Table 24: connect_usage_events
CREATE TABLE IF NOT EXISTS connect.connect_usage_events (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id         UUID REFERENCES connect.connect_sessions(id) ON DELETE RESTRICT,
  recording_id       UUID REFERENCES connect.connect_recordings(id) ON DELETE RESTRICT,
  provider_project   TEXT NOT NULL,
  provider_usage_ref TEXT NOT NULL,
  resource_key       TEXT NOT NULL,
  amount             BIGINT NOT NULL CHECK (amount >= 0),
  unit               TEXT NOT NULL,
  period_start       TIMESTAMPTZ NOT NULL,
  period_end         TIMESTAMPTZ NOT NULL,
  state              connect.usage_state NOT NULL DEFAULT 'estimated',
  recorded_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  reconciled_at      TIMESTAMPTZ,
  CONSTRAINT chk_connect_usage_target CHECK ((session_id IS NOT NULL) <> (recording_id IS NOT NULL)),
  CONSTRAINT chk_connect_usage_period CHECK (period_end > period_start),
  CONSTRAINT uq_connect_usage_ref UNIQUE (provider_project, provider_usage_ref, resource_key)
);

CREATE INDEX IF NOT EXISTS idx_connect_usage_session_period
  ON connect.connect_usage_events (session_id, period_start);
CREATE INDEX IF NOT EXISTS idx_connect_usage_rec_period
  ON connect.connect_usage_events (recording_id, period_start);

-- ============================================================================
-- H. Communication (Tables 25 - 26)
-- ============================================================================

-- Table 25: connect_chat_channels
CREATE TABLE IF NOT EXISTS connect.connect_chat_channels (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id   UUID NOT NULL REFERENCES connect.connect_sessions(id) ON DELETE RESTRICT,
  audience_id  UUID,
  channel_type connect.channel_type NOT NULL,
  state        connect.channel_state NOT NULL DEFAULT 'open',
  created_by   UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_by    UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  closed_at    TIMESTAMPTZ,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_connect_channels_session_id UNIQUE (session_id, id),
  CONSTRAINT fk_connect_channels_audience FOREIGN KEY (session_id, audience_id)
    REFERENCES connect.connect_session_audiences(session_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_connect_channels_scope
  ON connect.connect_chat_channels (session_id, channel_type, COALESCE(audience_id, '00000000-0000-0000-0000-000000000000'::uuid));

CREATE INDEX IF NOT EXISTS idx_connect_channels_session_type
  ON connect.connect_chat_channels (session_id, channel_type);
CREATE INDEX IF NOT EXISTS idx_connect_channels_session_aud
  ON connect.connect_chat_channels (session_id, audience_id);

CREATE TRIGGER trg_connect_chat_channels_updated_at
  BEFORE UPDATE ON connect.connect_chat_channels
  FOR EACH ROW EXECUTE FUNCTION connect.set_updated_at();

-- Table 26: connect_messages
CREATE TABLE IF NOT EXISTS connect.connect_messages (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id          UUID NOT NULL REFERENCES connect.connect_sessions(id) ON DELETE RESTRICT,
  channel_id          UUID NOT NULL,
  participant_id      UUID NOT NULL,
  client_message_id   TEXT NOT NULL,
  reply_to_message_id UUID,
  body                TEXT NOT NULL CHECK (length(trim(body)) > 0),
  moderation_state    connect.message_state NOT NULL DEFAULT 'visible',
  sent_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  edited_at           TIMESTAMPTZ,
  moderated_by        UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  moderated_at        TIMESTAMPTZ,
  moderation_reason   TEXT,
  CONSTRAINT uq_connect_msg_client UNIQUE (channel_id, participant_id, client_message_id),
  CONSTRAINT uq_connect_msg_channel_id UNIQUE (channel_id, id),
  CONSTRAINT fk_connect_msg_channel FOREIGN KEY (session_id, channel_id)
    REFERENCES connect.connect_chat_channels(session_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_connect_msg_participant FOREIGN KEY (session_id, participant_id)
    REFERENCES connect.connect_session_participants(session_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_connect_msg_reply FOREIGN KEY (channel_id, reply_to_message_id)
    REFERENCES connect.connect_messages(channel_id, id) ON DELETE RESTRICT,
  CONSTRAINT chk_connect_msg_not_self_reply CHECK (reply_to_message_id IS NULL OR reply_to_message_id <> id),
  CONSTRAINT chk_connect_msg_edited CHECK (edited_at IS NULL OR edited_at >= sent_at)
);

CREATE INDEX IF NOT EXISTS idx_connect_messages_channel_sent
  ON connect.connect_messages (channel_id, sent_at, id);
CREATE INDEX IF NOT EXISTS idx_connect_messages_session_part
  ON connect.connect_messages (session_id, participant_id);
CREATE INDEX IF NOT EXISTS idx_connect_messages_reply
  ON connect.connect_messages (channel_id, reply_to_message_id);

-- ============================================================================
-- 4. Row Level Security & Least-Privilege Grants
-- ============================================================================

ALTER TABLE connect.connect_policy_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect.connect_mode_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect.connect_containers ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect.connect_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect.connect_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect.connect_session_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect.connect_session_audiences ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect.connect_participant_attribution ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect.connect_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect.connect_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect.connect_session_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect.connect_media_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect.connect_attendance_intervals ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect.connect_attendance_summary ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect.connect_recordings ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect.connect_recording_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect.connect_resources ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect.connect_session_resources ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect.connect_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect.connect_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect.connect_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect.connect_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect.connect_quota_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect.connect_usage_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect.connect_chat_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE connect.connect_messages ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON SCHEMA connect FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA connect TO service_role;
GRANT ALL ON ALL TABLES IN SCHEMA connect TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA connect TO service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA connect TO service_role;
