import { z } from 'zod';

const organizationId = z.string().trim().uuid();

/** The Rareminds platform organization from the PLATFORM_ORG_ID deployment variable; null when missing or invalid. */
export function platformOrgId(env: { PLATFORM_ORG_ID?: unknown } | null | undefined): string | null {
  const parsed = organizationId.safeParse(env?.PLATFORM_ORG_ID);
  return parsed.success ? parsed.data.toLowerCase() : null;
}
