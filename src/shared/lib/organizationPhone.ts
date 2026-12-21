export const ORGANIZATION_PHONE_ERROR = 'Enter a 10-digit phone number';

export function isValidOrganizationPhone(value: string): boolean {
  return value === '' || /^(?:\+91)?\d{10}$/.test(value);
}
