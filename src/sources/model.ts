import type { PermitZone } from '../engine/permits.ts';
import type { Schedule } from '../engine/schedule.ts';
import type { City } from '../engine/verdict.ts';

/** Properties of one feature in public/data/<city>.json. */
export interface CurbProps {
  id: string;
  city: City;
  /** Headline name: "8P110 M" or "Ogden Dr, east side". */
  label: string;
  /** Second line: LA boundaries, or WeHo address range. */
  detail: string;
  /** LA: the route both sides belong to ("8P110"). Absent for WeHo. */
  group?: string;
  /** LA: which side-day this record is ("Monday side"). WeHo: compass side when known. */
  side?: string;
  schedules: Schedule[];
  flags: string[];
  permit?: PermitZone | null;
  /** LA: this part of the route lies inside this Preferential Parking District. */
  laPpd?: string;
}

export interface CurbFeature {
  type: 'Feature';
  geometry: { type: 'Polygon' | 'MultiPolygon' | 'LineString'; coordinates: unknown };
  properties: CurbProps;
}

export interface CurbCollection {
  type: 'FeatureCollection';
  features: CurbFeature[];
}

export interface SourceMeta {
  name: string;
  url: string;
  /** ISO date the city last edited the data, when the server says. */
  lastEdited: string | null;
  /** What the city's own documents say about currency, when there's no edit date. */
  note?: string;
  records: number;
  hash: string;
}

export interface DataMeta {
  generated: string;
  la: { sweeping: SourceMeta; ppd: SourceMeta };
  weho: { sweeping: SourceMeta; permits: SourceMeta; lookup: SourceMeta; centerlines: SourceMeta };
  checks: string[];
}
