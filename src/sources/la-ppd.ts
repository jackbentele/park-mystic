import * as polyclip from 'polyclip-ts';
import { bboxOf, boxesTouch, toXY, type Box, type LonLat } from './geo.ts';
import type { CurbFeature } from './model.ts';

// LADOT Preferential Parking Districts (data.lacity.org, s3st-6nwi).
// District outlines only: no hours, no sign text, last updated Aug 2015, still
// the map LADOT links from its permit page. Restrictions apply only on signed
// blocks inside a district, so a route area inside one is "check the signs",
// never clear. Route polygons are split at district edges so the parts outside
// keep their own answer.

export const LA_PPD = 'https://data.lacity.org/resource/s3st-6nwi.geojson';
export const LA_PPD_META = 'https://data.lacity.org/api/views/s3st-6nwi.json';

type MultiPolygon = LonLat[][][];

export interface PpdRaw {
  geometry: { type: 'MultiPolygon' | 'Polygon'; coordinates: unknown } | null;
  properties: { ppdnum?: string | number; ppdname?: string };
}

export interface Ppd {
  number: string;
  polygons: MultiPolygon;
  box: Box;
}

export function readPpds(features: PpdRaw[]): Ppd[] {
  const byNumber = new Map<string, MultiPolygon>();
  for (const f of features) {
    const n = String(f.properties.ppdnum ?? '').trim();
    if (!/^\d+$/.test(n)) throw new Error(`LA PPD: bad district number "${f.properties.ppdnum}"`);
    if (!f.geometry) continue;
    const mp = (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates) as MultiPolygon;
    const prev = byNumber.get(n);
    // PPD 38 is listed twice; merge repeats into one outline.
    byNumber.set(n, prev ? (polyclip.union(prev as never, mp as never) as unknown as MultiPolygon) : mp);
  }
  return [...byNumber.entries()].map(([number, polygons]) => ({
    number, polygons, box: bboxOf(polygons.flat().map((r) => r.map(toXY))),
  }));
}

/** Area in m² of a multipolygon (outer rings minus holes). */
export function areaM2(mp: MultiPolygon): number {
  let total = 0;
  for (const poly of mp) {
    poly.forEach((ring, i) => {
      const xy = ring.map(toXY);
      let a = 0;
      for (let k = 1; k < xy.length; k++) a += xy[k - 1]![0] * xy[k]![1] - xy[k]![0] * xy[k - 1]![1];
      total += (i === 0 ? 1 : -1) * Math.abs(a / 2);
    });
  }
  return total;
}

const SLIVER_M2 = 400;

function round(mp: MultiPolygon): MultiPolygon {
  return mp.map((poly) => poly.map((ring) => ring.map(([x, y]) => [Math.round(x * 1e6) / 1e6, Math.round(y * 1e6) / 1e6] as LonLat)));
}

/** Splits each LA route side at district edges. Unaffected routes pass through unchanged. */
export function splitByPpd(routes: CurbFeature[], ppds: Ppd[]): { routes: CurbFeature[]; split: number } {
  const out: CurbFeature[] = [];
  let split = 0;
  for (const route of routes) {
    const mp = (route.geometry.type === 'Polygon' ? [route.geometry.coordinates] : route.geometry.coordinates) as MultiPolygon;
    const box = bboxOf(mp.flat().map((r) => r.map(toXY)));
    const touching = ppds.filter((p) => boxesTouch(p.box, box));
    const parts: { geom: MultiPolygon; ppd?: string }[] = [];
    for (const p of touching) {
      const inter = polyclip.intersection(mp as never, p.polygons as never) as unknown as MultiPolygon;
      if (inter.length && areaM2(inter) > SLIVER_M2) parts.push({ geom: inter, ppd: p.number });
    }
    if (parts.length === 0) { out.push(route); continue; }
    split++;
    const outside = polyclip.difference(mp as never, ...(touching.map((p) => p.polygons) as never[])) as unknown as MultiPolygon;
    if (outside.length && areaM2(outside) > SLIVER_M2) parts.push({ geom: outside });
    for (const part of parts) {
      const key = part.ppd ? `ppd${part.ppd}` : 'out';
      out.push({
        type: 'Feature',
        geometry: { type: 'MultiPolygon', coordinates: round(part.geom) },
        properties: {
          ...route.properties,
          id: `${route.properties.id}#${key}`,
          group: `${route.properties.group}#${key}`,
          ...(part.ppd ? { laPpd: part.ppd } : {}),
        },
      });
    }
  }
  return { routes: out, split };
}

export function ppdOutlines(ppds: Ppd[]) {
  return {
    type: 'FeatureCollection' as const,
    features: ppds.map((p) => ({
      type: 'Feature' as const,
      geometry: { type: 'MultiPolygon' as const, coordinates: round(p.polygons) },
      properties: { ppd: p.number },
    })),
  };
}
