// The 75% low-attendance warnings are switched off: no minimum percentage is approved yet (D-03), and neither is
// how late and excused count (D-04). Percentages are still shown, without a good/bad colour.
// When Product approves the rule, check the numbers, set this to true and do the same for
// SHOW_ATTENDANCE_THRESHOLD in functions/api/college-admin/attendance.ts.
export const SHOW_ATTENDANCE_THRESHOLD: boolean = false;

// Evidence is free text. Only a valid http or https address in it may become a link; the rest stays plain text.
export const evidenceParts = (value: string) => {
  const found = value.match(/https?:\/\/\S+/i)?.[0].replace(/[.,;]+$/, "");
  let url: string | null = null;
  try {
    if (found && new URL(found).hostname) url = found;
  } catch {
    // Not a real address: show it as text.
  }
  return { url, label: (url ? value.replace(url, "") : value).trim() };
};
