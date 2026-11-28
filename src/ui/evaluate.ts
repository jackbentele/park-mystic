import { formatTime, minutesOfMoment, dayOfMoment, weekdayOf, WEEKDAY_SHORT } from '../engine/calendar.ts';
import type { HolidayCalendar } from '../engine/holidays.ts';
import type { Stay, SweepCheck } from '../engine/sweeps.ts';
import { judge, judgeSides, type City, type Status, type Verdict } from '../engine/verdict.ts';
import { distanceToRings, insideRings, nearestOnLine, polygonRings, toXY, type LonLat, type XY } from '../sources/geo.ts';
import type { CurbCollection, CurbFeature, CurbProps } from '../sources/model.ts';

/** One thing the user can pick: an LA route area (both sides together) or one WeHo curb. */
export interface Item {
  key: string;
  city: City;
  label: string;
  detail: string;
  status: Status;
  headline: string;
  sides: { curb: CurbProps; verdict: Verdict }[];
  /** First sweep after the stay, across all sides: how long the spot stays good. */
  clearUntil: number | null;
  /** Short map label, e.g. "Tue 9am" for a swept curb, "5R" for another district. */
  tag: string;
  /** Planar geometry for distance checks. */
  shape: { kind: 'area'; rings: XY[][] } | { kind: 'line'; xy: XY[] };
}

export interface Evaluation {
  items: Map<string, Item>;
  stay: Stay;
}

export interface Data {
  la: CurbCollection;
  weho: CurbCollection;
}

export function evaluate(data: Data, cal: { la: HolidayCalendar; weho: HolidayCalendar }, stay: Stay, myPermit: string): Evaluation {
  const items = new Map<string, Item>();
  const memo = new Map<string, SweepCheck>();

  const laGroups = new Map<string, CurbFeature[]>();
  for (const f of data.la.features) {
    const g = f.properties.group ?? f.properties.id;
    laGroups.set(g, [...(laGroups.get(g) ?? []), f]);
  }
  for (const [key, sides] of laGroups) {
    const verdicts = sides.map((f) => ({ curb: f.properties, verdict: judge(f.properties, { holidays: cal.la, stay, myPermit, memo }) }));
    const { status, headline } = judgeSides(verdicts.map((v) => v.verdict));
    const first = sides[0]!.properties;
    items.set(key, {
      key, city: 'la',
      label: `Route ${first.group!.split('#')[0]}`,
      detail: first.detail,
      status, headline, sides: verdicts,
      clearUntil: earliestNext(verdicts.map((v) => v.verdict)),
      tag: tagFor(status, verdicts.map((v) => v.verdict)),
      shape: { kind: 'area', rings: sides.flatMap((f) => polygonRings(f.geometry).map((r) => r.map(toXY))) },
    });
  }

  for (const f of data.weho.features) {
    const verdict = judge(f.properties, { holidays: cal.weho, stay, myPermit, memo });
    items.set(f.properties.id, {
      key: f.properties.id, city: 'weho',
      label: f.properties.label,
      detail: f.properties.detail,
      status: verdict.status, headline: verdict.headline,
      sides: [{ curb: f.properties, verdict }],
      clearUntil: earliestNext([verdict]),
      tag: tagFor(verdict.status, [verdict], f.properties),
      shape: { kind: 'line', xy: (f.geometry.coordinates as LonLat[]).map(toXY) },
    });
  }
  return { items, stay };
}

function earliestNext(verdicts: Verdict[]): number | null {
  const starts = verdicts.map((v) => v.sweeps?.next?.start).filter((s): s is number => s !== undefined);
  return starts.length ? Math.min(...starts) : null;
}

function tagFor(status: Status, verdicts: Verdict[], curb?: CurbProps): string {
  if (status === 'blocked' && curb?.permit) return curb.permit.district;
  const during = verdicts.flatMap((v) => v.sweeps?.during ?? []).sort((a, b) => a.start - b.start)[0];
  if (status === 'swept' && during) {
    return `${WEEKDAY_SHORT[weekdayOf(dayOfMoment(during.start))]} ${formatTime(minutesOfMoment(during.start)).replace(' ', '')}`;
  }
  return '';
}

export function distanceTo(item: Item, p: LonLat): number {
  const xy = toXY(p);
  if (item.shape.kind === 'line') return nearestOnLine(xy, item.shape.xy).dist;
  return insideRings(xy, item.shape.rings) ? 0 : distanceToRings(xy, item.shape.rings);
}

/** A curb or route this close to the pin counts as "at your pin". */
export const HERE_M = 15;

export interface Nearby {
  counts: Record<Status, number>;
  /** What's at the pin itself, nearest first: at most two (e.g. both sides of a street). */
  here: { item: Item; dist: number }[];
  best: { item: Item; dist: number }[];
  fallback: { item: Item; dist: number }[];
}

/** What's within `radius` meters of the spot, best first: clear the longest, then closest. */
export function nearby(ev: Evaluation, spot: LonLat, radius: number): Nearby {
  const counts: Record<Status, number> = { clear: 0, swept: 0, check: 0, blocked: 0, nodata: 0 };
  const within: { item: Item; dist: number }[] = [];
  for (const item of ev.items.values()) {
    const d = distanceTo(item, spot);
    if (d > radius) continue;
    counts[item.status]++;
    within.push({ item, dist: d });
  }
  const best = dedupe(within
    .filter((x) => x.item.status === 'clear')
    .sort((a, b) => (b.item.clearUntil ?? Infinity) - (a.item.clearUntil ?? Infinity) || a.dist - b.dist));
  const fallback = dedupe(within.filter((x) => x.item.status === 'check').sort((a, b) => a.dist - b.dist));
  const here = dedupe(within.filter((x) => x.dist <= HERE_M).sort((a, b) => a.dist - b.dist)).slice(0, 2);
  return { counts, here, best, fallback };
}

/** A street side split into several curb pieces should be listed once, at its nearest piece. */
function dedupe(list: { item: Item; dist: number }[]): { item: Item; dist: number }[] {
  const seen = new Map<string, { item: Item; dist: number }>();
  for (const x of list) {
    const key = `${x.item.label}|${x.item.headline}`;
    const prev = seen.get(key);
    if (!prev || x.dist < prev.dist) seen.set(key, x);
  }
  return list.filter((x) => seen.get(`${x.item.label}|${x.item.headline}`) === x);
}

export function stayLength(stay: Stay): string {
  const totalHours = Math.round((stay.end - stay.start) / 60);
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  if (days === 0) return totalHours === 0 ? `${Math.max(1, stay.end - stay.start)} min` : `${hours} hr`;
  return hours ? `${days} day${days > 1 ? 's' : ''}, ${hours} hr` : `${days} day${days > 1 ? 's' : ''}`;
}
