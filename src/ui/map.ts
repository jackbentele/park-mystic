import * as maplibregl from 'maplibre-gl';
import type { GeoJSONSource, Map as MLMap, MapGeoJSONFeature } from 'maplibre-gl';
// MapLibre finds its worker next to its own module, which Vite's bundling moves; point it at the copied file instead.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';

maplibregl.setWorkerUrl(workerUrl);
import type { Status } from '../engine/verdict.ts';
import { polygonRings, toXY, type LonLat } from '../sources/geo.ts';
import type { CurbCollection } from '../sources/model.ts';
import type { Evaluation } from './evaluate.ts';

// Status colors, chosen to stay apart under protan, deutan and tritan color
// vision (minimum ΔE 26 in simulation). Swept curbs are also dashed and
// labeled, so color is never the only signal.
export const COLORS: Record<Status, string> = {
  clear: '#00A383',
  swept: '#D7263D',
  check: '#E89B00',
  blocked: '#3B4252',
  nodata: '#9AA1AD',
};

const STYLE = 'https://tiles.openfreemap.org/styles/positron';

const statusColor = (get: maplibregl.ExpressionSpecification): maplibregl.ExpressionSpecification =>
  ['match', get, 'clear', COLORS.clear, 'swept', COLORS.swept, 'check', COLORS.check, 'blocked', COLORS.blocked, COLORS.nodata];

export interface MapCallbacks {
  onPick: (key: string) => void;
  onEmptyTap: (p: LonLat) => void;
}

export class MapView {
  readonly map: MLMap;
  private pin: maplibregl.Marker;
  private ready: Promise<void>;
  private laKeys: string[] = [];
  private cb: MapCallbacks;

  constructor(container: HTMLElement, center: LonLat, cb: MapCallbacks) {
    this.cb = cb;
    this.map = new maplibregl.Map({
      container,
      style: STYLE,
      center,
      zoom: 15.5,
      minZoom: 11,
      maxZoom: 19,
      attributionControl: false,
      dragRotate: false,
      pitchWithRotate: false,
      maxBounds: [[-118.75, 33.65], [-117.9, 34.4]],
    });
    this.map.touchZoomRotate.disableRotation();
    // Top right, so the bottom panel never hides the OpenStreetMap credit. It shows on load, as
    // OpenStreetMap asks, and folds to the (i) button on the first pan, zoom or tap.
    this.map.addControl(new maplibregl.AttributionControl({ compact: true }), 'top-right');
    const fold = () => {
      const attrib = container.querySelector('.maplibregl-ctrl-attrib.maplibregl-compact');
      attrib?.classList.remove('maplibregl-compact-show');
      attrib?.removeAttribute('open');
    };
    this.map.once('zoomstart', fold);
    this.map.once('click', fold);
    const el = document.createElement('div');
    el.className = 'pin';
    el.setAttribute('aria-label', 'Your spot');
    this.pin = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat(center).addTo(this.map);
    // Add our layers as soon as the style is parsed; waiting for "load" would also wait for every basemap tile.
    this.ready = new Promise((resolve) => {
      let timer = 0;
      const check = () => {
        if (!this.map.isStyleLoaded()) return;
        this.map.off('styledata', check);
        this.map.off('data', check);
        clearInterval(timer);
        resolve();
      };
      this.map.on('styledata', check);
      this.map.on('data', check);
      this.map.once('load', check);
      timer = window.setInterval(check, 150); // events can all fire before the style reports ready
    });
  }

  async load(la: CurbCollection, weho: CurbCollection, ppd: GeoJSON.FeatureCollection): Promise<void> {
    await this.ready;
    const map = this.map;
    const beforeLabels = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;

    map.addSource('la', { type: 'geojson', data: laDisplay(la), promoteId: 'k' });
    this.laKeys = [...new Set(la.features.map((f) => f.properties.group ?? f.properties.id))];
    this.wehoLines = weho.features.map((f) => ({ k: f.properties.id, coordinates: f.geometry.coordinates as number[][] }));
    map.addSource('ppd', { type: 'geojson', data: ppd });
    map.addSource('weho', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });

    const state = ['coalesce', ['feature-state', 's'], 'nodata'] as maplibregl.ExpressionSpecification;
    map.addLayer({
      id: 'la-fill', type: 'fill', source: 'la',
      paint: {
        'fill-color': statusColor(state),
        'fill-opacity': ['case', ['boolean', ['feature-state', 'sel'], false], 0.5, 0.24],
      },
    }, beforeLabels);
    map.addLayer({
      id: 'la-edge', type: 'line', source: 'la',
      paint: {
        'line-color': statusColor(state),
        'line-width': ['interpolate', ['linear'], ['zoom'],
          12, ['case', ['boolean', ['feature-state', 'sel'], false], 2.5, 0.6],
          16, ['case', ['boolean', ['feature-state', 'sel'], false], 5, 1.6]],
        'line-opacity': 0.9,
      },
    }, beforeLabels);
    map.addLayer({
      id: 'ppd-edge', type: 'line', source: 'ppd', minzoom: 12,
      paint: { 'line-color': '#3B4252', 'line-width': 1.2, 'line-dasharray': [3, 2], 'line-opacity': 0.7 },
    }, beforeLabels);

    const lineWidth: maplibregl.ExpressionSpecification = ['interpolate', ['exponential', 1.6], ['zoom'], 13, 1.5, 16, 4, 18, 9, 19, 13];
    map.addLayer({
      id: 'weho-line', type: 'line', source: 'weho', layout: { 'line-cap': 'butt', 'line-join': 'round' },
      filter: ['!=', ['get', 's'], 'swept'],
      paint: { 'line-color': statusColor(['get', 's']), 'line-width': lineWidth },
    }, beforeLabels);
    map.addLayer({
      id: 'weho-swept', type: 'line', source: 'weho', layout: { 'line-cap': 'butt', 'line-join': 'round' },
      filter: ['==', ['get', 's'], 'swept'],
      paint: { 'line-color': COLORS.swept, 'line-width': lineWidth, 'line-dasharray': [1.4, 0.7] },
    }, beforeLabels);
    map.addLayer({
      id: 'weho-selected', type: 'line', source: 'weho', filter: ['==', ['get', 'k'], ''],
      paint: { 'line-color': '#111827', 'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 13, 5, 16, 10, 18, 17, 19, 22], 'line-opacity': 0.6 },
    }, 'weho-line');

    map.addLayer({
      id: 'weho-tag', type: 'symbol', source: 'weho', minzoom: 16.5,
      filter: ['!=', ['get', 't'], ''],
      layout: {
        'symbol-placement': 'line-center', 'text-field': ['get', 't'], 'text-size': 11,
        'text-font': ['Noto Sans Bold'], 'text-offset': [0, -1.1], 'text-allow-overlap': false,
      },
      paint: { 'text-color': '#111827', 'text-halo-color': '#ffffff', 'text-halo-width': 1.6 },
    });
    map.addLayer({
      id: 'ppd-tag', type: 'symbol', source: 'ppd', minzoom: 14,
      layout: { 'text-field': ['concat', 'PPD ', ['get', 'ppd']], 'text-size': 11, 'text-font': ['Noto Sans Regular'] },
      paint: { 'text-color': '#3B4252', 'text-halo-color': '#ffffff', 'text-halo-width': 1.4 },
    });

    const pickable = ['weho-line', 'weho-swept', 'la-fill'];
    map.on('click', (e) => {
      const pad = 10;
      const hits = map.queryRenderedFeatures([[e.point.x - pad, e.point.y - pad], [e.point.x + pad, e.point.y + pad]], { layers: pickable });
      const hit = pickBest(hits);
      if (hit) this.cb.onPick(String(hit.properties.k));
      else this.cb.onEmptyTap([e.lngLat.lng, e.lngLat.lat]);
    });
    for (const layer of pickable) {
      map.on('mouseenter', layer, () => { map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', layer, () => { map.getCanvas().style.cursor = ''; });
    }
    this.loaded = true;
  }

  private loaded = false;

  show(ev: Evaluation): void {
    if (!this.loaded) return;
    // LA areas are big and static: only their feature state changes.
    for (const key of this.laKeys) {
      this.map.setFeatureState({ source: 'la', id: key }, { s: ev.items.get(key)?.status ?? 'nodata' });
    }
    // WeHo curbs are small enough to resend with their status and label.
    const features: GeoJSON.Feature[] = this.wehoLines.map(({ k, coordinates }) => {
      const item = ev.items.get(k);
      return { type: 'Feature', geometry: { type: 'LineString', coordinates }, properties: { k, s: item?.status ?? 'nodata', t: item?.tag ?? '' } };
    });
    (this.map.getSource('weho') as GeoJSONSource).setData({ type: 'FeatureCollection', features });
  }

  private wehoLines: { k: string; coordinates: number[][] }[] = [];

  select(key: string | null, previous: string | null): void {
    if (!this.loaded) return;
    if (previous && this.laKeys.includes(previous)) this.map.setFeatureState({ source: 'la', id: previous }, { sel: false });
    if (key && this.laKeys.includes(key)) this.map.setFeatureState({ source: 'la', id: key }, { sel: true });
    this.map.setFilter('weho-selected', ['==', ['get', 'k'], key && !this.laKeys.includes(key) ? key : '']);
  }

  /** Keep "center" in the part of the map the panel doesn't cover. */
  setInsets(insets: { top: number; bottom: number; left: number }): void {
    this.map.setPadding({ top: insets.top, bottom: insets.bottom, left: insets.left, right: 0 });
  }

  setPin(p: LonLat, fly = true): void {
    this.pin.setLngLat(p);
    if (fly) this.map.flyTo({ center: p, zoom: Math.max(this.map.getZoom(), 15.5), duration: 600 });
  }

  fitItem(bounds: [LonLat, LonLat]): void {
    this.map.fitBounds(bounds, { padding: 40, maxZoom: 17.5, duration: 500 });
  }
}

/** Prefer a WeHo curb (thin, precise) over the LA area underneath it. */
function pickBest(hits: MapGeoJSONFeature[]): MapGeoJSONFeature | undefined {
  return hits.find((h) => h.layer.id !== 'la-fill') ?? hits[0];
}

/**
 * One polygon per LA route part. The two sides of a route almost always share a
 * shape, so drawing both would double the shading; draw the second side only
 * when its outline really differs.
 */
function laDisplay(la: CurbCollection): GeoJSON.FeatureCollection {
  const byGroup = new Map<string, typeof la.features>();
  for (const f of la.features) {
    const g = f.properties.group ?? f.properties.id;
    byGroup.set(g, [...(byGroup.get(g) ?? []), f]);
  }
  const out: GeoJSON.Feature[] = [];
  for (const [k, sides] of byGroup) {
    const drawn: { minX: number; minY: number; maxX: number; maxY: number }[] = [];
    for (const f of sides) {
      const box = boxOf(f);
      if (drawn.some((d) => iou(d, box) > 0.9)) continue;
      drawn.push(box);
      out.push({ type: 'Feature', geometry: f.geometry as GeoJSON.Geometry, properties: { k } });
    }
  }
  return { type: 'FeatureCollection', features: out };
}

function boxOf(f: CurbCollection['features'][number]) {
  const pts = polygonRings(f.geometry).flat().map(toXY);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

function iou(a: ReturnType<typeof boxOf>, b: ReturnType<typeof boxOf>): number {
  const ix = Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX));
  const iy = Math.max(0, Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY));
  const inter = ix * iy;
  const union = (a.maxX - a.minX) * (a.maxY - a.minY) + (b.maxX - b.minX) * (b.maxY - b.minY) - inter;
  return union > 0 ? inter / union : 0;
}
