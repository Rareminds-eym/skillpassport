-- The maintenance bypass token is a secret. The previous public read policy
-- (USING (true)) let anyone holding the public anon key read it through
-- PostgREST and Realtime. Public readers keep access to every other key;
-- the token is read only by service-role server code and sp-dash.
DROP POLICY IF EXISTS "Enable read access for all users" ON "public"."app_config";

CREATE POLICY "Enable read access for all users" ON "public"."app_config"
    FOR SELECT
    USING ("key" <> 'maintenance_bypass_token');
