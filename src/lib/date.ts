// Shared date helpers.

// Day-of-week (0=Mon .. 6=Sun) from a Date. Normalizes JS's Sunday-first
// getDay() (0=Sun) to the Monday-first convention used by the trip engine and
// opening-hours parsing (DayHours.day).
export function dateToDow(d: Date): number {
  const js = d.getDay(); // 0=Sun
  return js === 0 ? 6 : js - 1;
}

export function dateToDowOffset(base: Date, dayOffset: number): number {
  const date = new Date(base);
  date.setDate(date.getDate() + dayOffset);
  return dateToDow(date);
}

// Format a user-picked calendar date without converting it to UTC. Using
// `toISOString().slice(0, 10)` shifts dates back one day in time zones such as
// Japan because the picker returns local midnight.
export function localDateKey(d: Date): string {
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-');
}

// Calendar-day difference that is not affected by daylight-saving 23/25-hour
// days in the device time zone.
export function calendarDayDiff(date: Date, base: Date): number {
  const dateUtc = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const baseUtc = Date.UTC(base.getFullYear(), base.getMonth(), base.getDate());
  return Math.round((dateUtc - baseUtc) / 86_400_000);
}
