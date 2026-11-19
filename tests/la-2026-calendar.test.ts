import { describe, expect, it } from 'vitest';
import calendarFixture from './fixtures/la-2026-calendar.json' with { type: 'json' };
import laConfig from '../config/holidays.la.json' with { type: 'json' };
import { isoDate, parseIsoDate, weekdayOf } from '../src/engine/calendar.ts';
import { HolidayCalendar, type HolidayConfig } from '../src/engine/holidays.ts';
import { occursOn, type Rule } from '../src/engine/schedule.ts';

// The fixture was read from the colors of the official StreetsLA 2026 calendar
// (scripts/extract-la-calendar.py), so it checks our rules against the city's
// own picture, not against themselves.

const holidays = new HolidayCalendar(laConfig as HolidayConfig, 2026, 2026);
const days = calendarFixture.days as Record<string, 'weekend' | '1&3' | '2&4' | 'nonposted' | 'holiday'>;

function sweptBy(weeks: number[], day: number): boolean {
  const rule: Rule = { kind: 'nth', weekdays: [weekdayOf(day)], weeks };
  return occursOn(rule, day) && !holidays.get(day);
}

describe('LA 2026: every day matches the official calendar', () => {
  it('covers the whole year', () => {
    expect(Object.keys(days)).toHaveLength(365);
  });

  it('has exactly the holidays in config/holidays.la.json', () => {
    const fromPicture = Object.entries(days).filter(([, kind]) => kind === 'holiday').map(([d]) => d);
    const fromConfig = holidays.list(parseIsoDate('2026-01-01'), parseIsoDate('2026-12-31')).map((h) => isoDate(h.day));
    expect(fromConfig).toEqual(fromPicture);
    expect(holidays.list(parseIsoDate('2026-01-01'), parseIsoDate('2026-12-31')).every((h) => h.verified)).toBe(true);
  });

  for (const [date, kind] of Object.entries(days)) {
    const day = parseIsoDate(date);
    it(`${date} is ${kind}`, () => {
      const wd = weekdayOf(day);
      if (kind === 'weekend') {
        expect([0, 6]).toContain(wd);
        return;
      }
      expect(sweptBy([1, 3], day)).toBe(kind === '1&3');
      expect(sweptBy([2, 4], day)).toBe(kind === '2&4');
    });
  }
});
