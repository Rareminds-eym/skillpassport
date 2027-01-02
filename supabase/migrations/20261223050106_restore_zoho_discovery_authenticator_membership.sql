-- The squashed baseline (pg_dump) omits role memberships, so fresh databases
-- lost this grant from the archived Zoho discovery migration. Without it
-- PostgREST cannot SET ROLE zoho_discovery for the restricted reader JWT.
GRANT zoho_discovery TO authenticator;
