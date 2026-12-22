import { COMPETITION_STATUSES } from './curricular';

export const COMPETITION_DATE_MIN = '2000-01-01';
export const COMPETITION_DATE_MAX = '2100-12-31';

// Use the school's India calendar date in both the browser and the API.
export function competitionToday(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const part = (type: string) => parts.find(value => value.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function validateCompetitionSchedule(date: unknown, status: unknown, today = competitionToday()): string | null {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return 'Enter a valid competition date';
  }
  if (date < COMPETITION_DATE_MIN || date > COMPETITION_DATE_MAX) {
    return 'Competition year must be between 2000 and 2100';
  }
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    return 'Enter a valid competition date';
  }
  if (!COMPETITION_STATUSES.some(value => value === status)) return 'Select a valid competition status';
  if (date < today && (status === 'upcoming' || status === 'ongoing')) {
    return 'A past competition must be Completed or Cancelled';
  }
  if (date > today && (status === 'ongoing' || status === 'completed')) {
    return 'A future competition must be Upcoming or Cancelled';
  }
  return null;
}
