// Time helpers for the planner. All deadline maths happens here, never in the AI.

/**
 * Finds how far a time zone is from UTC at a given moment.
 * @param instant - The moment to check (the offset changes with daylight saving time).
 * @param timeZone - The user's time zone, e.g. "America/St_Johns".
 * @returns Minutes ahead of UTC; negative when behind (St. John's in winter: -210, i.e. UTC-3:30).
 */
export function timeZoneOffsetMinutes(instant: Date, timeZone: string): number {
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
  // The wall-clock time in that zone, read as if it were UTC, minus the real moment = the offset
  const wallClockAsUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return Math.round((wallClockAsUtc - instant.getTime()) / 60_000);
}

/**
 * Converts a local clock time like "16:30" (today, in the user's time zone) into an exact moment.
 * @param hhmm - 24-hour time from the model, already validated as "HH:MM".
 * @param now - The current moment; decides which day "today" is.
 * @param timeZone - The user's time zone, e.g. "America/St_Johns".
 * @returns The exact Date for that clock time today. If it has already passed, it is still today (the planner reports it).
 */
export function clockTimeToday(hhmm: string, now: Date, timeZone: string): Date {
  const [hours, minutes] = hhmm.split(':').map(Number);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(now).map((part) => [part.type, part.value]),
  );
  const wallClockAsUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, hours, minutes);
  const estimate = wallClockAsUtc - timeZoneOffsetMinutes(now, timeZone) * 60_000;
  return new Date(wallClockAsUtc - timeZoneOffsetMinutes(new Date(estimate), timeZone) * 60_000);
}
