/**
 * SkillPassport grants platform staff roles (super_admin, rm_admin, rm_manager) no powers.
 * Platform administration lives in sp-dash. A system role reaching SkillPassport through a
 * token must not bypass staff, tenant or ownership checks, so no Function may test for one.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const FUNCTIONS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../functions');
const SYSTEM_ROLE_RE = /ROLE_CATEGORIES\.system|['"](?:super_admin|rm_admin|rm_manager)['"]/;

/** Files allowed to name a system role, and why. */
const ALLOWED: Record<string, string> = {
  'lib/roleCategories.ts': 'generated role vocabulary',
  'lib/user-roles.ts': 'display priority for picking a primary role; grants nothing',
  'lib/subscriptions/admin.ts': 'sp-dash subscription admin backend; requires super_admin in the platform org',
  'api/admin/subscriptions/recovery.ts': 'sp-dash subscription admin backend; requires super_admin in the platform org',
  'lib/connect-live-room.ts': 'room host token for the sp2 actor, which getActorFromUser grants only in the platform org',
  'lib/connect-policy.ts': 'Connect sp2 actor roles; getActorFromUser grants sp2 only in the configured platform org',
};

function collect(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return ['__tests__', '__typechecks__', 'node_modules'].includes(entry.name) ? [] : collect(full);
    return /\.ts$/.test(entry.name) && !/\.(test|d)\.ts$/.test(entry.name) ? [full] : [];
  });
}

describe('no platform admin in SkillPassport', () => {
  const offenders = collect(FUNCTIONS_ROOT)
    .map((abs) => path.relative(FUNCTIONS_ROOT, abs).split(path.sep).join('/'))
    .filter((rel) => SYSTEM_ROLE_RE.test(fs.readFileSync(path.join(FUNCTIONS_ROOT, rel), 'utf8')));

  it('no Function checks for a platform staff role outside the reviewed list', () => {
    expect(offenders.filter((rel) => !(rel in ALLOWED))).toEqual([]);
  });

  it('the reviewed list has no stale entries', () => {
    expect(Object.keys(ALLOWED).filter((rel) => !offenders.includes(rel))).toEqual([]);
  });
});
