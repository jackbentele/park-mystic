// Small planar geometry helpers for matching city layers to each other.
// Everything here works within a few km of West Hollywood, so an
// equirectangular projection around 34.09°N is accurate to well under 1 m.

export type LonLat = [number, number];
export type XY = [number, number];

const M_PER_DEG_LAT = 110_950;
const M_PER_DEG_LON = 111_320 * Math.cos((34.09 * Math.PI) / 180);

export function toXY([lon, lat]: LonLat): XY {
  return [lon * M_PER_DEG_LON, lat * M_PER_DEG_LAT];
}

export function toLonLat([x, y]: XY): LonLat {
  return [x / M_PER_DEG_LON, y / M_PER_DEG_LAT];
}

export interface Box { minX: number; minY: number; maxX: number; maxY: number }

export function bboxOf(rings: XY[][], pad = 0): Box {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const r of rings) for (const [x, y] of r) {
    if (x < minX) minX = x; if (y < minY) minY = y; if (x > maxX) maxX = x; if (y > maxY) maxY = y;
  }
  return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
}

export function boxesTouch(a: Box, b: Box): boolean {
  return a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;
}

export function length(line: XY[]): number {
  let total = 0;
  for (let i = 1; i < line.length; i++) total += Math.hypot(line[i]![0] - line[i - 1]![0], line[i]![1] - line[i - 1]![1]);
  return total;
}

/** n points evenly spaced along the line, excluding the ends. */
export function samples(line: XY[], n = 5): XY[] {
  const total = length(line);
  const out: XY[] = [];
  for (let k = 1; k <= n; k++) out.push(pointAlong(line, (total * k) / (n + 1)));
  return out;
}

export function pointAlong(line: XY[], dist: number): XY {
  let left = dist;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!, b = line[i]!;
    const seg = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (left <= seg) {
      const t = seg === 0 ? 0 : left / seg;
      return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
    }
    left -= seg;
  }
  return line[line.length - 1]!;
}

export interface Nearest { dist: number; point: XY; segStart: XY; segEnd: XY }

export function nearestOnLine(p: XY, line: XY[]): Nearest {
  let best: Nearest = { dist: Infinity, point: p, segStart: p, segEnd: p };
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!, b = line[i]!;
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const L = dx * dx + dy * dy;
    const t = L === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L));
    const q: XY = [a[0] + t * dx, a[1] + t * dy];
    const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (d < best.dist) best = { dist: d, point: q, segStart: a, segEnd: b };
  }
  return best;
}

export function distanceToRings(p: XY, rings: XY[][]): number {
  let best = Infinity;
  for (const r of rings) best = Math.min(best, nearestOnLine(p, r).dist);
  return best;
}

export function insideRings(p: XY, rings: XY[][]): boolean {
  let inside = false;
  for (const r of rings) {
    for (let i = 1; i < r.length; i++) {
      const [x1, y1] = r[i - 1]!, [x2, y2] = r[i]!;
      if ((y1 > p[1]) !== (y2 > p[1]) && p[0] < ((x2 - x1) * (p[1] - y1)) / (y2 - y1) + x1) inside = !inside;
    }
  }
  return inside;
}

/** Mean distance from `a`'s sample points to line `b`. */
export function meanDistance(a: XY[], b: XY[], n = 5): number {
  const pts = samples(a, n);
  return pts.reduce((s, p) => s + nearestOnLine(p, b).dist, 0) / pts.length;
}

/** Signed side of p relative to segment a→b: positive = left. */
export function sideOf(p: XY, a: XY, b: XY): number {
  return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
}

/** Compass side of a street the offset vector points to: "north", "east", … */
export function compassSide(from: XY, to: XY): 'north' | 'south' | 'east' | 'west' {
  const dx = to[0] - from[0], dy = to[1] - from[1];
  if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? 'east' : 'west';
  return dy > 0 ? 'north' : 'south';
}

export function lineCoords(geometry: { type: string; coordinates: unknown }): LonLat[][] {
  if (geometry.type === 'LineString') return [geometry.coordinates as LonLat[]];
  if (geometry.type === 'MultiLineString') return geometry.coordinates as LonLat[][];
  throw new Error(`Expected a line, got ${geometry.type}`);
}

export function polygonRings(geometry: { type: string; coordinates: unknown }): LonLat[][] {
  if (geometry.type === 'Polygon') return geometry.coordinates as LonLat[][];
  if (geometry.type === 'MultiPolygon') return (geometry.coordinates as LonLat[][][]).flat();
  throw new Error(`Expected a polygon, got ${geometry.type}`);
}
