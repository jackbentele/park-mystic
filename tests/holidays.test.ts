import { describe, expect, it } from 'vitest';
import laConfig from '../config/holidays.la.json' with { type: 'json' };
import wehoConfig from '../config/holidays.weho.json' with { type: 'json' };
import { isoDate, parseIsoDate } from '../src/engine/calendar.ts';
import { HolidayCalendar, projectYear, type HolidayConfig } from '../src/engine/holidays.ts';

const la = laConfig as HolidayConfig;
const weho = wehoConfig as HolidayConfig;

const dates = (config: HolidayConfig, year: number) =>
  projectYear(config, year).map((h) => isoDate(h.day)).filter((d) => d.startsWith(String(year))).sort();

describe('holiday rules reproduce the verified lists', () => {
  it('LA 2026 rules match the StreetsLA calendar', () => {
    expect(dates(la, 2026)).toEqual(la.verified['2026']!.dates.map((d) => d.date).sort());
  });

  it('WeHo 2026 rules match the city table, including Sat Jul 4 and its Fri observance', () => {
    expect(dates(weho, 2026)).toEqual(weho.verified['2026']!.dates.map((d) => d.date).sort());
  });
});

describe('2027 projections', () => {
  it('LA 2027 (unverified until the 2027 calendar is posted)', () => {
    expect(dates(la, 2027)).toEqual([
      '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-29', '2027-05-31', '2027-06-18',
      '2027-07-05', '2027-09-06', '2027-10-11', '2027-11-11', '2027-11-25', '2027-11-26', '2027-12-24',
    ]);
  });

  it('WeHo keeps Thanksgiving Friday as a sweep day and moves Mar 31 never', () => {
    const d = dates(weho, 2027);
    expect(d).toContain('2027-03-31');
    expect(d).toContain('2027-11-25');
    expect(d).not.toContain('2027-11-26');
  });

  it("New Year's Day 2028 falls on a Saturday and is observed Fri Dec 31, 2027", () => {
    const cal = new HolidayCalendar(weho, 2027, 2027);
    const h = cal.get(parseIsoDate('2027-12-31'));
    expect(h?.name).toBe("New Year's Day (observed)");
    expect(h?.verified).toBe(false);
  });

  it('projected dates are never marked verified', () => {
    const cal = new HolidayCalendar(la, 2026, 2027);
    const in2027 = cal.list(parseIsoDate('2027-01-01'), parseIsoDate('2027-12-31'));
    // 13 of its own plus New Year's Day 2028, observed Fri Dec 31, 2027.
    expect(in2027.length).toBe(14);
    expect(isoDate(in2027.at(-1)!.day)).toBe('2027-12-31');
    expect(in2027.every((h) => !h.verified)).toBe(true);
  });

  it('a verified year ignores projections that land in it', () => {
    // 2027-01-01 projected from 2027 must not leak into verified 2026, and vice versa.
    const cal = new HolidayCalendar(la, 2026, 2027);
    expect(cal.list(parseIsoDate('2026-01-01'), parseIsoDate('2026-12-31')).every((h) => h.verified)).toBe(true);
  });
});
