// Copies both cities' data into public/data/, checks it, and records where it came from.
//
//   npm run refresh            fetch, check, and write only if something changed
//   ALLOW_BIG_CHANGE=1 npm run refresh   accept a >25% change in record counts
//
// Exits non-zero, writing nothing, on anything surprising: a missing field, a
// day or week value it has never seen, a truncated download, or a big jump in
// record counts. The weekly GitHub job turns that into an issue.

import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { LA_LAYER, normalizeLA, type LaRecord } from '../src/sources/la.ts';
import { LA_PPD, LA_PPD_META, ppdOutlines, readPpds, splitByPpd, type PpdRaw } from '../src/sources/la-ppd.ts';
import type { CurbCollection, CurbFeature, DataMeta, SourceMeta } from '../src/sources/model.ts';
import {
  normalizeWeho, WEHO_CENTERLINES, WEHO_LOOKUP, WEHO_PERMITS, WEHO_SWEEPING,
  type CenterlineProps, type LookupProps, type PermitProps, type RawFeature, type SweepProps,
} from '../src/sources/weho.ts';

const OUT = new URL('../public/data/', import.meta.url);
const UA = { 'User-Agent': 'park-mystic-refresh/1.0' };

async function getJson<T>(url: string, params: Record<string, string>): Promise<T> {
  const u = new URL(url);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(u, { headers: UA, signal: AbortSignal.timeout(90_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status} from ${u.host}${u.pathname}`);
      const body = (await res.json()) as T & { error?: { message?: string } };
      if (body && typeof body === 'object' && 'error' in body && body.error) throw new Error(`${u.pathname}: ${body.error.message}`);
      return body;
    } catch (e) {
      lastError = e;
      await new Promise((r) => setTimeout(r, attempt * 3000));
    }
  }
  throw lastError;
}

/** Every feature of a layer as GeoJSON in WGS84, verified against the server's own count. */
async function fetchLayer<P>(layerUrl: string, params: Record<string, string>, pageSize: number): Promise<RawFeature<P>[]> {
  const { count } = await getJson<{ count: number }>(`${layerUrl}/query`, { where: '1=1', returnCountOnly: 'true', f: 'json' });
  const out: RawFeature<P>[] = [];
  for (let offset = 0; out.length < count; offset += pageSize) {
    const page = await getJson<{ features: RawFeature<P>[] }>(`${layerUrl}/query`, {
      where: '1=1', outSR: '4326', f: 'geojson', orderByFields: 'OBJECTID',
      ...(count > pageSize ? { resultOffset: String(offset), resultRecordCount: String(pageSize) } : {}),
      ...params,
    });
    if (page.features.length === 0) break;
    out.push(...page.features);
    if (count <= pageSize) break;
  }
  if (out.length !== count) throw new Error(`${layerUrl}: server reports ${count} records, received ${out.length}`);
  return out;
}

function requireFields(name: string, features: RawFeature<object>[], fields: string[]) {
  for (const f of features) {
    for (const field of fields) {
      if (!(field in (f.properties ?? {}))) throw new Error(`${name}: field "${field}" is missing. The city changed its schema.`);
    }
  }
}

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
}

async function previousMeta(): Promise<DataMeta | null> {
  try {
    return JSON.parse(await readFile(new URL('meta.json', OUT), 'utf8')) as DataMeta;
  } catch {
    return null;
  }
}

function guardCount(label: string, before: number | undefined, after: number) {
  if (!before || process.env.ALLOW_BIG_CHANGE) return;
  const change = Math.abs(after - before) / before;
  if (change > 0.25) throw new Error(`${label}: record count went from ${before} to ${after}. Re-run with ALLOW_BIG_CHANGE=1 after checking the city's data.`);
}

async function main() {
  const prev = await previousMeta();
  const checks: string[] = [];

  // ---- Los Angeles
  const laInfo = await getJson<{ name: string; editingInfo?: { dataLastEditDate?: number } }>(LA_LAYER, { f: 'json' });
  const laFields = ['Route', 'Posted_Time', 'Boundaries', 'Posted_Day', 'Weeks', 'Day_Short', 'Route_Type'];
  const laRaw = await fetchLayer<LaRecord>(LA_LAYER, {
    outFields: laFields.join(','), geometryPrecision: '6', maxAllowableOffset: '0.00003',
  }, 1000);
  requireFields('LA', laRaw, laFields);
  guardCount('LA sweeping', prev?.la.sweeping.records, laRaw.length);
  const laSides = normalizeLA(laRaw as Parameters<typeof normalizeLA>[0]);

  const ppdRaw = await getJson<{ features: PpdRaw[] }>(LA_PPD, { $limit: '5000' });
  const ppdInfo = await getJson<{ rowsUpdatedAt?: number }>(LA_PPD_META, {});
  if (ppdRaw.features.length < 120 || ppdRaw.features.length > 400) throw new Error(`LA PPD: unexpected ${ppdRaw.features.length} districts`);
  guardCount('LA permit districts', prev?.la.ppd?.records, ppdRaw.features.length);
  const ppds = readPpds(ppdRaw.features);
  const { routes: la, split } = splitByPpd(laSides, ppds);
  checks.push(
    `LA: ${laSides.length} route sides from "${laInfo.name}"`,
    `LA: ${laSides.filter((c) => c.properties.flags.length).length} sides flagged`,
    `LA: ${ppds.length} permit districts; ${split} route sides split at district edges into ${la.length} parts`,
  );

  // ---- West Hollywood
  const sweeping = [];
  for (const layer of [0, 1, 2, 3, 4, 5]) {
    const features = await fetchLayer<SweepProps>(`${WEHO_SWEEPING}/${layer}`, { outFields: 'OBJECTID,Day,Schedule' }, 1000);
    requireFields(`WeHo sweeping layer ${layer}`, features, ['OBJECTID', 'Day', 'Schedule']);
    sweeping.push({ layer, features });
  }
  const permits = await fetchLayer<PermitProps>(WEHO_PERMITS, { outFields: 'Name,Enforcement_Hrs,PopupInfo' }, 1000);
  requireFields('WeHo permits', permits, ['Name', 'Enforcement_Hrs', 'PopupInfo']);
  const lookup = await fetchLayer<LookupProps>(WEHO_LOOKUP, { outFields: 'Day,StartTime,EndTime' }, 1000);
  const centerlines = await fetchLayer<CenterlineProps>(WEHO_CENTERLINES, { outFields: 'FULLNAME,LFROMADD,LTOADD,RFROMADD,RTOADD' }, 1000);
  const sweepCount = sweeping.reduce((s, l) => s + l.features.length, 0);
  guardCount('WeHo sweeping', prev?.weho.sweeping.records, sweepCount);
  guardCount('WeHo permits', prev?.weho.permits.records, permits.length);
  const weho = normalizeWeho({ sweeping, permits, lookup, centerlines });
  checks.push(...weho.report.filter((r) => !r.includes('merged')));

  const source = (name: string, url: string, records: number, raw: unknown, lastEdited: string | null, note?: string): SourceMeta =>
    ({ name, url, lastEdited, records, hash: hash(raw), ...(note ? { note } : {}) });

  const meta: DataMeta = {
    generated: new Date().toISOString(),
    la: {
      sweeping: source('StreetsLA posted street sweeping routes', LA_LAYER, laRaw.length, laRaw,
        laInfo.editingInfo?.dataLastEditDate ? new Date(laInfo.editingInfo.dataLastEditDate).toISOString() : null),
      ppd: source('LADOT Preferential Parking Districts', LA_PPD, ppdRaw.features.length, ppdRaw.features,
        ppdInfo.rowsUpdatedAt ? new Date(ppdInfo.rowsUpdatedAt * 1000).toISOString() : null,
        'District outlines only; LADOT does not publish the hours'),
    },
    weho: {
      sweeping: source('West Hollywood street sweeping', WEHO_SWEEPING, sweepCount, sweeping, null,
        "Traced from the city's street sweeping maps, last updated Jan 24, 2008"),
      permits: source('West Hollywood residential permit hours', WEHO_PERMITS, permits.length, permits, null),
      lookup: source('West Hollywood address lookup (cross-check)', WEHO_LOOKUP, lookup.length, lookup, null),
      centerlines: source('West Hollywood street centerlines', WEHO_CENTERLINES, centerlines.length, centerlines, null),
    },
    checks,
  };

  for (const line of checks) console.log(line);
  for (const line of weho.report.filter((r) => r.includes('merged'))) console.log(line);

  const unchanged = prev
    && prev.la.sweeping.hash === meta.la.sweeping.hash
    && prev.la.ppd?.hash === meta.la.ppd.hash
    && (['sweeping', 'permits', 'lookup', 'centerlines'] as const).every((k) => prev.weho[k].hash === meta.weho[k].hash);
  if (unchanged && !process.env.FORCE_WRITE) {
    console.log('No change in either city\'s data.');
    return;
  }

  await mkdir(OUT, { recursive: true });
  const collection = (features: CurbFeature[]): CurbCollection => ({ type: 'FeatureCollection', features });
  await writeFile(new URL('la.json', OUT), JSON.stringify(collection(la)));
  await writeFile(new URL('la-ppd.json', OUT), JSON.stringify(ppdOutlines(ppds)));
  await writeFile(new URL('weho.json', OUT), JSON.stringify(collection(weho.curbs)));
  await writeFile(new URL('meta.json', OUT), JSON.stringify(meta, null, 1) + '\n');
  console.log('Wrote public/data/la.json, weho.json, meta.json');
}

main().catch((e) => {
  console.error(`Refresh failed: ${e instanceof Error ? e.message : e}`);
  process.exit(1);
});
