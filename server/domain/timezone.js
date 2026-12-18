// Time zones, by their IANA name (Europe/Paris, America/New_York), with what the runtime knows of them (Intl): the
// wall-clock parts of an instant in a zone, and the instant of a wall-clock time — summer time included. No
// dependency: the reports read their months, weeks and days in the zone of their workspace.

import { badRequest } from '../http/router.js';

export const UTC = 'UTC';
const formats = new Map();

function format(tz) {
  if (!formats.has(tz))
    formats.set(tz, new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' }));
  return formats.get(tz);
}

export function validTimezone(tz) {
  if (typeof tz !== 'string' || !tz.trim()) return false;
  try {
    format(tz);
    return true;
  } catch {
    return false;
  }
}

// a zone given: its canonical name; none, null
export function normalizeTimezone(v, what = 'timezone') {
  if (v === undefined || v === null || v === '') return null;
  const tz = String(v).trim();
  if (!validTimezone(tz)) throw badRequest(`${what}: ${tz} is not a time zone — an IANA name, Europe/Paris, America/New_York, UTC`);
  return new Intl.DateTimeFormat('en-US', { timeZone: tz }).resolvedOptions().timeZone;
}

const WEEKDAYS = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 0 };

// the wall-clock parts of an instant in a zone: its year, its month (0–11), its day, its hour…, its weekday (0: Sunday)
export function partsOf(tz, instant) {
  const p = Object.fromEntries(format(tz).formatToParts(new Date(instant)).filter((x) => x.type !== 'literal').map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month - 1, d: +p.day, h: +p.hour, min: +p.minute, s: +p.second, weekday: WEEKDAYS[p.weekday] };
}

// how far a zone is ahead of UTC at an instant, in milliseconds
export function offsetAt(tz, instant) {
  const t = Math.floor(new Date(instant).getTime() / 1000) * 1000;
  const p = partsOf(tz, t);
  return Date.UTC(p.y, p.m, p.d, p.h, p.min, p.s) - t;
}

// the instant of a wall-clock time in a zone (months and days out of range roll over, as Date.UTC does); a time
// skipped by a change of the clocks is read after it
export function zoned(tz, y, m, d = 1, h = 0) {
  const wall = Date.UTC(y, m, d, h);
  let t = wall - offsetAt(tz, wall);
  t = wall - offsetAt(tz, t);
  return new Date(t);
}

// whether a zone is UTC all year long
export const isUtc = (tz) => !tz || offsetAt(tz, Date.UTC(2026, 0, 15)) === 0 && offsetAt(tz, Date.UTC(2026, 6, 15)) === 0;

// whether its offsets are whole hours — the hourly rollups then fall within its days
export const wholeHours = (tz) => [Date.UTC(2026, 0, 15), Date.UTC(2026, 6, 15)].every((t) => offsetAt(tz, t) % 3600e3 === 0);

// an instant as its wall clock reads it: 2026-11-01 00:00
export function wallClock(tz, instant) {
  const p = partsOf(tz, instant);
  const two = (n) => String(n).padStart(2, '0');
  return `${p.y}-${two(p.m + 1)}-${two(p.d)} ${two(p.h)}:${two(p.min)}`;
}
