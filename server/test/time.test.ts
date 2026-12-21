// Deadline time maths. The clockTimeToday tests fail until it is implemented.
import { describe, expect, it } from 'vitest';
import { clockTimeToday, timeZoneOffsetMinutes } from '../src/planning/time.js';

const stJohns = 'America/St_Johns';
const toronto = 'America/Toronto';

describe('timeZoneOffsetMinutes (provided helper)', () => {
  it('St. John\'s is UTC-3:30 in winter and UTC-2:30 in summer', () => {
    expect(timeZoneOffsetMinutes(new Date('2026-12-20T18:45:00Z'), stJohns)).toBe(-210);
    expect(timeZoneOffsetMinutes(new Date('2026-07-15T18:00:00Z'), stJohns)).toBe(-150);
  });
});

describe('clockTimeToday (yours)', () => {
  it('"16:30" in St. John\'s at 3:15 PM is 20:00 UTC', () => {
    const now = new Date('2026-12-20T18:45:00Z'); // 3:15 PM in St. John's
    expect(clockTimeToday('16:30', now, stJohns).toISOString()).toBe('2026-12-20T20:00:00.000Z');
  });

  it('the same clock time is a different moment in another time zone', () => {
    const now = new Date('2026-12-20T18:45:00Z'); // 1:45 PM in Toronto (UTC-5)
    expect(clockTimeToday('16:30', now, toronto).toISOString()).toBe('2026-12-20T21:30:00.000Z');
  });

  it('uses the LOCAL date, even when the UTC date has already changed', () => {
    // 02:00 UTC on Dec 21 is still 10:30 PM on Dec 20 in St. John's
    const now = new Date('2026-12-21T02:00:00Z');
    expect(clockTimeToday('23:00', now, stJohns).toISOString()).toBe('2026-12-21T02:30:00.000Z');
  });

  it('handles daylight saving time (summer offset)', () => {
    const now = new Date('2026-07-15T18:00:00Z'); // 3:30 PM in St. John's (UTC-2:30)
    expect(clockTimeToday('16:30', now, stJohns).toISOString()).toBe('2026-07-15T19:00:00.000Z');
  });

  it('keeps a time that already passed on today, instead of guessing tomorrow', () => {
    const now = new Date('2026-12-20T18:45:00Z'); // 3:15 PM
    const result = clockTimeToday('09:00', now, stJohns);
    expect(result.toISOString()).toBe('2026-12-20T12:30:00.000Z');
    expect(result.getTime()).toBeLessThan(now.getTime());
  });
});
