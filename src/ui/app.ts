import laHolidays from '../../config/holidays.la.json' with { type: 'json' };
import wehoHolidays from '../../config/holidays.weho.json' with { type: 'json' };
import {
  dayFromYMD, dayOfMoment, formatDay, formatMoment, formatTime, isoDate, laNow, minutesOfMoment, moment, weekdayOf, ymd,
  WEEKDAY_SHORT, MINUTES_PER_DAY,
} from '../engine/calendar.ts';
import { HolidayCalendar, type HolidayConfig } from '../engine/holidays.ts';
import { describeSchedule } from '../engine/schedule.ts';
import type { Stay } from '../engine/sweeps.ts';
import { sweepLabel, type Status, type Verdict } from '../engine/verdict.ts';
import { toLonLat, type LonLat } from '../sources/geo.ts';
import type { CurbCollection, CurbProps, DataMeta } from '../sources/model.ts';
import { evaluate, nearby, stayLength, type Evaluation, type Item } from './evaluate.ts';
import { COLORS, MapView } from './map.ts';
import { searchPlaces, type Place } from './search.ts';
import { loadSettings, saveSettings, type Settings } from './store.ts';

const DEFAULT_SPOT: LonLat = [-118.3617, 34.0905]; // Fairfax Ave & Santa Monica Blvd
const STATUS_WORD: Record<Status, string> = { clear: 'Clear', swept: 'Swept', check: 'Check', blocked: 'Permit only', nodata: 'No data' };
const SEVENTY_TWO_HOURS = 72 * 60;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function toInput(m: number): string {
  return `${isoDate(dayOfMoment(m))}T${String(Math.floor(minutesOfMoment(m) / 60)).padStart(2, '0')}:${String(minutesOfMoment(m) % 60).padStart(2, '0')}`;
}

function fromInput(v: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v);
  if (!m) return null;
  return moment(dayFromYMD(+m[1]!, +m[2]!, +m[3]!), +m[4]! * 60 + +m[5]!);
}

function returnLabel(m: number): string {
  const mins = minutesOfMoment(m);
  return `${formatDay(dayOfMoment(m))} · ${mins === MINUTES_PER_DAY - 1 ? 'end of day' : formatTime(mins)}`;
}

export class App {
  private settings: Settings = loadSettings();
  private mapView!: MapView;
  private la!: CurbCollection;
  private weho!: CurbCollection;
  private meta!: DataMeta;
  private cal!: { la: HolidayCalendar; weho: HolidayCalendar };
  private ev!: Evaluation;
  private spot: LonLat = this.settings.spot ?? DEFAULT_SPOT;
  /** null start = "now", kept current every minute. */
  private start: number | null = null;
  private end = 0;
  private selected: string | null = null;

  async boot(): Promise<void> {
    this.mapView = new MapView($('map'), this.spot, {
      onPick: (key) => this.select(key),
      onEmptyTap: (p) => { this.select(null); this.setSpot(p, false); },
    });

    const now = laNow();
    const saved = this.settings.end;
    this.end = saved && saved > now + 30 ? saved : moment(dayOfMoment(now) + 1, MINUTES_PER_DAY - 1);

    const base = import.meta.env.BASE_URL;
    const get = (f: string) => fetch(`${base}data/${f}`).then((r) => { if (!r.ok) throw new Error(`${f}: HTTP ${r.status}`); return r.json(); });
    let ppd: GeoJSON.FeatureCollection;
    try {
      [this.la, this.weho, this.meta, ppd] = await Promise.all([get('la.json'), get('weho.json'), get('meta.json'), get('la-ppd.json')]);
      const year = ymd(dayOfMoment(now)).year;
      this.cal = {
        la: new HolidayCalendar(laHolidays as HolidayConfig, year - 1, year + 2),
        weho: new HolidayCalendar(wehoHolidays as HolidayConfig, year - 1, year + 2),
      };
    } catch (e) {
      $('stay-view').innerHTML = `<p class="error">Couldn't load the parking data (${esc(String(e instanceof Error ? e.message : e))}). Check your connection and reload.</p>`;
      return;
    }

    if (import.meta.env.DEV) (window as unknown as { pm: App }).pm = this; // console access while developing

    // Answer first; the map catches up when its style and tiles arrive.
    this.wireControls();
    this.trackPanel();
    this.recompute();
    setInterval(() => { if (this.start === null) this.recompute(); }, 60_000);

    await this.mapView.load(this.la, this.weho, ppd);
    this.mapView.map.jumpTo({ center: this.spot });
    this.mapView.show(this.ev);
    if (this.selected) this.mapView.select(this.selected, null);
  }

  // ---------- state

  private stay(): Stay {
    const start = this.start ?? laNow();
    return { start, end: Math.max(this.end, start + 1) };
  }

  private recompute(): void {
    this.ev = evaluate({ la: this.la, weho: this.weho }, this.cal, this.stay(), this.settings.permit);
    this.mapView.show(this.ev);
    this.renderStay();
    if (this.selected) this.renderDetail(this.selected);
  }

  private setSpot(p: LonLat, fly = true): void {
    this.spot = p;
    this.settings.spot = p;
    saveSettings(this.settings);
    this.mapView.setPin(p, fly);
    this.renderStay();
  }

  private setEnd(m: number): void {
    this.end = m;
    this.settings.end = m;
    saveSettings(this.settings);
    this.recompute();
  }

  private select(key: string | null): void {
    this.mapView.select(key, this.selected);
    this.selected = key;
    $('stay-view').hidden = key !== null;
    $('detail-view').hidden = key === null;
    $('sheet').classList.remove('collapsed');
    if (key) this.renderDetail(key);
  }

  // ---------- controls

  private wireControls(): void {
    $('sheet-handle').addEventListener('click', () => $('sheet').classList.toggle('collapsed'));
    $('back').addEventListener('click', () => this.select(null));

    $('chips').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-day]');
      if (!btn) return;
      if (btn.dataset.day === 'pick') {
        const input = $<HTMLInputElement>('end-input');
        input.value = toInput(this.end);
        $('end-edit').hidden = false;
        input.focus();
        try { input.showPicker(); } catch { /* not supported everywhere */ }
        return;
      }
      const day = Number(btn.dataset.day);
      this.setEnd(moment(day, minutesOfMoment(this.end)));
    });
    $<HTMLInputElement>('end-input').addEventListener('change', (e) => {
      const m = fromInput((e.target as HTMLInputElement).value);
      if (m !== null) this.setEnd(m);
    });
    $<HTMLSelectElement>('end-time').addEventListener('change', (e) => {
      const mins = Number((e.target as HTMLSelectElement).value);
      this.setEnd(moment(dayOfMoment(this.end), mins));
    });

    $('start-change').addEventListener('click', () => {
      const input = $<HTMLInputElement>('start-input');
      input.value = toInput(this.start ?? laNow());
      $('start-edit').hidden = false;
      input.focus();
    });
    $<HTMLInputElement>('start-input').addEventListener('change', (e) => {
      const m = fromInput((e.target as HTMLInputElement).value);
      this.start = m !== null && m > laNow() + 5 ? m : null;
      this.recompute();
    });
    $('start-now').addEventListener('click', () => {
      this.start = null;
      $('start-edit').hidden = true;
      this.recompute();
    });

    $('best').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-key]');
      if (btn) { this.select(btn.dataset.key!); this.focusItem(btn.dataset.key!); }
    });

    $('locate').addEventListener('click', () => this.locate());
    this.wireSearch();
    this.wireSettings();
  }

  /** The panel covers the bottom (phone) or left (desktop) of the map; keep the map's center out from under it. */
  private trackPanel(): void {
    const sheet = $('sheet');
    const update = () => {
      const r = sheet.getBoundingClientRect();
      const side = window.innerWidth >= 900;
      this.mapView.setInsets({ top: 64, bottom: side ? 0 : window.innerHeight - r.top, left: side ? r.right : 0 });
    };
    new ResizeObserver(update).observe(sheet);
    window.addEventListener('resize', update);
    update();
  }

  private locate(): void {
    const btn = $('locate');
    if (!('geolocation' in navigator)) return;
    btn.classList.add('busy');
    navigator.geolocation.getCurrentPosition(
      (pos) => { btn.classList.remove('busy'); this.setSpot([pos.coords.longitude, pos.coords.latitude]); },
      (err) => { btn.classList.remove('busy'); this.toast(err.code === err.PERMISSION_DENIED ? 'Location is off for this site. Search for an address instead.' : "Couldn't get your location."); },
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 30_000 },
    );
  }

  private wireSearch(): void {
    const input = $<HTMLInputElement>('q');
    const list = $<HTMLUListElement>('results');
    let timer = 0;
    let ctrl: AbortController | null = null;
    let places: Place[] = [];
    const close = () => { list.hidden = true; list.innerHTML = ''; };

    input.addEventListener('input', () => {
      clearTimeout(timer);
      const q = input.value.trim();
      if (q.length < 3) { close(); return; }
      timer = window.setTimeout(async () => {
        ctrl?.abort();
        ctrl = new AbortController();
        try {
          places = await searchPlaces(q, this.spot, ctrl.signal);
          list.innerHTML = places.length
            ? places.map((p, i) => `<li role="option"><button type="button" data-i="${i}"><b>${esc(p.name)}</b><small>${esc(p.context)}</small></button></li>`).join('')
            : '<li class="empty">No matches in the LA area</li>';
          list.hidden = false;
        } catch (e) {
          if ((e as Error).name !== 'AbortError') { list.innerHTML = '<li class="empty">Search is unavailable right now</li>'; list.hidden = false; }
        }
      }, 250);
    });
    list.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-i]');
      if (!btn) return;
      const place = places[Number(btn.dataset.i)]!;
      input.value = place.name;
      input.blur();
      close();
      this.select(null);
      this.setSpot(place.at);
    });
    $('search').addEventListener('submit', (e) => {
      e.preventDefault();
      list.querySelector<HTMLButtonElement>('button[data-i]')?.click();
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { close(); input.blur(); } });
    document.addEventListener('click', (e) => { if (!(e.target as HTMLElement).closest('#search')) close(); });
  }

  private wireSettings(): void {
    const dlg = $<HTMLDialogElement>('settings');
    const open = () => {
      $<HTMLInputElement>('permit').value = this.settings.permit;
      $<HTMLSelectElement>('radius').value = String(this.settings.radius);
      this.renderDataInfo();
      dlg.showModal();
    };
    $('open-settings').addEventListener('click', open);
    $('permit-hint-open').addEventListener('click', () => { open(); $('permit').focus(); });
    $('settings-done').addEventListener('click', () => dlg.close());
    dlg.addEventListener('close', () => {
      const permit = $<HTMLInputElement>('permit').value.trim().toUpperCase().replace(/\s+/g, '');
      const radius = Number($<HTMLSelectElement>('radius').value);
      const changed = permit !== this.settings.permit || radius !== this.settings.radius;
      this.settings.permit = permit;
      this.settings.radius = radius;
      saveSettings(this.settings);
      if (changed) this.recompute();
    });
    $('check-updates').addEventListener('click', () => this.checkForUpdates());
  }

  private async checkForUpdates(): Promise<void> {
    const out = $('update-result');
    out.textContent = 'Checking…';
    try {
      const res = await fetch(`${this.meta.la.sweeping.url}?f=json`);
      const info = (await res.json()) as { editingInfo?: { dataLastEditDate?: number } };
      const live = info.editingInfo?.dataLastEditDate;
      const ours = this.meta.la.sweeping.lastEdited ? Date.parse(this.meta.la.sweeping.lastEdited) : null;
      if (!live) out.textContent = "LA's server didn't report an edit date.";
      else if (ours && live <= ours) out.textContent = `Up to date. LA last changed its routes ${new Date(live).toLocaleDateString()}.`;
      else out.textContent = `LA changed its routes on ${new Date(live).toLocaleDateString()}, after this copy. The weekly refresh will pick it up; until then, check signs.`;
    } catch {
      out.textContent = "Couldn't reach LA's server.";
    }
  }

  private toast(msg: string): void {
    const t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(Number(t.dataset.timer));
    t.dataset.timer = String(window.setTimeout(() => { t.hidden = true; }, 4000));
  }

  private focusItem(key: string): void {
    const item = this.ev.items.get(key);
    if (!item) return;
    const pts = item.shape.kind === 'line' ? item.shape.xy : item.shape.rings.flat();
    const ll = pts.map(toLonLat);
    const lons = ll.map((p) => p[0]), lats = ll.map((p) => p[1]);
    this.mapView.fitItem([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]]);
  }

  // ---------- rendering

  private renderStay(): void {
    const stay = this.stay();
    const now = laNow();
    const today = dayOfMoment(now);
    const endDay = dayOfMoment(this.end);

    const days = [today + 1, today + 2, today + 3, today + 4, today + 7];
    const label = (d: number, i: number) => (i === 0 ? 'Tomorrow' : i === 4 ? '1 week' : WEEKDAY_SHORT[weekdayOf(d)]);
    $('chips').innerHTML = days.map((d, i) => `<button type="button" class="chip${d === endDay ? ' on' : ''}" data-day="${d}">${label(d, i)}</button>`).join('')
      + `<button type="button" class="chip${days.includes(endDay) ? '' : ' on'}" data-day="pick">${days.includes(endDay) ? 'Other…' : esc(formatDay(endDay))}</button>`;

    $('end-label').textContent = returnLabel(stay.end);
    const timeSel = $<HTMLSelectElement>('end-time');
    const mins = minutesOfMoment(this.end);
    if (![...timeSel.options].some((o) => Number(o.value) === mins)) {
      timeSel.insertAdjacentHTML('beforeend', `<option value="${mins}">${esc(formatTime(mins))}</option>`);
    }
    timeSel.value = String(mins);
    $('start-label').textContent = this.start === null ? `Starting now, ${formatTime(minutesOfMoment(now))}` : `Starting ${formatMoment(this.start)}`;
    $('stay-length').textContent = stayLength(stay);
    $('warn72').hidden = stay.end - stay.start < SEVENTY_TWO_HOURS;
    $('permit-hint').hidden = this.settings.permit !== '';
    $('holidays').innerHTML = this.holidayNote(stay);

    const near = nearby(this.ev, this.spot, this.settings.radius);
    const order: Status[] = ['clear', 'swept', 'check', 'blocked', 'nodata'];
    $('summary').innerHTML = order.filter((s) => near.counts[s] > 0)
      .map((s) => `<span class="count"><i style="background:${COLORS[s]}"></i>${near.counts[s]} ${STATUS_WORD[s].toLowerCase()}</span>`).join('')
      || '<span class="count">Nothing mapped here</span>';
    $('radius-note').textContent = `within ${this.settings.radius} m of your spot`;

    const row = (item: Item, dist: number) =>
      `<li><button type="button" data-key="${esc(item.key)}"><i class="dot" style="background:${COLORS[item.status]}"></i>`
      + `<span><b>${esc(item.label)}</b><small>${esc(item.headline)}</small></span>`
      + `<em>${dist < 15 ? 'here' : `${Math.round(dist / 10) * 10} m`}</em></button></li>`;
    const best = near.best.slice(0, 6);
    if (best.length) {
      $('best-title').textContent = 'Clear the whole time';
      $('best').innerHTML = best.map((x) => row(x.item, x.dist)).join('');
    } else {
      $('best-title').textContent = near.fallback.length ? 'Nothing certain nearby. Worth checking:' : 'Nothing clear nearby';
      $('best').innerHTML = near.fallback.slice(0, 5).map((x) => row(x.item, x.dist)).join('')
        || `<li class="empty">Try a shorter stay, a wider radius, or another spot.</li>`;
    }
  }

  private holidayNote(stay: Stay): string {
    const from = dayOfMoment(stay.start), to = dayOfMoment(stay.end);
    const la = this.cal.la.list(from, to), weho = this.cal.weho.list(from, to);
    const byDay = new Map<number, { name: string; la: boolean; weho: boolean; verified: boolean }>();
    for (const h of la) byDay.set(h.day, { name: h.name, la: true, weho: false, verified: h.verified });
    for (const h of weho) {
      const e = byDay.get(h.day);
      if (e) { e.weho = true; e.verified &&= h.verified; } else byDay.set(h.day, { name: h.name, la: false, weho: true, verified: h.verified });
    }
    const weekday = (d: number) => weekdayOf(d) >= 1 && weekdayOf(d) <= 5;
    const parts = [...byDay.entries()].filter(([d]) => weekday(d)).sort((a, b) => a[0] - b[0]).map(([d, h]) => {
      const where = h.la && h.weho ? 'LA and WeHo' : h.la ? 'LA only' : 'WeHo only';
      return `${esc(formatDay(d))}: ${esc(h.name.replace(' (observed)', ''))}, no sweeping (${where})${h.verified ? '' : ', not yet confirmed'}`;
    });
    return parts.length ? `<b>Holidays:</b> ${parts.join('; ')}` : '';
  }

  private renderDetail(key: string): void {
    const item = this.ev.items.get(key);
    const box = $('detail');
    if (!item) { box.innerHTML = '<p>That spot is no longer in the data.</p>'; return; }
    const sides = item.sides;
    const sections: string[] = [];

    if (item.city === 'la' && sides.length > 1) {
      sections.push(`<h3>Each side</h3><ul class="sides">${sides.map(({ curb, verdict }) =>
        `<li><i class="dot" style="background:${COLORS[verdict.status]}"></i><span><b>${esc(curb.side ?? curb.label)}</b>${esc(verdict.headline)}</span></li>`).join('')}</ul>
        <p class="hint">The city's data doesn't say which side is which. The posted sign does.</p>`);
    }

    const schedules = sides.flatMap(({ curb }) => curb.schedules.map((s) => ({ s, side: curb.side })));
    if (schedules.length) {
      sections.push(`<h3>Schedule</h3><ul class="plain">${schedules.map(({ s, side }) =>
        `<li>${item.city === 'la' && side ? `${esc(side)}: ` : ''}${esc(describeSchedule(s))}<small>City wording: “${esc(s.text)}”</small></li>`).join('')}</ul>`);
    }

    const first = <T>(f: (v: Verdict) => T | null | undefined) => sides.map(({ verdict }) => f(verdict)).find((x) => x != null);
    const last = sides.map(({ verdict }) => verdict.sweeps?.last).filter(Boolean).sort((a, b) => b!.end - a!.end)[0];
    const next = sides.map(({ verdict }) => verdict.sweeps?.next).filter(Boolean).sort((a, b) => a!.start - b!.start)[0];
    const during = sides.flatMap(({ verdict, curb }) => (verdict.sweeps?.during ?? []).map((e) => ({ e, side: curb.side })));
    const timeline: string[] = [];
    if (last) timeline.push(`<li><span>Last sweep before you park</span>${esc(sweepLabel(last))}</li>`);
    for (const { e, side } of during) timeline.push(`<li class="bad"><span>Swept while you're parked${item.city === 'la' && side ? ` (${esc(side)})` : ''}</span>${esc(sweepLabel(e))}</li>`);
    const skipped = sides.flatMap(({ verdict }) => verdict.sweeps?.skipped ?? []);
    for (const e of skipped) timeline.push(`<li><span>Skipped for ${esc(e.holiday!.name)}</span>${esc(sweepLabel(e))}</li>`);
    if (next) timeline.push(`<li><span>Next sweep after you return</span>${esc(sweepLabel(next))}${next.holiday ? ' <small>(may be skipped: holiday not yet confirmed)</small>' : ''}</li>`);
    if (timeline.length) sections.push(`<h3>Timeline</h3><ul class="timeline">${timeline.join('')}</ul>`);

    const permit = first((v) => v.permit);
    const curb0 = sides[0]!.curb;
    if (permit) sections.push(`<h3>Permit</h3><p>${esc(permit.reason)}</p>`);

    const reasons = [...new Set(sides.flatMap(({ verdict }) => verdict.reasons))].filter((r) => r !== item.headline);
    if (reasons.length) sections.push(`<h3>Worth knowing</h3><ul class="plain">${reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>`);

    sections.push(`<h3>Source</h3><p class="source">${esc(this.sourceLine(curb0))}</p>`);

    box.innerHTML = `
      <span class="pill" style="--c:${COLORS[item.status]}">${STATUS_WORD[item.status]}</span>
      <h2>${esc(item.headline)}</h2>
      <p class="place"><b>${esc(item.label)}</b>${item.detail ? `<small>${esc(item.detail)}</small>` : ''}</p>
      ${sections.join('')}`;
  }

  private sourceLine(curb: CurbProps): string {
    const date = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'no date');
    if (curb.city === 'la') {
      const ppd = curb.laPpd ? ` Permit districts: LADOT map, ${date(this.meta.la.ppd.lastEdited)}.` : '';
      return `StreetsLA posted routes, edited ${date(this.meta.la.sweeping.lastEdited)}.${ppd} Holidays: ${this.holidayCoverage(this.cal.la)}.`;
    }
    return `West Hollywood sweeping map (traced from the city's Jan 2008 maps) and permit layer. Holidays: ${this.holidayCoverage(this.cal.weho)}.`;
  }

  private holidayCoverage(cal: HolidayCalendar): string {
    const year = ymd(dayOfMoment(laNow())).year;
    return [year, year + 1].map((y) => `${y} ${cal.isVerifiedYear(y) ? 'confirmed' : 'projected'}`).join(', ');
  }

  private renderDataInfo(): void {
    const m = this.meta;
    const date = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—');
    const rows = [
      ['LA sweeping routes', `${m.la.sweeping.records} records · edited ${date(m.la.sweeping.lastEdited)}`],
      ['LA permit districts', `${m.la.ppd.records} districts · ${date(m.la.ppd.lastEdited)} · no hours published`],
      ['WeHo sweeping', `${m.weho.sweeping.records} lines · city maps dated Jan 24, 2008`],
      ['WeHo permit hours', `${m.weho.permits.records} block sides`],
      ['LA holidays', this.holidayCoverage(this.cal.la)],
      ['WeHo holidays', this.holidayCoverage(this.cal.weho)],
      ['This copy', `made ${date(m.generated)}`],
    ];
    $('data-info').innerHTML = rows.map(([k, v]) => `<dt>${esc(k!)}</dt><dd>${esc(v!)}</dd>`).join('');
  }
}
