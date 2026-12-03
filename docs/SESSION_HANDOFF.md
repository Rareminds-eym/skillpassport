# Session Handoff

## Workstream: SK-107 — School notification toggles → real delivery

**Status: PARTIALLY COMPLETE.** Attendance Alerts is fully wired end-to-end and
manually verified (notification confirmed in the real DB). Fee Reminders was
implemented, then **reverted at the user's request** — see that section below
before rebuilding it. 3 categories are blocked on missing backend features — do
not attempt to build those without re-confirming scope with the user first (see
"Blocked categories" below).

### Background

The school-admin Settings page has 5 "System Configuration" notification toggles.
They saved to the database correctly but were never connected to any actual
notification delivery, and were scoped to the wrong entity (per-admin-user instead
of per-school, so toggles didn't carry over across admins of the same school).

### Task 1 — Fix toggle storage scope (COMPLETE)

Toggles now save/read via `organizations.metadata.notificationSettings`
(an array of `{id, label, description, enabled}`, ids `"1"`–`"5"` in this order:
Attendance Alerts, Fee Reminders, Exam Notifications, Result Publishing, Career
Updates), keyed by `schoolId` instead of `user_id`. All admins of the same school
now share one set of toggles.

Files:
- `functions/api/school-admin/settings.ts` — `handleFetchNotificationSettings` /
  `handleSaveNotificationSettings`, plus `academicActions` list updated so
  `schoolId` is resolved/verified server-side via `resolveCurriculumSchool`
  (never trusted blindly from the request body).
- `src/pages/admin/schoolAdmin/Settings.tsx` — both fetch/save calls now send
  `schoolId: currentSchoolId`.

### Task 2 — Connect toggles to real delivery

**Shared infrastructure (used by both completed features below):**
- `functions/lib/schoolNotificationSettings.ts` — `shouldNotifySchool(supabase, schoolId, toggleId)`.
  Rule: only explicit `enabled: false` disables; missing row/metadata/entry all
  default to **enabled**; a lookup failure fails safe to **not** notify. Also
  exports `NOTIFICATION_TOGGLE_IDS` map (`attendanceAlerts: '1'`, `feeReminders: '2'`,
  `examNotifications: '3'`, `resultPublishing: '4'`, `careerUpdates: '5'`).
- Delivery is **in-app only** (insert into the shared `notifications` table,
  `recipient_id` = a real `auth` user id). **There is no parent/guardian login in
  this system** — only contact fields (`guardianEmail`/`guardianPhone`) on the
  student's own `learners` row. So "notify parents" currently means "notify the
  student's own account." True parent delivery (email/SMS to guardian contacts)
  would be separate, larger work using the existing `functions/api/email/*`
  service — flagged to the user, not started.
- Dedup convention: an `event_key` column on `notifications` (has a partial
  unique index where not null) — check-then-insert, not exception-driven, so it
  stays testable against the project's `FakeSupabase` test double.

**Fee Reminders — REVERTED (user request).** Was previously implemented,
unit-tested, and a real lookup bug in it was found and fixed, but the user then
asked to revert the feature itself (keeping the unrelated Fee Setup/Ledger
backend fixes below). Removed in this session:
- Deleted `functions/lib/feeReminders.ts` and its test
  `functions/lib/__tests__/feeReminders.test.ts`.
- Deleted `functions/api/cron/send-fee-reminders.ts` and its test
  `functions/api/cron/__tests__/send-fee-reminders.test.ts`.
- Reverted the `scheduled()` handler block in `sso-worker/src/index.ts` that
  dispatched the daily sweep (was riding the existing cron, no dedicated
  Cloudflare trigger existed to begin with, so nothing else to undo there).
- Left `functions/lib/schoolNotificationSettings.ts` **untouched** — it's shared
  infrastructure for all 5 toggles (including Attendance Alerts, which still
  needs it), not Fee-Reminders-specific. Its `NOTIFICATION_TOGGLE_IDS.feeReminders`
  entry staying in the shared map is harmless (just an id for a toggle whose
  delivery is no longer wired up).
- Verified post-revert: no remaining references anywhere in the codebase to the
  deleted files/exports; `schoolNotificationSettings`/`attendanceAlerts`/
  `attendance.ts` handler tests (13 tests) still pass unchanged.
- If this is picked back up later, re-read this section plus the git history
  around today's date for the original implementation details (stage schedule,
  event_key convention, etc.) before rebuilding from scratch.

**Attendance Alerts — COMPLETE, manually verified end-to-end.**
- `functions/lib/attendanceAlerts.ts` — `notifyAbsences()`: for each `'absent'`
  record, checks the school's toggle (id `"1"`), resolves the student's own
  account, dedupes via `event_key` =
  `attendance-alert:{learnerId}:{date}:{slotId}`, inserts the notification.
- `functions/api/educator/handlers/attendance.ts` —
  `handleSubmitSchoolAttendance` now calls `notifyAbsences()` right after the
  day's register insert succeeds, for just the rows marked `'absent'`.
- Tests (all passing): `functions/lib/__tests__/schoolNotificationSettings.test.ts`,
  `functions/lib/__tests__/attendanceAlerts.test.ts`,
  `functions/api/educator/handlers/__tests__/attendance.test.ts` (end-to-end
  through the real handler, including a resubmit-dedup case).
- **Manually verified in the real local DB**: enrolled learner Aarav Sharma
  (`learners.id edf2e668-...`, `user_id 1d575349-...`) was marked absent via the
  educator UI; confirmed a real `notifications` row was created —
  `recipient_id 1d575349-...`, title "Absence recorded", message "Aarav Sharma
  was marked absent on 2026-12-03.", `event_key
  attendance-alert:edf2e668-...:2026-12-03:86327222-...`. This workstream is done.

**Unrelated bugs found and fixed while manually testing Attendance Alerts**
(none of these are Fee Reminders or SK-107 scope, but fixing them was necessary
to get through manual testing — keep all of these, they were NOT part of the
Fee Reminders revert):
- `src/features/admin/ui/modals/ClassManagementModals.tsx` — missing
  `UserMinusIcon` import (pre-existing, dates to a commit months before this
  session) caused a `ReferenceError` crash whenever School Admin → Class
  Management rendered the "remove learner" button. Fixed the import.
- `src/pages/educator/MarkAttendance.tsx` — three separate spots reading
  `response.X` directly instead of `response.data.X` off the `apiPost` envelope
  (`{success, data, error, meta}`): `loadSchoolSchedule`, `processSchoolSlots`,
  and `startSchoolAttendanceSession` (the last one was missed in an earlier pass
  — caused the "Mark Attendance" detail view to always show 0 learners even
  when the period-list cards showed the correct count). All three fixed.
- `src/pages/educator/MarkAttendance.tsx` — `submitSchoolAttendance` sent
  `educatorId` but the backend (`handleSubmitSchoolAttendance` in
  `functions/api/educator/handlers/attendance.ts`) requires `educatorUserId`
  (pre-existing mismatch from a June 24 Supabase→API migration commit) — every
  submission 400'd. Fixed by also sending `educatorUserId`. Also replaced the
  blind `alert("Failed to submit attendance...")` with `toast.error(real
  message)` on failure, and added `toast.success(...)` on success (uses
  `react-hot-toast`, already mounted globally in `App.tsx`).
- `functions/api/college-admin/school-finance.ts` — the School Admin Fee
  Structure Setup screen's 5 actions (`get/create/update/delete/toggle-fee-
  structure`) pointed at a `school_fee_structures` table that **does not exist**
  in the schema at all (confirmed: `relation "school_fee_structures" does not
  exist`), while `learner_ledgers.fee_structure_id`'s FK points at the real
  `fee_structures` table (the one college-admin already uses). Every real
  create/update/delete from that screen was silently failing, so the UI only
  ever showed client-side mock fallback data. Repointed all 5 actions at
  `fee_structures`, packing the school-specific fields with no dedicated column
  (`class_id`, `class_name`, `fee_head`, `custom_fee_head`, `frequency`,
  `late_fee_percentage`) into the `fee_heads` jsonb column, unpacked via a new
  `toSchoolFeeStructure()` mapper on read; `college_id` doubles as the owning
  org id. Verified directly against the local DB that a school-shaped insert
  now satisfies all of `fee_structures`'s constraints.
- Still open / not yet fixed (found but out of scope for this session so far):
  `src/features/school-admin/ui/finance/hooks/useFeeStructures.ts` (`loadFeeStructures`)
  and `useFeeTracking.ts` (`loadLedgers`/`loadlearnersAsFallback`) both have the
  same `apiPost`-envelope bug — they read the raw envelope instead of
  `response.data`, so even now that the backend genuinely persists data, the
  Fee Structure Setup tab still shows hardcoded mock rows (`data.length` on the
  envelope is always `undefined` → falls to mock) and Fee Tracking silently
  swallows a thrown error into an empty state. Not fixed yet — explained to the
  user, who has not yet asked for it to be fixed.
- `src/features/school-admin/ui/finance/index.tsx` — `fetchSchoolId()` had the
  same envelope bug (`schoolResult.school_id` instead of
  `schoolResult.data.school_id`), which meant `schoolId` state never got set and
  both Fee tabs spun on an infinite loading spinner forever (their hooks'
  `loading` state defaults to `true` and only the schoolId-gated fetch call sets
  it back to `false`). **Fixed and verified** against the real DB (the admin's
  org row has both `admin_id` and `email` populated, so the lookup resolves).

### Blocked categories — do NOT implement without re-confirming scope first

Investigated and reported to the user; they have not asked for these to be built:
- **Exam Notifications** — no backend entity represents a scheduled school exam
  at all. Nothing to hook a notification into.
- **Result Publishing** — no backend "publish results" action exists for schools
  (only an unwired frontend screen).
- **Career Updates** — no discrete "career recommendation ready" event; the
  shared assessment-finalization code doesn't distinguish career assessments
  from any other type.

Building any of these means creating a new feature first, not just "connecting a
toggle" — bigger scope than this ticket as currently understood. If asked to
continue here, re-ask the user which of the 3 options discussed earlier they
want (build only the real triggers that exist / build minimal new triggers for
all 5 / stop and file follow-up tickets) before writing code.

### Manual testing — in progress, here's the exact state of the local dev environment

Local Supabase runs in Docker (`supabase_db_skillpassport`,
`supabase_db_sso-auth` containers — **two separate Postgres databases**, not
one). Query via `docker exec supabase_db_skillpassport psql -U postgres -d
postgres -c "..."` (similarly for `supabase_db_sso-auth`). The host OS clock is
deliberately set to **2026** (today in-session was Thu Dec 3, 2026) — this
matters because backend code like `handleGetSchoolSchedule` computes
`academic_year` from `new Date().getFullYear()`.

**Important finding:** the local DB appears to get reset periodically between
sessions (earlier test data — 3 re-imported students and 2 schools — vanished
partway through this session without anyone running a destructive command that
we issued). **Re-verify all the IDs below are still valid before trusting them**;
don't assume the environment persisted.

As of the end of this session:
- One school: `organizations.id = '8a38909c-269c-4670-9caf-02bb543758d7'`
  (name "sgsdfg").
- One educator correctly set up: `school_educators.id =
  'd15d5793-7875-45eb-b31d-698054885e43'` ("dfdf dd",
  `xofafic592@jobkeeping.com`), assigned to all 3 classes via
  `school_educator_class_assignments` (table otherwise still empty for every
  other educator in the system).
- 3 classes in `school_classes`, all under the above school: "Science" grade 10
  section A (`fb9e7344-...`), "Science" grade 9 section b — **lowercase b**
  (`7f66c0ce-...`), "Sicnece" grade 8 section C (`323c313a-...`). All show
  **0 enrolled learners** as of end of session.
- A published `timetables` row (`9d851b34-...`, academic_year `2026-2027`,
  status `published`) with 3 `timetable_slots`, all on Thursday
  (`day_of_week = 4`), one per class above, assigned to the educator above.
- **Found and fixed a real, pre-existing frontend bug** blocking manual testing,
  unrelated to SK-107 itself but surfaced by it: `src/pages/educator/
  MarkAttendance.tsx` was reading `response.slots` / `response.learnersByClass`
  / `response.attendanceRecords` directly off the raw `apiPost` result, but
  `apiPost` returns the full API envelope (`{success, data, error, meta}`) — so
  the real fields are under `response.data.*`. Fixed both `loadSchoolSchedule`
  (~line 283) and `processSchoolSlots` (~line 351) to read `response.data.X ||
  response.X || fallback`. **This fix has been applied but not yet confirmed
  working in the browser** (user was about to hard-refresh and re-check when
  this handoff was written).

### Current local dev test accounts (passwords set this session)

3 learners enrolled (1 per class), all with password `Test_123456`:
- Aarav Sharma — `aarav.sharma@school.com` (Grade 10 Section A — already marked
  absent and notification confirmed)
- Diya Patel — `diya.patel@school.com` (Grade 9 Section b)
- Arjun Reddy — `arjun.reddy@school.com` (Grade 8 Section C)

Passwords are set directly in `supabase_db_sso-auth`'s `public.users.password_hash`
via pgcrypto bcrypt (`crypt('Test_123456', gen_salt('bf', 12))`) — this project's
login is a custom bcrypt-based system (`sso-worker/src/lib/hash.ts`), not Supabase
GoTrue; GoTrue's `auth.users` in either local DB is unrelated/unused for these.

### Next steps, in order

1. Re-verify the DB state above is still intact (don't trust it blindly — see
   "Important finding").
2. Decide whether to fix the two still-open envelope-unwrap bugs in
   `useFeeStructures.ts` / `useFeeTracking.ts` (see "Unrelated bugs found and
   fixed" above) — currently the Fee Structure Setup tab shows hardcoded mock
   rows and Fee Tracking silently swallows a crash into an empty state, even
   though the backend now genuinely persists real data.
3. Decide with the user whether/how to rebuild Fee Reminders, now that it's
   been reverted — re-read the "Fee Reminders — REVERTED" section first.
4. Decide with the user how (or whether) to proceed on Exam Notifications /
   Result Publishing / Career Updates.

## How to keep this file current

Update this file every time you finish a step above or discover something that
changes it (a DB reset, a new bug, a decision the user made) — don't wait until
the end of a session. Move finished "Next steps" items into the relevant
section above with what was actually found, rather than deleting them. If the
user starts a genuinely new piece of work unrelated to SK-107, add a new
`## Workstream:` section rather than overwriting this one.
