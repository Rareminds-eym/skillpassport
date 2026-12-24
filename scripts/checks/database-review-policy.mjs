import { sqlSha256 } from './database-integrity.mjs';

export const REVIEWABLE = new Set([
  'Sequence changes require explicit schema-owner policy.',
  'Unrestricted UPDATE requires schema-owner review.',
  'DELETE requires schema-owner review.',
  'Destructive schema change requires schema-owner review.',
  'Non-SQL or SECURITY DEFINER routines require schema-owner review.',
  'Opaque top-level function execution requires schema-owner review.',
]);
// This policy is loaded from the target checkout, never from candidate files.
// Hard errors (internal history, unsafe commands, timeouts, syntax, secrets) cannot be waived.
export function reviewedErrors(path, bytes, errors, policy) {
  const entry = policy.files?.[path];
  if (!entry) return errors;
  if (policy.version !== 1 || entry.sha256 !== sqlSha256(bytes) || typeof entry.reason !== 'string' || entry.reason.length < 20 ||
      !/^https:\/\/github\.com\/Rareminds-eym\/skillpassport\/pull\/\d+$/.test(entry.review ?? '') ||
      !Array.isArray(entry.allow) || entry.allow.some(message => !REVIEWABLE.has(message))) throw new Error(`${path}: invalid trusted review exception.`);
  return errors.filter(error => !entry.allow.includes(error));
}
