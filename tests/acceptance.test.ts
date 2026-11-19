import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import laConfig from '../config/holidays.la.json' with { type: 'json' };
import wehoConfig from '../config/holidays.weho.json' with { type: 'json' };
import { moment, parseIsoDate } from '../src/engine/calendar.ts';
import { HolidayCalendar, type HolidayConfig } from '../src/engine/holidays.ts';
import { judge, judgeSides, type Verdict } from '../src/engine/verdict.ts';
import { polygonRings, type LonLat } from '../src/sources/geo.ts';
import type { CurbCollection } from '../src/sources/model.ts';

// These run against the data the app actually ships (public/data/), so a city
// change that breaks a known answer fails the weekly refresh instead of
// reaching the phone.

const load = (name: string) => JSON.parse(readFileSync(new URL(`../public/data/${name}`, import.meta.url), 'utf8')) as CurbCollection;
const la = load('la.json');
const weho = load('weho.json');

// Sun Nov 22 to Sun Nov 29, 2026, whole days.
const stay = { start: moment(parseIsoDate('2026-11-22'), 0), end: moment(parseIsoDate('2026-11-29'), 1439) };

describe('LA acceptance: around 90046, Nov 22–29, 2026', () => {
  const holidays = new HolidayCalendar(laConfig as HolidayConfig, 2026, 2026);
  const box = { w: -118.375, e: -118.33, s: 34.07, n: 34.112 };
  const inBox = la.features.filter((f) => {
    const rings = polygonRings(f.geometry as { type: string; coordinates: unknown });
    return rings.some((r) => r.some(([x, y]: LonLat) => x >= box.w && x <= box.e && y >= box.s && y <= box.n));
  });
  // Sweeping answers per route, whole route (permit districts are checked separately below).
  const groups = new Map<string, Verdict[]>();
  for (const f of inBox) {
    const route = f.properties.group!.split('#')[0]!;
    const v = judge({ ...f.properties, laPpd: undefined }, { holidays, stay, myPermit: '' });
    groups.set(route, [...(groups.get(route) ?? []), v]);
  }

  it('parts of routes inside an LA permit district are never clear', () => {
    const inPpd = inBox.filter((f) => f.properties.laPpd);
    expect(inPpd.length).toBeGreaterThan(0);
    for (const f of inPpd) {
      const v = judge(f.properties, { holidays, stay, myPermit: '8R' });
      expect(['check', 'swept']).toContain(v.status);
      if (v.status === 'check') expect(v.reasons.join(' ')).toMatch(/PPD \d+/);
    }
  });

  it.each(['8P110', '8P111', '8P263', '8P323'])('%s is clear the whole stay', (route) => {
    expect(groups.has(route)).toBe(true);
    expect(judgeSides(groups.get(route)!).status).toBe('clear');
  });

  it.each(['8P104', '8P172', '8P177', '8P178', '8P264'])('%s is swept Mon Nov 23 and Tue Nov 24', (route) => {
    const sides = groups.get(route)!;
    expect(judgeSides(sides).status).toBe('swept');
    const days = sides.flatMap((v) => v.sweeps!.during.map((e) => e.start - (e.start % 1440)));
    expect(new Set(days)).toEqual(new Set([moment(parseIsoDate('2026-11-23')), moment(parseIsoDate('2026-11-24'))]));
  });

  it('clear routes report the next sweep after the stay', () => {
    const v = groups.get('8P110')!.find((x) => x.sweeps!.next)!;
    expect(v.headline).toMatch(/^Clear until (Mon Dec 7|Tue Dec 1)/);
  });
});

describe('WeHo acceptance: a District 8R permit holder, Nov 22–29, 2026', () => {
  const holidays = new HolidayCalendar(wehoConfig as HolidayConfig, 2026, 2026);
  const mine = weho.features.filter((f) => f.properties.permit && f.properties.permit.district.split('/').includes('8R'));
  const verdicts = mine.map((f) => ({ f, v: judge(f.properties, { holidays, stay, myPermit: '8R' }) }));

  it('finds the whole district', () => {
    expect(mine.length).toBeGreaterThanOrEqual(60);
  });

  it('only the three Thursday 12–2 pm sides stay clear (Thanksgiving is off, Friday is swept)', () => {
    const clear = verdicts.filter((x) => x.v.status === 'clear').map((x) => `${x.f.properties.label.split(',')[0]} ${x.f.properties.detail.split(' · ')[0]}`).sort();
    expect(clear).toEqual(['Fairfax Ave 1201–1299', 'Ogden Dr 1101–1299', 'Orange Grove Ave 1100–1298']);
  });

  it('every 8R side is open to an 8R permit', () => {
    expect(verdicts.filter((x) => x.v.status === 'blocked')).toEqual([]);
  });

  it('Friday after Thanksgiving is a sweep day in WeHo', () => {
    const friday = verdicts.filter((x) => x.v.sweeps?.during.some((e) => e.start >= moment(parseIsoDate('2026-11-27')) && e.start < moment(parseIsoDate('2026-11-28'))));
    expect(friday.length).toBeGreaterThanOrEqual(3);
  });

  it('a 5R block at night is blocked for an 8R holder', () => {
    const other = weho.features.find((f) => f.properties.permit?.district === '5R' && f.properties.permit.hours === 'Everyday 7pm-7am')!;
    expect(judge(other.properties, { holidays, stay, myPermit: '8R' }).status).toBe('blocked');
  });
});
