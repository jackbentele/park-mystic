import { dayOfMoment, moment, weekdayOf, MINUTES_PER_DAY } from './calendar.ts';
import type { Stay } from './sweeps.ts';

// WeHo residential permit restrictions, as written in the city's permit layer:
//   "Everyday 7pm-7am"
//   "2hr Mon-Sat 7am-7pm; Mon-Sat 7pm-7am; Sun 24 Hours"
//   "Mon-Fri 4pm-7am; Sat-Sun 24 Hours"
// A plain segment is permit-only. A "2hr" segment allows 2 hours without a permit.
// Holders of the district's permit are exempt from both. Permit rules are
// enforced on holidays, so holidays play no part here.

export interface PermitWindow {
  weekdays: number[];
  start: number;
  /** May exceed 1440 for windows that run past midnight ("7pm-7am"). */
  end: number;
  /** null = permit only; otherwise the time limit for everyone else, in minutes. */
  limit: number | null;
}

export interface PermitZone {
  /** "8R", or several districts sharing a block: "7R/8R". */
  district: string;
  hours: string;
}

export type PermitVerdict =
  | { kind: 'allowed'; reason: string }
  | { kind: 'blocked'; reason: string }
  | { kind: 'unknown'; reason: string };

const DAY_SETS: Record<string, number[]> = {
  everyday: [0, 1, 2, 3, 4, 5, 6],
  'mon-sun': [0, 1, 2, 3, 4, 5, 6],
  'mon-sat': [1, 2, 3, 4, 5, 6],
  'mon-fri': [1, 2, 3, 4, 5],
  'm-f': [1, 2, 3, 4, 5],
  'sat-sun': [0, 6],
  sat: [6],
  sun: [0],
};

/** Returns null when any part of the text can't be read with certainty. */
export function parsePermitHours(text: string): PermitWindow[] | null {
  const segments = text.split(';').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (segments.length === 0) return null;
  const out: PermitWindow[] = [];
  for (const seg of segments) {
    const m = /^(?:(\d+)\s*hrs?\s+)?(?:(everyday|mon-sun|mon-sat|mon-fri|m-f|sat-sun|sat|sun)\s+)?(24 hours|\d{1,2}(?::\d{2})?(?:am|pm)\s*-\s*\d{1,2}(?::\d{2})?(?:am|pm))$/.exec(seg);
    if (!m) return null;
    const weekdays = DAY_SETS[m[2] ?? 'everyday']!;
    const limit = m[1] ? Number(m[1]) * 60 : null;
    if (m[3] === '24 hours') {
      out.push({ weekdays, start: 0, end: MINUTES_PER_DAY, limit });
      continue;
    }
    const [a, b] = m[3]!.split('-').map((x) => clock(x.trim()));
    if (a === undefined || b === undefined || a === null || b === null || a === b) return null;
    out.push({ weekdays, start: a, end: b > a ? b : b + MINUTES_PER_DAY, limit });
  }
  return out;
}

function clock(t: string): number | null {
  const m = /^(\d{1,2})(?::(\d{2}))?(am|pm)$/.exec(t);
  if (!m) return null;
  const h = Number(m[1]);
  if (h < 1 || h > 12) return null;
  return ((h % 12) + (m[3] === 'pm' ? 12 : 0)) * 60 + Number(m[2] ?? 0);
}

export function holdsPermit(zone: PermitZone, myPermit: string): boolean {
  if (!myPermit) return false;
  return zone.district.toUpperCase().split('/').map((d) => d.trim()).includes(myPermit.toUpperCase());
}

export function checkPermit(zone: PermitZone, myPermit: string, stay: Stay): PermitVerdict {
  if (holdsPermit(zone, myPermit)) {
    return { kind: 'allowed', reason: `Your ${myPermit} permit covers this block.` };
  }
  const windows = parsePermitHours(zone.hours);
  if (!windows) {
    return { kind: 'blocked', reason: `District ${zone.district} permit block. Posted hours unreadable: "${zone.hours || 'none listed'}".` };
  }
  for (let day = dayOfMoment(stay.start) - 1; day <= dayOfMoment(stay.end); day++) {
    for (const w of windows) {
      if (!w.weekdays.includes(weekdayOf(day))) continue;
      const overlap = Math.min(stay.end, moment(day, w.end)) - Math.max(stay.start, moment(day, w.start));
      if (overlap <= 0) continue;
      if (w.limit === null || overlap > w.limit) {
        return { kind: 'blocked', reason: `District ${zone.district} permit only: ${zone.hours}.` };
      }
    }
  }
  return { kind: 'allowed', reason: `District ${zone.district} permit hours (${zone.hours}) don't overlap your stay.` };
}
