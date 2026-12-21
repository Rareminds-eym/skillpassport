export const ORGANIZATION_PHONE_ERROR = 'Enter a 10-digit phone number';

export function normalizeOrganizationPhone(value: string): string {
  return value.replace(/\s/g, '');
}

export function isValidOrganizationPhone(value: string): boolean {
  return value === '' || /^\d{10}$/.test(value);
}
