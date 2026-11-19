import { nthInMonth, weekdayOf, WEEKDAY_SHORT, formatTimeRange } from './calendar.ts';

/**
 * When a curb is swept, ignoring holidays.
 * - `nth`: LA biweekly routes. weeks [1, 3] = the 1st and 3rd occurrence of the
 *   weekday in the month. 5th occurrences are never swept.
 * - `weekly`: every occurrence of the listed weekdays (WeHo, downtown LA).
 */
export type Rule =
  | { kind: 'nth'; weekdays: number[]; weeks: number[] }
  | { kind: 'weekly'; weekdays: number[] };

/** Minutes after midnight, local time. `null` window = time unknown, treated as all day. */
export interface TimeWindow {
  start: number;
  end: number;
}

export interface Schedule {
  rule: Rule;
  window: TimeWindow | null;
  /** The city's own wording, shown to the user next to our reading of it. */
  text: string;
}

export function occursOn(rule: Rule, day: number): boolean {
  if (!rule.weekdays.includes(weekdayOf(day))) return false;
  return rule.kind === 'weekly' || rule.weeks.includes(nthInMonth(day));
}

const ORDINAL = ['', '1st', '2nd', '3rd', '4th', '5th'];

export function describeRule(rule: Rule): string {
  const days = describeWeekdays(rule.weekdays);
  if (rule.kind === 'weekly') return rule.weekdays.length === 7 ? 'Daily' : `Every ${days}`;
  return `${rule.weeks.map((w) => ORDINAL[w]).join(' & ')} ${days} of the month`;
}

export function describeSchedule(s: Schedule): string {
  const when = s.window ? formatTimeRange(s.window.start, s.window.end) : 'time not posted';
  return `${describeRule(s.rule)}, ${when}`;
}

function describeWeekdays(weekdays: number[]): string {
  const sorted = [...weekdays].sort((a, b) => a - b);
  const contiguous = sorted.length > 2 && sorted.every((d, i) => i === 0 || d === sorted[i - 1]! + 1);
  if (contiguous) return `${WEEKDAY_SHORT[sorted[0]!]}–${WEEKDAY_SHORT[sorted[sorted.length - 1]!]}`;
  return sorted.map((d) => WEEKDAY_SHORT[d]).join(' & ');
}

/**
 * Reads the posted-time strings both cities use:
 * "11 am - 2 pm", "12 pm - 2:30 pm", "8am-10am", "10am-12-pm", "9:30am-11am", "8 a.m.".
 * Returns null for anything it can't read with certainty ("As Available").
 */
export function parseTimeWindow(text: string): TimeWindow | null {
  const t = text
    .toLowerCase()
    .replace(/\./g, '')
    .replace(/[–—]/g, '-')
    .replace(/\s+to\s+/g, '-')
    .replace(/(\d)\s*-\s*(am|pm)\b/g, '$1$2') // "12-pm" typo
    .replace(/\s+/g, ' ')
    .trim();
  const m = /^(\d{1,2})(?::(\d{2}))? ?(am|pm)? ?- ?(\d{1,2})(?::(\d{2}))? ?(am|pm)$/.exec(t);
  if (!m) return null;
  const end = toMinutes(Number(m[4]), Number(m[5] ?? 0), m[6] as 'am' | 'pm');
  let start: number | null;
  if (m[3]) {
    start = toMinutes(Number(m[1]), Number(m[2] ?? 0), m[3] as 'am' | 'pm');
  } else {
    // "9-11am": borrow the end's half of the day unless that puts start after end.
    start = toMinutes(Number(m[1]), Number(m[2] ?? 0), m[6] as 'am' | 'pm');
    if (start !== null && end !== null && start >= end) start = toMinutes(Number(m[1]), Number(m[2] ?? 0), 'am');
  }
  if (start === null || end === null || end <= start) return null;
  return { start, end };
}

/** Separate start/end fields, e.g. WeHo's lookup layer ("10 a.m.", "12 p.m."). */
export function parseTimePair(start: string, end: string): TimeWindow | null {
  return parseTimeWindow(`${start}-${end}`);
}

function toMinutes(h: number, min: number, half: 'am' | 'pm'): number | null {
  if (h < 1 || h > 12 || min < 0 || min > 59) return null;
  return ((h % 12) + (half === 'pm' ? 12 : 0)) * 60 + min;
}
