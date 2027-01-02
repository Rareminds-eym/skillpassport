-- Attendance PRD v1.2, step M1 (grants only).
-- Only the server (service_role) may call these two attendance functions.
-- Before this migration, baseline L51288-51290 and L52227-52229 grant both to anon and authenticated.
-- The only callers found in code use the service client:
--   functions/api/college-admin/attendance.ts (import-attendance, unscoped service client)
--   functions/api/learners/management.ts (getServiceClient)
-- The table policies legacy_record_browser_access and legacy_session_browser_access are NOT changed here;
-- they wait for the anonymous-access decision (open question Q12).

-- PUBLIC is revoked as well: PostgreSQL gives EXECUTE to PUBLIC by default, and no earlier migration
-- revokes it for these two functions, so removing only anon/authenticated would not close access.
REVOKE ALL ON FUNCTION "public"."check_attendance_alerts"() FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."check_attendance_alerts"() FROM "anon";
REVOKE ALL ON FUNCTION "public"."check_attendance_alerts"() FROM "authenticated";
GRANT EXECUTE ON FUNCTION "public"."check_attendance_alerts"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."import_college_attendance_records"("p_session_id" "uuid", "p_records" "jsonb", "p_marked_by" "uuid") FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."import_college_attendance_records"("p_session_id" "uuid", "p_records" "jsonb", "p_marked_by" "uuid") FROM "anon";
REVOKE ALL ON FUNCTION "public"."import_college_attendance_records"("p_session_id" "uuid", "p_records" "jsonb", "p_marked_by" "uuid") FROM "authenticated";
GRANT EXECUTE ON FUNCTION "public"."import_college_attendance_records"("p_session_id" "uuid", "p_records" "jsonb", "p_marked_by" "uuid") TO "service_role";
