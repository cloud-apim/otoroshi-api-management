// The reports in a time zone: the wall clock of an instant, the instant of a wall-clock time — summer time
// included —, and the periods of a report read in its zone.

import { describe, test, expect } from 'bun:test';
import { isUtc, normalizeTimezone, offsetAt, partsOf, wallClock, wholeHours, zoned } from '../server/domain/timezone.js';
import { before, period, reportRange } from '../server/domain/reports.js';

const iso = (d) => d.toISOString();

describe('a time zone', () => {
  test('the instant of a wall-clock time, and back — summer time and winter time', () => {
    expect(iso(zoned('Europe/Paris', 2026, 10, 1))).toBe('2026-10-31T23:00:00.000Z');
    expect(iso(zoned('Europe/Paris', 2026, 6, 1))).toBe('2026-06-30T22:00:00.000Z');
    expect(iso(zoned('America/New_York', 2026, 0, 1))).toBe('2026-01-01T05:00:00.000Z');
    expect(iso(zoned('UTC', 2026, 12, 1))).toBe('2027-01-01T00:00:00.000Z');
    expect(partsOf('Europe/Paris', '2026-10-31T23:30:00Z')).toMatchObject({ y: 2026, m: 10, d: 1, h: 0, min: 30, weekday: 0 });
    expect(offsetAt('Asia/Kolkata', Date.UTC(2026, 0, 1))).toBe(5.5 * 3600e3);
    expect(wallClock('Europe/Paris', '2026-10-31T23:00:00Z')).toBe('2026-11-01 00:00');
  });

  test('whole hours from UTC, or not; UTC all year', () => {
    expect([isUtc('UTC'), isUtc('Etc/UTC'), isUtc('Europe/London'), isUtc(null)]).toEqual([true, true, false, true]);
    expect([wholeHours('Europe/Paris'), wholeHours('Asia/Kolkata')]).toEqual([true, false]);
  });

  test('a zone is an IANA name', () => {
    expect(normalizeTimezone('Europe/Paris')).toBe('Europe/Paris');
    expect(normalizeTimezone('')).toBeNull();
    expect(() => normalizeTimezone('Mars/Olympus')).toThrow('is not a time zone');
  });
});

describe('the periods of a report, in its time zone', () => {
  const now = new Date('2026-12-01T00:30:00Z'); // still the 30th of November in New York, already December in Paris

  test('a named period is the month, the quarter, the year of the zone', () => {
    expect(period('last-month', now, 'Europe/Paris')).toEqual({ from: new Date('2026-10-31T23:00:00Z'), to: new Date('2026-11-30T23:00:00Z') });
    expect(period('this-month', now, 'America/New_York')).toEqual({ from: new Date('2026-11-01T04:00:00Z'), to: new Date('2026-12-01T05:00:00Z') });
    expect(period('last-month', now)).toEqual({ from: new Date('2026-11-01T00:00:00Z'), to: new Date('2026-12-01T00:00:00Z') });
    expect(period('last-30-days', now, 'Europe/Paris')).toEqual({ from: new Date('2026-11-01T23:00:00Z'), to: new Date('2026-12-01T23:00:00Z') });
  });

  test('dates given are whole days of the zone', () => {
    expect(reportRange({ from: '2026-11-01', to: '2026-11-30' }, now, 'Europe/Paris')).toEqual({ from: new Date('2026-10-31T23:00:00Z'), to: new Date('2026-11-30T23:00:00Z') });
    expect(reportRange({ from: '2026-11-01', to: '2026-11-30' })).toEqual({ from: new Date('2026-11-01T00:00:00Z'), to: new Date('2026-12-01T00:00:00Z') });
  });

  test('the period before: the month before, in the zone — summer time crossed', () => {
    const nov = period('last-month', now, 'Europe/Paris');
    expect(before(nov, 'Europe/Paris')).toEqual({ from: new Date('2026-09-30T22:00:00Z'), to: new Date('2026-10-31T23:00:00Z') });
    const days = { from: new Date('2026-11-10T00:00:00Z'), to: new Date('2026-11-13T00:00:00Z') };
    expect(before(days, 'Europe/Paris')).toEqual({ from: new Date('2026-11-07T00:00:00Z'), to: days.from });
  });
});
