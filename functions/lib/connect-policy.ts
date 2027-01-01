export type PolicyActor = 'sp2' | 'SCH' | 'COL' | 'UNI' | 'REC' | 'EDU' | 'LRN';
export type PolicyDecision = 'S' | 'A' | 'DENY';
/** Platform staff roles; they act as sp2 only inside the platform organization (see getActorFromUser). */
export const SP2_ROLES: readonly string[] = ['super_admin', 'platform_admin', 'rm_admin', 'sp2'];

const MATRIX: Record<PolicyActor, Record<PolicyActor, PolicyDecision>> = {
  sp2: { sp2: 'S', SCH: 'S', COL: 'S', UNI: 'S', REC: 'S', EDU: 'S', LRN: 'S' },
  SCH: { sp2: 'A', SCH: 'S', COL: 'A', UNI: 'A', REC: 'A', EDU: 'S', LRN: 'S' },
  COL: { sp2: 'A', SCH: 'A', COL: 'S', UNI: 'A', REC: 'A', EDU: 'S', LRN: 'S' },
  UNI: { sp2: 'A', SCH: 'A', COL: 'S', UNI: 'S', REC: 'A', EDU: 'S', LRN: 'S' },
  REC: { sp2: 'A', SCH: 'A', COL: 'A', UNI: 'A', REC: 'S', EDU: 'A', LRN: 'A' },
  EDU: { sp2: 'A', SCH: 'A', COL: 'A', UNI: 'A', REC: 'A', EDU: 'S', LRN: 'S' },
  LRN: { sp2: 'DENY', SCH: 'DENY', COL: 'DENY', UNI: 'DENY', REC: 'DENY', EDU: 'DENY', LRN: 'DENY' },
};

/**
 * Maps an SSO/application role string (or roles array) into the Connect Policy Matrix actor.
 */
export function mapRoleToPolicyActor(roleInput?: string | readonly string[] | null): PolicyActor {
  const list = Array.isArray(roleInput)
    ? roleInput
    : roleInput
      ? [roleInput]
      : [];

  const normalized = list.map((r) => String(r).toLowerCase());
  if (normalized.some((r) => SP2_ROLES.includes(r))) return 'sp2';
  if (normalized.some((r) => r.includes('university') && r.includes('admin'))) return 'UNI';
  if (normalized.some((r) => r.includes('college') && r.includes('admin'))) return 'COL';
  if (normalized.some((r) => r.includes('school') && r.includes('admin'))) return 'SCH';
  if (normalized.some((r) => r.includes('recruiter'))) return 'REC';
  if (normalized.some((r) => r.includes('educator') || r.includes('teacher') || r.includes('lecturer') || r.includes('trainer'))) return 'EDU';
  if (normalized.some((r) => r === 'admin')) return 'COL';
  return 'LRN';
}

/**
 * Evaluates the Cross-Organization Policy Matrix (S = direct, A = approval required).
 * Handles S/A cells: same organization (or affiliated college under a university) -> 'S';
 * external organization -> 'A'.
 */
export function evaluateTargetPolicy(input: {
  actor: PolicyActor;
  actorOrgId: string | null;
  target: PolicyActor;
  targetOrgId: string;
  affiliatedOrgIds?: string[];
}): PolicyDecision {
  if (input.actor === 'LRN') return 'DENY';
  if (input.actor === 'sp2') return 'S';

  const base = MATRIX[input.actor][input.target];
  if (base === 'DENY') return 'DENY';
  if (base === 'A') return 'A';

  // For S cells on non-SP2 actors: same org or affiliated org = S, external org = A
  if (input.actorOrgId && input.actorOrgId === input.targetOrgId) {
    return 'S';
  }
  if (
    input.actor === 'UNI' &&
    input.target === 'COL' &&
    input.affiliatedOrgIds?.includes(input.targetOrgId)
  ) {
    return 'S';
  }
  return 'A';
}

export function isAdminPolicyActor(actor: PolicyActor): boolean {
  return actor === 'sp2' || actor === 'SCH' || actor === 'COL' || actor === 'UNI';
}
