// Existing curricular service domains, shared by browser contracts and server validation.
export const CLUB_CATEGORIES = ['arts', 'sports', 'robotics', 'science', 'literature'] as const;
export const COMPETITION_LEVELS = ['intraschool', 'interschool', 'district', 'state', 'national', 'international'] as const;
export const COMPETITION_STATUSES = ['upcoming', 'ongoing', 'completed', 'cancelled'] as const;
export const ATTENDANCE_STATUSES = ['present', 'absent', 'late', 'excused'] as const;
export const REGISTRATION_STATUSES = ['registered', 'confirmed', 'withdrawn', 'disqualified'] as const;
