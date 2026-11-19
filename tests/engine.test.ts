import { describe, expect, it } from 'vitest';
import laConfig from '../config/holidays.la.json' with { type: 'json' };
import { formatTimeRange, laNow, moment, parseIsoDate } from '../src/engine/calendar.ts';
import { HolidayCalendar, type HolidayConfig } from '../src/engine/holidays.ts';
import { checkPermit, parsePermitHours } from '../src/engine/permits.ts';
import { parseTimeWindow, type Schedule } from '../src/engine/schedule.ts';
import { checkSweeps } from '../src/engine/sweeps.ts';
import { judge, judgeSides, type Curb } from '../src/engine/verdict.ts';

const la = new HolidayCalendar(laConfig as HolidayConfig, 2026, 2027);
const at = (date: string, hhmm = '00:00') => {
  const [h, m] = hhmm.split(':').map(Number);
  return moment(parseIsoDate(date), h! * 60 + m!);
};

describe('posted time windows', () => {
  it.each([
    ['11 am - 2 pm', 660, 840],
    ['12 pm - 2:30 pm', 720, 870],
    ['7:30 am - 9:30 am', 450, 570],
    ['1 am - 4 am', 60, 240],
    ['8am-10am', 480, 600],
    ['10am-12-pm', 600, 720],
    ['9:30am-11am', 570, 660],
    ['12pm-2pm', 720, 840],
    ['9-11am', 540, 660],
  ])('%s', (text, start, end) => {
    expect(parseTimeWindow(text)).toEqual({ start, end });
  });

  it.each(['As Available', '', '10 a.m.-12 a.m.', '13pm-2pm'])('refuses %j', (text) => {
    expect(parseTimeWindow(text)).toBeNull();
  });

  it('formats ranges the way signs read', () => {
    expect(formatTimeRange(480, 600)).toBe('8–10 am');
    expect(formatTimeRange(600, 720)).toBe('10 am–12 pm');
    expect(formatTimeRange(720, 870)).toBe('12–2:30 pm');
  });
});

describe('LA time', () => {
  it('reads civil time in Los Angeles regardless of device zone', () => {
    // 2026-11-23 18:00 UTC is 10:00 PST
    expect(laNow(new Date(Date.UTC(2026, 10, 23, 18, 0)))).toBe(at('2026-11-23', '10:00'));
    // 2026-07-01 18:00 UTC is 11:00 PDT
    expect(laNow(new Date(Date.UTC(2026, 6, 1, 18, 0)))).toBe(at('2026-07-01', '11:00'));
  });
});

const evenMonday: Schedule = { rule: { kind: 'nth', weekdays: [1], weeks: [2, 4] }, window: { start: 720, end: 900 }, text: 'Monday 2 & 4, 12 pm - 3 pm' };

describe('sweeps during a stay', () => {
  it('a sweep earlier the same day does not count', () => {
    const r = checkSweeps([evenMonday], la, { start: at('2026-11-23', '15:00'), end: at('2026-11-29', '20:00') });
    expect(r.during).toHaveLength(0);
    expect(r.last?.start).toBe(at('2026-11-23', '12:00'));
    expect(r.next?.start).toBe(at('2026-12-14', '12:00'));
  });

  it('arriving partway through a sweep still counts', () => {
    const r = checkSweeps([evenMonday], la, { start: at('2026-11-23', '14:59'), end: at('2026-11-24', '09:00') });
    expect(r.during).toHaveLength(1);
  });

  it('a confirmed holiday cancels the sweep', () => {
    const thu: Schedule = { rule: { kind: 'nth', weekdays: [4], weeks: [2, 4] }, window: { start: 480, end: 600 }, text: '' };
    const r = checkSweeps([thu], la, { start: at('2026-11-22', '12:00'), end: at('2026-11-29', '12:00') });
    expect(r.during).toHaveLength(0);
    expect(r.skipped.map((e) => e.holiday?.name)).toEqual(['Thanksgiving']);
    expect(r.next?.start).toBe(at('2026-12-10', '08:00'));
  });

  it('an unverified holiday makes the answer "check", never "clear"', () => {
    // Mon Jan 18, 2027 is projected MLK Day, 3rd Monday: a 1&3 Monday route.
    const oddMonday: Schedule = { rule: { kind: 'nth', weekdays: [1], weeks: [1, 3] }, window: { start: 480, end: 600 }, text: '' };
    const curb: Curb = { id: 'x', city: 'la', label: 'x', schedules: [oddMonday], flags: [] };
    const v = judge(curb, { holidays: la, myPermit: '', stay: { start: at('2027-01-15', '18:00'), end: at('2027-01-20', '18:00') } });
    expect(v.status).toBe('check');
    expect(v.headline).toMatch(/Clear only if Mon Jan 18 is a holiday/);
  });

  it('unknown time windows count as all day', () => {
    const s: Schedule = { rule: { kind: 'nth', weekdays: [5], weeks: [1] }, window: null, text: 'As Available' };
    const r = checkSweeps([s], la, { start: at('2026-12-04', '22:00'), end: at('2026-12-05', '08:00') });
    expect(r.during).toHaveLength(1);
  });
});

describe('LA sides', () => {
  const stay = { start: at('2026-11-22', '12:00'), end: at('2026-11-29', '12:00') };
  const side = (weeks: number[], weekday: number): Curb => ({
    id: String(weekday), city: 'la', label: '', flags: [],
    schedules: [{ rule: { kind: 'nth', weekdays: [weekday], weeks }, window: { start: 480, end: 600 }, text: '' }],
  });
  const ctx = { holidays: la, myPermit: '', stay };

  it('clear only when both sides are clear', () => {
    expect(judgeSides([judge(side([1, 3], 1), ctx), judge(side([1, 3], 2), ctx)]).status).toBe('clear');
    expect(judgeSides([judge(side([2, 4], 1), ctx), judge(side([2, 4], 2), ctx)]).status).toBe('swept');
  });

  it('one side clear and one swept is "check"', () => {
    const r = judgeSides([judge(side([1, 3], 1), ctx), judge(side([2, 4], 2), ctx)]);
    expect(r.status).toBe('check');
    expect(r.headline).toMatch(/^One side is clear/);
  });
});

describe('WeHo permit hours', () => {
  it.each([
    ['Everyday 7pm-7am', [{ weekdays: [0, 1, 2, 3, 4, 5, 6], start: 1140, end: 1860, limit: null }]],
    ['24 Hours', [{ weekdays: [0, 1, 2, 3, 4, 5, 6], start: 0, end: 1440, limit: null }]],
    ['2hr Mon-Sat 7am-7pm; Mon-Sat 7pm-7am; Sun 24 Hours', [
      { weekdays: [1, 2, 3, 4, 5, 6], start: 420, end: 1140, limit: 120 },
      { weekdays: [1, 2, 3, 4, 5, 6], start: 1140, end: 1860, limit: null },
      { weekdays: [0], start: 0, end: 1440, limit: null },
    ]],
  ])('%s', (text, expected) => {
    expect(parsePermitHours(text)).toEqual(expected);
  });

  it.each(['', 'Mon-Fri 7pm-7am; 2hr'])('refuses %j', (text) => {
    expect(parsePermitHours(text)).toBeNull();
  });

  const night = { district: '5R', hours: 'Everyday 7pm-7am' };
  it('another district at night is blocked', () => {
    expect(checkPermit(night, '8R', { start: at('2026-11-23', '18:00'), end: at('2026-11-24', '10:00') }).kind).toBe('blocked');
  });
  it('another district during the day is fine', () => {
    expect(checkPermit(night, '8R', { start: at('2026-11-23', '09:00'), end: at('2026-11-23', '17:00') }).kind).toBe('allowed');
  });
  it('a shared 7R/8R block accepts an 8R permit', () => {
    expect(checkPermit({ district: '7R/8R', hours: '24 Hours' }, '8R', { start: at('2026-11-23', '09:00'), end: at('2026-11-30', '09:00') }).kind).toBe('allowed');
  });
  it('2-hour limit: 90 minutes ok, 3 hours blocked', () => {
    const z = { district: '1R', hours: '2hr Mon-Sat 7am-7pm; Everyday 7pm-7am' };
    expect(checkPermit(z, '8R', { start: at('2026-11-23', '10:00'), end: at('2026-11-23', '11:30') }).kind).toBe('allowed');
    expect(checkPermit(z, '8R', { start: at('2026-11-23', '10:00'), end: at('2026-11-23', '13:00') }).kind).toBe('blocked');
  });
  it('unreadable hours are blocked, not allowed', () => {
    expect(checkPermit({ district: '9R', hours: 'Mon-Fri 7pm-7am; 2hr' }, '8R', { start: at('2026-11-23', '10:00'), end: at('2026-11-23', '10:30') }).kind).toBe('blocked');
  });
});
