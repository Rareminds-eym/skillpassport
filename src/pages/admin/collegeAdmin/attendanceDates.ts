// One date style for the attendance admin pages: "26 Dec 2026" and "31 Dec 2026, 10:16 AM".
export const dayText = (value: string | null | undefined) =>
  value ? new Date(`${String(value).slice(0, 10)}T00:00:00`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "";

export const dateTimeText = (iso: string | null | undefined) => {
  if (!iso) return "";
  const d = new Date(iso);
  const day = d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
  return `${day}, ${d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}`;
};
