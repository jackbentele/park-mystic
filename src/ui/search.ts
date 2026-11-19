import type { LonLat } from '../sources/geo.ts';

// Address search through Photon (komoot's free OpenStreetMap geocoder, no key).
// Results are biased to the LA basin and limited to it.

const PHOTON = 'https://photon.komoot.io/api/';
const BBOX = '-118.70,33.70,-118.10,34.35';

export interface Place {
  name: string;
  context: string;
  at: LonLat;
}

interface PhotonFeature {
  geometry: { coordinates: LonLat };
  properties: { name?: string; housenumber?: string; street?: string; city?: string; district?: string; postcode?: string };
}

/** "34.0906, -118.3617" typed directly. */
export function parseLatLng(text: string): LonLat | null {
  const m = /^\s*(-?\d{1,2}\.\d+)\s*[, ]\s*(-?\d{2,3}\.\d+)\s*$/.exec(text);
  if (!m) return null;
  const lat = Number(m[1]), lng = Number(m[2]);
  if (lat < 33 || lat > 35 || lng < -119.5 || lng > -117) return null;
  return [lng, lat];
}

export async function searchPlaces(q: string, near: LonLat, signal: AbortSignal): Promise<Place[]> {
  const direct = parseLatLng(q);
  if (direct) return [{ name: `${direct[1].toFixed(5)}, ${direct[0].toFixed(5)}`, context: 'Coordinates', at: direct }];
  const url = new URL(PHOTON);
  url.searchParams.set('q', q);
  url.searchParams.set('limit', '6');
  url.searchParams.set('lang', 'en');
  url.searchParams.set('bbox', BBOX);
  url.searchParams.set('lon', String(near[0]));
  url.searchParams.set('lat', String(near[1]));
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Search failed (${res.status})`);
  const body = (await res.json()) as { features: PhotonFeature[] };
  return body.features.map((f) => {
    const p = f.properties;
    const street = [p.housenumber, p.street].filter(Boolean).join(' ');
    const name = p.name && p.name !== street ? p.name : street || p.name || 'Unnamed place';
    const context = [p.name && street && p.name !== street ? street : '', p.district, p.city].filter(Boolean).join(', ');
    return { name, context, at: f.geometry.coordinates };
  });
}
