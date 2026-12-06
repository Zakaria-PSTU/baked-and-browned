import { dhakaDate } from '../../shared/dhaka-time';

/** Dhaka has no daylight saving, so its offset is always +06:00. */
const OFFSET = '+06:00';

/** The instant of a Dhaka calendar date and `HH:MM` time, or null if either is not real. */
export function dhakaInstant(date: string, time: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    return null;
  }
  const at = new Date(`${date}T${time}:00${OFFSET}`);
  // 2026-02-31 parses to March: only a date that survives the round trip is real.
  return Number.isNaN(at.getTime()) || dhakaDate(at) !== date ? null : at;
}

/** Whole days from `from` to `to` (both `YYYY-MM-DD`), or null if either is not a real date. */
export function daysBetween(from: string, to: string): number | null {
  const a = dhakaInstant(from, '12:00');
  const b = dhakaInstant(to, '12:00');
  return a && b ? Math.round((b.getTime() - a.getTime()) / 86_400_000) : null;
}

/** The server's longest slot listing (SlotService.MAX_RANGE_DAYS). */
export const MAX_RANGE_DAYS = 62;
