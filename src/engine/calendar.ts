// Civil-time arithmetic for Los Angeles schedules.
//
// Every schedule in this app is posted in local LA time ("Tue 8–10 am"), so the
// engine never touches UTC instants or DST. A calendar day is an integer day
// number (days since 1970-01-01) and a moment is day * 1440 + minutes.

export const MINUTES_PER_DAY = 1440;

export const SUNDAY = 0;
export const MONDAY = 1;
export const TUESDAY = 2;
export const WEDNESDAY = 3;
export const THURSDAY = 4;
export const FRIDAY = 5;
export const SATURDAY = 6;

export const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
export const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export function dayFromYMD(year: number, month: number, day: number): number {
  return Math.round(Date.UTC(year, month - 1, day) / 86_400_000);
}

export function ymd(day: number): { year: number; month: number; day: number } {
  const d = new Date(day * 86_400_000);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

export function weekdayOf(day: number): number {
  return (((day + 4) % 7) + 7) % 7; // 1970-01-01 was a Thursday
}

/** 1 for the first occurrence of this weekday in its month, 5 for the fifth. */
export function nthInMonth(day: number): number {
  return Math.floor((ymd(day).day - 1) / 7) + 1;
}

export function nthWeekdayOfMonth(year: number, month: number, weekday: number, n: number): number {
  const first = dayFromYMD(year, month, 1);
  const offset = (weekday - weekdayOf(first) + 7) % 7;
  return first + offset + 7 * (n - 1);
}

export function lastWeekdayOfMonth(year: number, month: number, weekday: number): number {
  const last = dayFromYMD(year, month + 1, 0);
  return last - ((weekdayOf(last) - weekday + 7) % 7);
}

export function isoDate(day: number): string {
  const { year, month, day: d } = ymd(day);
  return `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function parseIsoDate(text: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) throw new Error(`Not an ISO date: ${text}`);
  const [year, month, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const day = dayFromYMD(year, month, d);
  if (ymd(day).month !== month) throw new Error(`Invalid date: ${text}`);
  return day;
}

export function moment(day: number, minutes = 0): number {
  return day * MINUTES_PER_DAY + minutes;
}

export function dayOfMoment(m: number): number {
  return Math.floor(m / MINUTES_PER_DAY);
}

export function minutesOfMoment(m: number): number {
  return m - dayOfMoment(m) * MINUTES_PER_DAY;
}

/** Current civil time in Los Angeles, whatever the device's own time zone is. */
export function laNow(now: Date = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return moment(dayFromYMD(get('year'), get('month'), get('day')), get('hour') * 60 + get('minute'));
}

export function formatTime(minutes: number): string {
  const h = Math.floor(minutes / 60) % 24;
  const m = minutes % 60;
  const suffix = h < 12 ? 'am' : 'pm';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? `${h12} ${suffix}` : `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

export function formatTimeRange(start: number, end: number): string {
  const s = formatTime(start);
  const e = formatTime(end % MINUTES_PER_DAY);
  // "8–10 am" rather than "8 am–10 am" when both share a half of the day.
  const sameHalf = (start < 720) === (end % MINUTES_PER_DAY < 720) && end % MINUTES_PER_DAY !== 0;
  return sameHalf ? `${s.replace(/ (am|pm)$/, '')}–${e}` : `${s}–${e}`;
}

/** "Mon Nov 23" */
export function formatDay(day: number): string {
  const { month, day: d } = ymd(day);
  return `${WEEKDAY_SHORT[weekdayOf(day)]} ${MONTH_SHORT[month - 1]} ${d}`;
}

/** "Mon Nov 23, 10 am" */
export function formatMoment(m: number): string {
  return `${formatDay(dayOfMoment(m))}, ${formatTime(minutesOfMoment(m))}`;
}
