import { parseTimeWindow, type Rule, type Schedule } from '../engine/schedule.ts';
import type { PermitZone } from '../engine/permits.ts';
import {
  bboxOf, boxesTouch, compassSide, distanceToRings, insideRings, lineCoords, meanDistance, nearestOnLine,
  polygonRings, samples, sideOf, toXY, type Box, type LonLat, type XY,
} from './geo.ts';
import type { CurbFeature } from './model.ts';

// West Hollywood street sweeping (gis.weho.org, DPW/Street_Sweeping).
// Each line is one curb, drawn on its side of the street. The lines were
// traced from the city's 2008 CAD maps; the layers carry no edit dates.
// Three other city layers fill in what the sweeping lines lack:
//   permit hours  (Parking/ParkingPermit_EnforcementHrs): district + hours per block side, same curb geometry
//   lookup areas  (OnlineLookups/3): an independent day/time per block, used as a cross-check
//   centerlines   (OnlineLookups/2): street names and address ranges

export const WEHO_GIS = 'https://gis.weho.org/arcgis/rest/services';
export const WEHO_SWEEPING = `${WEHO_GIS}/DPW/Street_Sweeping/MapServer`;
export const WEHO_PERMITS = `${WEHO_GIS}/Parking/ParkingPermit_EnforcementHrs/MapServer/0`;
export const WEHO_LOOKUP = `${WEHO_GIS}/OnlineLookups/MapServer/3`;
export const WEHO_CENTERLINES = `${WEHO_GIS}/OnlineLookups/MapServer/2`;

type Geometry = { type: string; coordinates: unknown };
export interface RawFeature<P> { geometry: Geometry | null; properties: P }

export interface SweepProps { OBJECTID: number; Day: string; Schedule: string }
export interface PermitProps { Name: string; Enforcement_Hrs: string | null; PopupInfo: string | null }
export interface LookupProps { Day: string | null; StartTime: string | null; EndTime: string | null }
export interface CenterlineProps { FULLNAME: string | null; LFROMADD: string | null; LTOADD: string | null; RFROMADD: string | null; RTOADD: string | null }

const WEEKDAY: Record<string, number[]> = {
  Monday: [1], Tuesday: [2], Wednesday: [3], Thursday: [4], Friday: [5],
  'Monday-Friday': [1, 2, 3, 4, 5],
  // The lookup layer says "Tuesday and Thursday"; reading the range inclusively can only add sweep days.
  'Tuesday-Thursday': [2, 3, 4],
  // Assume 7 days until a sign says otherwise.
  Daily: [0, 1, 2, 3, 4, 5, 6],
};

export function wehoRule(day: string): Rule {
  const weekdays = WEEKDAY[day.trim()];
  if (!weekdays) throw new Error(`WeHo: unknown Day "${day}"`);
  return { kind: 'weekly', weekdays };
}

interface Line {
  id: string;
  xy: XY[];
  lonlat: LonLat[];
  box: Box;
  schedules: Schedule[];
  layer: number;
  flags: string[];
}

export interface WehoInputs {
  sweeping: { layer: number; features: RawFeature<SweepProps>[] }[];
  permits: RawFeature<PermitProps>[];
  lookup: RawFeature<LookupProps>[];
  centerlines: RawFeature<CenterlineProps>[];
}

export interface WehoResult {
  curbs: CurbFeature[];
  /** Counts and anomalies, printed by the refresh script and kept in meta.json. */
  report: string[];
}

export function normalizeWeho(input: WehoInputs): WehoResult {
  const report: string[] = [];
  const lines = mergeSameCurb(readSweepLines(input.sweeping, report), report);
  const permits = readPermits(input.permits);
  const lookup = readLookup(input.lookup);
  const centers = readCenterlines(input.centerlines);

  const usedPermits = new Set<number>();
  let disagreements = 0, parityMismatch = 0, unnamed = 0, looseMatches = 0;
  const curbs: CurbFeature[] = [];

  // Pass 1: permit blocks drawn on the same curb geometry (the common case, 0 m apart).
  const streets = lines.map((line) => matchCenterline(line, centers));
  const zonesFor = lines.map((line) => permits.filter((p) => boxesTouch(p.box, line.box) && sameCurb(line.xy, p.xy)));
  zonesFor.flat().forEach((z) => usedPermits.add(z.index));

  // Pass 2: permit blocks drawn a few meters off their curb. Same street, same odd/even side, parallel, within 25 m.
  for (const p of permits) {
    if (usedPermits.has(p.index)) continue;
    let best: { i: number; d: number } | null = null;
    lines.forEach((line, i) => {
      const st = streets[i];
      if (zonesFor[i]!.length > 0 || !st || st.name !== p.street) return;
      if (st.range && parity(st.range) !== parity(p.range)) return;
      if (!boxesTouch(bboxOf([p.xy], 25), line.box) || !parallel(p.xy, line.xy, samples(p.xy)[2]!)) return;
      const d = meanDistance(p.xy, line.xy);
      if (d < 25 && (!best || d < best.d)) best = { i, d };
    });
    if (best) {
      zonesFor[(best as { i: number }).i]!.push(p);
      usedPermits.add(p.index);
      looseMatches++;
    }
  }

  for (const [i, line] of lines.entries()) {
    const flags = [...line.flags];
    const street = streets[i];
    const zones = zonesFor[i]!;

    let permit: PermitZone | null = null;
    if (zones.length > 0) {
      const distinct = new Map(zones.map((z) => [`${z.zone.district}|${z.zone.hours}`, z.zone]));
      permit = [...distinct.values()][0]!;
      if (distinct.size > 1) flags.push('Permit rules change partway along this block. Check the signs.');
    }

    if (line.layer >= 1) {
      const verdict = crossCheck(line, lookup);
      if (verdict) { flags.push(verdict); disagreements++; }
    }

    const range = zones[0]?.range ?? street?.range ?? null;
    if (zones[0]?.range && street?.range && parity(zones[0].range) !== parity(street.range)) {
      parityMismatch++;
      flags.push("The city's permit and street layers put this block's addresses on different sides of the street.");
    }
    // The permit layer shares this curb's exact geometry, so its street name beats a nearby centerline's.
    const name = zones[0]?.street ?? street?.name ?? null;
    if (!name) unnamed++;
    const side = street?.side;
    curbs.push(feature(line, {
      label: name ? `${name}${side ? `, ${side} side` : ''}` : 'Unnamed street',
      detail: [range ? `${range.replace('-', '–')}` : '', permit ? `District ${permit.district}` : ''].filter(Boolean).join(' · '),
      ...(side ? { side } : {}),
      flags,
      permit,
    }));
  }

  // Permit blocks with no sweeping line: show them, with no schedule, so the gap is visible.
  for (const p of permits) {
    if (usedPermits.has(p.index)) continue;
    curbs.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: round(p.lonlat) },
      properties: {
        id: `weho:permit:${p.index}`, city: 'weho', label: p.street, detail: `${p.range.replace('-', '–')} · District ${p.zone.district}`,
        schedules: [], flags: ["WeHo's sweeping map has no line for this block side."], permit: p.zone,
      },
    });
  }

  report.push(
    `WeHo: ${curbs.length} curbs (${lines.length} swept, ${curbs.length - lines.length} permit-only blocks with no sweep line)`,
    `WeHo: ${disagreements} curbs where the lookup layer disagrees on the day`,
    `WeHo: ${parityMismatch} odd/even side conflicts between permit and street layers`,
    `WeHo: ${looseMatches} permit blocks matched by street name and side rather than exact geometry`,
    `WeHo: ${unnamed} curbs without a street name`,
  );
  return { curbs, report };
}

function readSweepLines(layers: WehoInputs['sweeping'], report: string[]): Line[] {
  const out: Line[] = [];
  for (const { layer, features } of layers) {
    for (const f of features) {
      if (!f.geometry) throw new Error(`WeHo layer ${layer}: feature ${f.properties.OBJECTID} has no geometry`);
      const parts = lineCoords(f.geometry);
      const rule = wehoRule(f.properties.Day);
      const window = parseTimeWindow(f.properties.Schedule);
      const flags: string[] = [];
      if (!window) {
        flags.push(`WeHo's posted time "${f.properties.Schedule}" can't be read, so the whole day counts.`);
        report.push(`WeHo layer ${layer} #${f.properties.OBJECTID}: unreadable Schedule "${f.properties.Schedule}"`);
      }
      const schedule: Schedule = { rule, window, text: `${f.properties.Day}, ${f.properties.Schedule}` };
      // Some lines wrap around a block (up Fairfax, across, down Hayworth). Split at corners so each piece is one curb.
      const pieces = parts.flatMap(splitAtCorners);
      pieces.forEach((lonlat, i) => {
        const xy = lonlat.map(toXY);
        out.push({ id: `weho:${layer}:${f.properties.OBJECTID}${pieces.length > 1 ? `:${i}` : ''}`, xy, lonlat, box: bboxOf([xy], 3), schedules: [schedule], layer, flags: [...flags] });
      });
    }
  }
  return out;
}

const CORNER_DEGREES = 50;
const MIN_PIECE_M = 12;

/** Splits a polyline wherever it turns more than 50°, folding corner stubs shorter than 12 m into a neighbor. */
export function splitAtCorners(lonlat: LonLat[]): LonLat[][] {
  const xy = lonlat.map(toXY);
  const heading = (i: number) => Math.atan2(xy[i + 1]![1] - xy[i]![1], xy[i + 1]![0] - xy[i]![0]);
  const pieces: number[][] = [[0]];
  for (let i = 1; i < xy.length; i++) {
    pieces.at(-1)!.push(i);
    if (i < xy.length - 1) {
      let turn = Math.abs(heading(i) - heading(i - 1)) * (180 / Math.PI);
      if (turn > 180) turn = 360 - turn;
      if (turn > CORNER_DEGREES) pieces.push([i]);
    }
  }
  const len = (idx: number[]) => idx.slice(1).reduce((s, k, j) => s + Math.hypot(xy[k]![0] - xy[idx[j]!]![0], xy[k]![1] - xy[idx[j]!]![1]), 0);
  const kept: number[][] = [];
  for (const p of pieces) {
    if (len(p) < MIN_PIECE_M && kept.length > 0) kept.at(-1)!.push(...p.slice(1));
    else if (len(p) < MIN_PIECE_M && kept.length === 0) kept.push(p);
    else if (kept.length === 1 && len(kept[0]!) < MIN_PIECE_M) kept[0] = [...kept[0]!, ...p.slice(1)];
    else kept.push(p);
  }
  return kept.map((idx) => idx.map((k) => lonlat[k]!));
}

/** Two lines describe the same curb when each runs within 2 m of the other. */
function sameCurb(a: XY[], b: XY[]): boolean {
  return meanDistance(a, b) < 2 || meanDistance(b, a) < 2;
}

function mergeSameCurb(lines: Line[], report: string[]): Line[] {
  const out: Line[] = [];
  for (const line of lines) {
    const twin = out.find((o) => boxesTouch(o.box, line.box) && meanDistance(o.xy, line.xy) < 2 && meanDistance(line.xy, o.xy) < 2);
    if (!twin) { out.push(line); continue; }
    twin.schedules.push(...line.schedules);
    twin.flags.push(...line.flags);
    const days = twin.schedules.map((s) => s.text.split(',')[0]).join(' and ');
    if (line.layer >= 1 && twin.layer >= 1) {
      twin.flags.push(`WeHo's map lists more than one sweep day for this curb (${days}). Both are counted.`);
    }
    report.push(`WeHo: merged ${line.id} into ${twin.id} (${days})`);
  }
  return out;
}

interface PermitBlock { index: number; xy: XY[]; lonlat: LonLat[]; box: Box; zone: PermitZone; range: string; street: string }

function readPermits(features: RawFeature<PermitProps>[]): PermitBlock[] {
  return features.map((f, index) => {
    if (!f.geometry) throw new Error(`WeHo permits: block ${f.properties.Name} has no geometry`);
    const lonlat = lineCoords(f.geometry)[0]!;
    const xy = lonlat.map(toXY);
    const popup = (f.properties.PopupInfo ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
    const district = /District:\s*([0-9R/]+)/i.exec(popup)?.[1];
    if (!district) throw new Error(`WeHo permits: no district in popup for ${f.properties.Name}`);
    const m = /^(\d+-\d+)\s+(.*)$/.exec(f.properties.Name.trim());
    if (!m) throw new Error(`WeHo permits: can't read block name "${f.properties.Name}"`);
    return {
      index, xy, lonlat, box: bboxOf([xy], 3),
      zone: { district: district.toUpperCase(), hours: (f.properties.Enforcement_Hrs ?? '').trim() },
      range: m[1]!, street: streetName(m[2]!),
    };
  });
}

interface LookupArea { day: string; rings: XY[][]; box: Box }

function readLookup(features: RawFeature<LookupProps>[]): LookupArea[] {
  return features.filter((f) => f.geometry && f.properties.Day).map((f) => {
    const rings = polygonRings(f.geometry!).map((r) => r.map(toXY));
    return { day: f.properties.Day!.toUpperCase(), rings, box: bboxOf(rings, 2) };
  });
}

/** Majority vote of 5 points along the curb against the lookup areas touching them. */
function crossCheck(line: Line, areas: LookupArea[]): string | null {
  const ours = line.schedules.flatMap((s) => s.rule.weekdays).map((d) => ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'][d]!);
  let agree = 0, disagree = 0;
  const theirs = new Set<string>();
  for (const p of samples(line.xy)) {
    const touching = areas.filter((a) => p[0] >= a.box.minX && p[0] <= a.box.maxX && p[1] >= a.box.minY && p[1] <= a.box.maxY
      && (insideRings(p, a.rings) || distanceToRings(p, a.rings) < 1.5));
    const known = touching.filter((a) => a.day !== 'UNKNOWN' && !a.day.startsWith('ALLEY'));
    if (known.length === 0) continue;
    if (known.some((a) => ours.some((d) => a.day.includes(d)))) agree++;
    else { disagree++; known.forEach((a) => theirs.add(a.day.toLowerCase())); }
  }
  if (disagree > agree) {
    return `WeHo's two maps disagree here: the sweeping map says ${ours.map(cap).join('/')}, the address lookup says ${[...theirs].map(cap).join(' or ')}.`;
  }
  return null;
}

interface Street { name: string; range: string | null; side: 'north' | 'south' | 'east' | 'west' | undefined }
interface Centerline { xy: XY[]; p: CenterlineProps }
interface StreetGroup { name: string; segments: Centerline[]; box: Box }

/** Centerlines come one block at a time; group them per street so a long curb matches its whole street. */
function readCenterlines(features: RawFeature<CenterlineProps>[]): StreetGroup[] {
  const groups = new Map<string, Centerline[]>();
  for (const f of features) {
    const name = f.properties.FULLNAME?.trim();
    if (!f.geometry || !name) continue;
    const xy = lineCoords(f.geometry)[0]!.map(toXY);
    groups.set(name, [...(groups.get(name) ?? []), { xy, p: f.properties }]);
  }
  return [...groups.entries()].map(([name, segments]) => ({ name, segments, box: bboxOf(segments.map((s) => s.xy), 40) }));
}

function nearestSegment(p: XY, group: StreetGroup) {
  let best: { c: Centerline; near: ReturnType<typeof nearestOnLine> } | null = null;
  for (const c of group.segments) {
    const near = nearestOnLine(p, c.xy);
    if (!best || near.dist < best.near.dist) best = { c, near };
  }
  return best!;
}

/** The street this curb runs along: the nearest parallel street within 35 m (boulevard curbs sit 20–30 m out). */
function matchCenterline(line: Line, groups: StreetGroup[]): Street | null {
  const pts = samples(line.xy);
  const mid = pts[2]!;
  let best: { g: StreetGroup; d: number } | null = null;
  for (const g of groups) {
    if (!boxesTouch(g.box, line.box)) continue;
    const d = pts.reduce((s, p) => s + nearestSegment(p, g).near.dist, 0) / pts.length;
    if (d > 35) continue;
    const seg = nearestSegment(mid, g);
    if (!parallel(line.xy, seg.c.xy, mid)) continue;
    if (!best || d < best.d) best = { g, d };
  }
  if (!best) return null;
  const { c, near } = nearestSegment(mid, best.g);
  const onCenter = near.dist < 1.5;
  const left = sideOf(mid, near.segStart, near.segEnd) > 0;
  const from = left ? c.p.LFROMADD : c.p.RFROMADD;
  const to = left ? c.p.LTOADD : c.p.RTOADD;
  return {
    name: streetName(best.g.name),
    range: !onCenter && from && to && Number(from) > 0 ? `${from}-${to}` : null,
    side: onCenter ? undefined : compassSide(near.point, mid),
  };
}

function parallel(a: XY[], b: XY[], near: XY): boolean {
  const seg = nearestOnLine(near, b);
  const u = [a[a.length - 1]![0] - a[0]![0], a[a.length - 1]![1] - a[0]![1]];
  const v = [seg.segEnd[0] - seg.segStart[0], seg.segEnd[1] - seg.segStart[1]];
  const cos = Math.abs(u[0]! * v[0]! + u[1]! * v[1]!) / (Math.hypot(u[0]!, u[1]!) * Math.hypot(v[0]!, v[1]!) || 1);
  return cos > 0.85;
}

function parity(range: string): 'odd' | 'even' {
  return Number(range.split('-')[0]) % 2 === 0 ? 'even' : 'odd';
}

const SUFFIX: Record<string, string> = {
  AVE: 'Ave', AVENUE: 'Ave', DRIVE: 'Dr', DR: 'Dr', STREET: 'St', ST: 'St', BLVD: 'Blvd', BOULEVARD: 'Blvd',
  ROAD: 'Rd', RD: 'Rd', PLACE: 'Pl', PL: 'Pl', WAY: 'Way', LANE: 'Ln', LN: 'Ln', CT: 'Ct', HTS: 'Heights',
};

export function streetName(raw: string): string {
  return raw.trim().split(/\s+/).map((w, i, all) => {
    const up = w.toUpperCase();
    if (i === all.length - 1 && SUFFIX[up]) return SUFFIX[up];
    if (up === 'HTS') return 'Heights';
    return up.charAt(0) + up.slice(1).toLowerCase();
  }).join(' ');
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

function round(coords: LonLat[]): LonLat[] {
  return coords.map(([x, y]) => [Math.round(x * 1e6) / 1e6, Math.round(y * 1e6) / 1e6]);
}

function feature(line: Line, extra: { label: string; detail: string; side?: string; flags: string[]; permit: PermitZone | null }): CurbFeature {
  return {
    type: 'Feature',
    geometry: { type: 'LineString', coordinates: round(line.lonlat) },
    properties: { id: line.id, city: 'weho', schedules: line.schedules, ...extra },
  };
}
