// Is a place open at a given moment? Deterministic; uses the user's time zone, not the server's.
import OpeningHours from 'opening_hours';

export type OpenStatus = 'open' | 'closed' | 'unknown';

/**
 * The opening_hours library reads the *local* fields of a Date (hour, weekday...).
 * So we build a Date whose local fields equal the wall-clock time in the user's time zone.
 */
function wallClockDate(instant: Date, timeZone: string): Date {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric',
      hourCycle: 'h23',
    })
      .formatToParts(instant)
      .map((p) => [p.type, p.value]),
  );
  return new Date(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
}

/** Returns 'unknown' when hours are missing or unreadable: we never guess. */
export function openStatusAt(spec: string | null, instant: Date, timeZone: string): OpenStatus {
  if (!spec) return 'unknown';
  try {
    const oh = new OpeningHours(spec, null, { mode: 0, warnings_severity: 0 } as any);
    const state = oh.getState(wallClockDate(instant, timeZone));
    if (oh.getUnknown(wallClockDate(instant, timeZone))) return 'unknown';
    return state ? 'open' : 'closed';
  } catch {
    return 'unknown';
  }
}

/** Formats a time like "4:03 PM" in the user's time zone. */
export function formatTime(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(instant);
}
