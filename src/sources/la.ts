import { parseTimeWindow, type Rule, type Schedule } from '../engine/schedule.ts';
import type { CurbFeature } from './model.ts';

// City of LA posted street sweeping routes (StreetsLA, ArcGIS FeatureServer).
// One record is one side of the street in a multi-block area; the data does
// not say which side. Anything unexpected throws, so a schema change stops the
// refresh instead of quietly producing wrong answers.

export const LA_LAYER =
  'https://services1.arcgis.com/PTh9WC0Sf2WS7AAq/ArcGIS/rest/services/Posted_Street_Sweeping_Routes_Update/FeatureServer/0';

export interface LaRecord {
  Route: string;
  Posted_Time: string;
  Boundaries: string;
  Posted_Day: string;
  Weeks: string;
  Day_Short: string;
  Route_Type: string;
}

const DAY: Record<string, number> = { Monday: 1, Tuesday: 2, Wednesday: 3, Thursday: 4, Friday: 5 };
const SUFFIX_DAY: Record<string, number> = { M: 1, Tu: 2, W: 3, Th: 4, F: 5 };

export function laRule(postedDay: string, weeks: string): Rule {
  const weekdays = postedDay === 'Monday to Friday' ? [1, 2, 3, 4, 5] : DAY[postedDay] ? [DAY[postedDay]!] : null;
  if (!weekdays) throw new Error(`LA: unknown Posted_Day "${postedDay}"`);
  switch (weeks) {
    case '1 & 3': return { kind: 'nth', weekdays, weeks: [1, 3] };
    case '2 & 4': return { kind: 'nth', weekdays, weeks: [2, 4] };
    case '1': return { kind: 'nth', weekdays, weeks: [1] };
    case 'Weekly': return { kind: 'weekly', weekdays };
    default: throw new Error(`LA: unknown Weeks "${weeks}"`);
  }
}

/** "8P110 M" → { group: "8P110", suffixDay: 1 }. "DT 1" and "Adams Bl" have no day suffix. */
export function splitRoute(route: string): { group: string; suffixDay: number | null } {
  const m = /^(.*\S)\s+(M|Tu|W|Th|F)$/.exec(route.trim());
  return m ? { group: m[1]!, suffixDay: SUFFIX_DAY[m[2]!]! } : { group: route.trim(), suffixDay: null };
}

export function normalizeLA(features: { geometry: CurbFeature['geometry'] | null; properties: LaRecord }[]): CurbFeature[] {
  const out: CurbFeature[] = [];
  const seen = new Set<string>();
  for (const f of features) {
    const p = f.properties;
    if (!f.geometry) throw new Error(`LA: route ${p.Route} has no geometry`);
    if (seen.has(p.Route)) throw new Error(`LA: duplicate route ${p.Route}`);
    seen.add(p.Route);

    const rule = laRule(p.Posted_Day, p.Weeks);
    const window = parseTimeWindow(p.Posted_Time);
    const flags: string[] = [];
    if (!window) {
      if (p.Posted_Time.trim().toLowerCase() !== 'as available') throw new Error(`LA: can't read Posted_Time "${p.Posted_Time}" on ${p.Route}`);
      flags.push('The city lists this route\'s time as "As Available", so any hour of the sweep day could count.');
    }
    const { group, suffixDay } = splitRoute(p.Route);
    if (suffixDay !== null && rule.weekdays.length === 1 && rule.weekdays[0] !== suffixDay) {
      flags.push(`The route name and posted day disagree (${p.Route} vs ${p.Posted_Day}).`);
    }
    const schedule: Schedule = { rule, window, text: `${p.Posted_Day}, weeks ${p.Weeks}, ${p.Posted_Time}` };
    const early = /NP/.test(group) ? 'Early-morning route' : p.Route_Type === 'Downtown' ? 'Downtown route' : '';
    out.push({
      type: 'Feature',
      geometry: f.geometry,
      properties: {
        id: `la:${p.Route}`,
        city: 'la',
        label: p.Route,
        detail: [tidyBoundaries(p.Boundaries), early].filter(Boolean).join(' · '),
        group,
        side: p.Posted_Day === 'Monday to Friday' ? 'Weekdays' : `${p.Posted_Day} side`,
        schedules: [schedule],
        flags,
      },
    });
  }
  return out;
}

function tidyBoundaries(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/Alley'S/g, "Alleys").trim();
}
