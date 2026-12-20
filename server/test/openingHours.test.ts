import { describe, expect, it } from 'vitest';
import { formatTime, openStatusAt } from '../src/planning/openingHours.js';

const tz = 'America/St_Johns';
const sunday345pm = new Date('2026-12-20T19:15:00Z'); // 3:45 PM NST

describe('opening hours', () => {
  it('reads open and closed in the user time zone', () => {
    expect(openStatusAt('24/7', sunday345pm, tz)).toBe('open');
    expect(openStatusAt('Mo-Su 07:00-15:00', sunday345pm, tz)).toBe('closed');
    expect(openStatusAt('Mo-Sa 09:00-18:00', sunday345pm, tz)).toBe('closed'); // Sunday
    expect(openStatusAt('Su 08:30-22:00, Mo-Sa 06:30-22:30', sunday345pm, tz)).toBe('open');
  });

  it('returns unknown instead of guessing when hours are missing or unreadable', () => {
    expect(openStatusAt(null, sunday345pm, tz)).toBe('unknown');
    expect(openStatusAt('garbage!!', sunday345pm, tz)).toBe('unknown');
  });

  it('formats times like Google Maps', () => {
    expect(formatTime(sunday345pm, tz)).toBe('3:45 PM');
  });
});
