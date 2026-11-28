import laHolidays from '../../config/holidays.la.json' with { type: 'json' };
import wehoHolidays from '../../config/holidays.weho.json' with { type: 'json' };
import {
  dayFromYMD, dayOfMoment, formatDay, formatMoment, formatTime, formatTimeRange, isoDate, laNow, minutesOfMoment, moment,
  weekdayOf, ymd, WEEKDAY_SHORT, MINUTES_PER_DAY,
} from '../engine/calendar.ts';
import { HolidayCalendar, type HolidayConfig } from '../engine/holidays.ts';
import { describeSchedule } from '../engine/schedule.ts';
import type { Stay, SweepEvent } from '../engine/sweeps.ts';
import { sweepLabel, type Status, type Verdict } from '../engine/verdict.ts';
import { toLonLat, type LonLat } from '../sources/geo.ts';
import type { CurbCollection, CurbProps, DataMeta } from '../sources/model.ts';
import { distanceTo, evaluate, HERE_M, nearby, stayLength, type Evaluation, type Item } from './evaluate.ts';
import { COLORS, MapView } from './map.ts';
import { searchPlaces, type Place } from './search.ts';
import { loadSettings, saveSettings, type Settings } from './store.ts';

const DEFAULT_SPOT: LonLat = [-118.3617, 34.0905]; // Fairfax Ave & Santa Monica Blvd
const STATUS_WORD: Record<Status, string> = { clear: 'Clear', swept: 'Swept', check: 'Check', blocked: 'Permit only', nodata: 'No data' };
const SEVENTY_TWO_HOURS = 72 * 60;
const END_OF_DAY = MINUTES_PER_DAY - 1;
const TIME_PRESETS: [number, string][] = [[480, '8 am'], [720, 'Noon'], [1080, '6 pm'], [1260, '9 pm'], [END_OF_DAY, 'End of day']];
const PICKER_DAYS = 14;

/** The full key, in the color sheet. The pill on the map shows the first four. */
const LEGEND: { status: Status; title: string; text: string; dashed?: boolean }[] = [
  { status: 'clear', title: 'Clear', text: 'No sweep during your whole stay, and no permit rule against you.' },
  { status: 'check', title: 'Check', text: 'Probably fine, but something is uncertain. Tap the curb for the reason.' },
  { status: 'swept', title: 'Swept', text: "Swept while you're parked. West Hollywood curbs are dashed and labeled with the day.", dashed: true },
  { status: 'blocked', title: 'Permit only', text: "Another district's permit hours overlap your stay." },
  { status: 'nodata', title: 'No data', text: 'The city has no schedule for this block.' },
];
const KEY_WORD: Partial<Record<Status, string>> = { clear: 'Clear', check: 'Check', swept: 'Swept', blocked: 'Permit' };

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

function timeWord(mins: number): string {
  return mins === END_OF_DAY ? 'end of day' : formatTime(mins);
}

function returnLabel(m: number): string {
  return `${formatDay(dayOfMoment(m))} · ${timeWord(minutesOfMoment(m))}`;
}

function distWord(d: number): string {
  return d <= HERE_M ? 'Here' : `${Math.round(d / 10) * 10} m`;
}

function eventDay(e: SweepEvent): string {
  return formatDay(dayOfMoment(e.start));
}

function eventHours(e: SweepEvent): string {
  const start = minutesOfMoment(e.start);
  return formatTimeRange(start, start + (e.end - e.start));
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
    this.end = saved && saved > now + 30 ? saved : moment(dayOfMoment(now) + 1, END_OF_DAY);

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
    this.renderKey();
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

  /** Move the return to `day` at `mins`, never to or before the start. */
  private tryEnd(day: number, mins: number): void {
    const start = this.stay().start;
    if (moment(day, mins) <= start) mins = END_OF_DAY;
    if (moment(day, mins) <= start) return;
    this.setEnd(moment(day, mins));
  }

  private select(key: string | null): void {
    this.mapView.select(key, this.selected);
    this.selected = key;
    $('stay-view').hidden = key !== null;
    $('detail-view').hidden = key === null;
    $('sheet-body').scrollTop = 0;
    if (key) this.renderDetail(key);
  }

  private setOpen(open: boolean): void {
    $('sheet').classList.toggle('open', open);
    const handle = $('sheet-handle');
    handle.setAttribute('aria-expanded', String(open));
    handle.setAttribute('aria-label', open ? 'Show less' : 'Show more');
    if (!open) $('sheet-body').scrollTop = 0;
  }

  // ---------- controls

  private wireControls(): void {
    const sheet = $('sheet');
    const handle = $('sheet-handle');
    // Tap the handle to toggle; swipe it up or down to open or close.
    let downY: number | null = null;
    let swiped = false;
    handle.addEventListener('pointerdown', (e) => { downY = e.clientY; swiped = false; handle.setPointerCapture(e.pointerId); });
    handle.addEventListener('pointerup', (e) => {
      if (downY === null) return;
      const dy = e.clientY - downY;
      downY = null;
      if (Math.abs(dy) > 24) { swiped = true; this.setOpen(dy < 0); }
    });
    handle.addEventListener('click', () => { if (!swiped) this.setOpen(!sheet.classList.contains('open')); swiped = false; });
    $('answer-more').addEventListener('click', () => this.setOpen(true));
    $('back').addEventListener('click', () => this.select(null));

    for (const id of ['answer-list', 'more-list']) {
      $(id).addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-key]');
        if (btn) { this.select(btn.dataset.key!); this.focusItem(btn.dataset.key!); }
      });
    }

    $('locate').addEventListener('click', () => this.locate());
    this.wireSearch();
    this.wireWhen();
    this.wireDialogs();
  }

  private wireWhen(): void {
    const dlg = $<HTMLDialogElement>('when');
    $('stay-row').addEventListener('click', () => {
      $('start-edit').hidden = true;
      $('end-date').hidden = true;
      $('end-time').hidden = true;
      this.renderWhen();
      dlg.showModal();
    });

    $('days').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-day]');
      if (btn && !btn.disabled) this.tryEnd(Number(btn.dataset.day), minutesOfMoment(this.end));
    });
    $('times').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-min]');
      if (!btn || btn.disabled) return;
      if (btn.dataset.min === 'other') {
        const input = $<HTMLInputElement>('end-time');
        const mins = minutesOfMoment(this.end);
        input.value = `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
        input.hidden = false;
        input.focus();
        try { input.showPicker(); } catch { /* not supported everywhere */ }
        return;
      }
      const m = moment(dayOfMoment(this.end), Number(btn.dataset.min));
      if (m > this.stay().start) this.setEnd(m);
    });
    $<HTMLInputElement>('end-time').addEventListener('change', (e) => {
      const m = /^(\d{2}):(\d{2})/.exec((e.target as HTMLInputElement).value);
      if (!m) return;
      const at = moment(dayOfMoment(this.end), +m[1]! * 60 + +m[2]!);
      if (at > this.stay().start) this.setEnd(at);
      else this.toast('That time is before you park.');
    });

    $('later-date').addEventListener('click', () => {
      const input = $<HTMLInputElement>('end-date');
      input.value = isoDate(dayOfMoment(this.end));
      input.min = isoDate(dayOfMoment(this.stay().start));
      input.hidden = false;
      input.focus();
      try { input.showPicker(); } catch { /* not supported everywhere */ }
    });
    $<HTMLInputElement>('end-date').addEventListener('change', (e) => {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((e.target as HTMLInputElement).value);
      if (m) this.tryEnd(dayFromYMD(+m[1]!, +m[2]!, +m[3]!), minutesOfMoment(this.end));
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
      const start = this.stay().start;
      // A start after the old return pushes the return to the end of the next day.
      if (this.end <= start) this.setEnd(moment(dayOfMoment(start) + 1, END_OF_DAY));
      else this.recompute();
    });
    $('start-now').addEventListener('click', () => {
      this.start = null;
      $('start-edit').hidden = true;
      this.recompute();
    });
  }

  private wireDialogs(): void {
    const settings = $<HTMLDialogElement>('settings');
    const openSettings = () => {
      $<HTMLInputElement>('permit').value = this.settings.permit;
      $<HTMLSelectElement>('radius').value = String(this.settings.radius);
      this.renderDataInfo();
      settings.showModal();
    };
    $('open-settings').addEventListener('click', openSettings);
    $('permit-hint-open').addEventListener('click', () => { openSettings(); $('permit').focus(); });
    settings.addEventListener('close', () => {
      const permit = $<HTMLInputElement>('permit').value.trim().toUpperCase().replace(/\s+/g, '');
      const radius = Number($<HTMLSelectElement>('radius').value);
      const changed = permit !== this.settings.permit || radius !== this.settings.radius;
      this.settings.permit = permit;
      this.settings.radius = radius;
      saveSettings(this.settings);
      if (changed) this.recompute();
    });
    $('check-updates').addEventListener('click', () => this.checkForUpdates());

    $('map-key').addEventListener('click', () => $<HTMLDialogElement>('legend').showModal());

    // A tap on the dimmed backdrop closes any sheet.
    for (const dlg of document.querySelectorAll<HTMLDialogElement>('dialog')) {
      dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    }
  }

  /** The panel covers the bottom (phone) or left (desktop) of the map; keep the map's center out from under it. */
  private trackPanel(): void {
    const sheet = $('sheet');
    const update = () => {
      const r = sheet.getBoundingClientRect();
      const side = window.innerWidth >= 900;
      // On phones, leave room for the color key that sits above the sheet.
      this.mapView.setInsets({ top: 64, bottom: side ? 0 : window.innerHeight - r.top + 42, left: side ? r.right : 0 });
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
      (pos) => { btn.classList.remove('busy'); this.select(null); this.setSpot([pos.coords.longitude, pos.coords.latitude]); },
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

  private renderKey(): void {
    $('map-key').innerHTML = (Object.entries(KEY_WORD) as [Status, string][])
      .map(([s, word]) => `<span><i style="--c:${COLORS[s]}"></i>${word}</span>`).join('');
    $('legend-list').innerHTML = LEGEND.map(({ status, title, text, dashed }) =>
      `<li><i${dashed ? ' class="dashed"' : ''} style="--c:${COLORS[status]}"></i><span><b>${title}</b>${esc(text)}</span></li>`).join('');
  }

  private renderStay(): void {
    const stay = this.stay();
    $('end-label').textContent = `Until ${returnLabel(stay.end).replace(' · ', ', ')}`;
    $('stay-meta').textContent = `${this.start === null ? 'From now' : `From ${formatMoment(this.start)}`} · ${stayLength(stay)}`;
    $('warn72').hidden = stay.end - stay.start < SEVENTY_TWO_HOURS;
    $('permit-hint').hidden = this.settings.permit !== '';
    $('holidays').innerHTML = this.holidayNote(stay);

    const near = nearby(this.ev, this.spot, this.settings.radius);
    const order: Status[] = ['clear', 'swept', 'check', 'blocked', 'nodata'];
    $('summary').innerHTML = order.filter((s) => near.counts[s] > 0)
      .map((s) => `<span class="count"><i style="background:${COLORS[s]}"></i>${near.counts[s]} ${STATUS_WORD[s].toLowerCase()}</span>`).join('')
      || '<span class="count">Nothing mapped here</span>';
    $('radius-note').textContent = `within ${this.settings.radius} m of your pin`;

    const row = (x: { item: Item; dist: number }) =>
      `<li><button type="button" data-key="${esc(x.item.key)}"><i class="dot" style="background:${COLORS[x.item.status]}"></i>`
      + `<span><b>${esc(x.item.label)}</b><small>${esc(x.item.headline)}</small></span>`
      + `<em>${distWord(x.dist)}</em></button></li>`;
    const rows = (list: { item: Item; dist: number }[]) => list.map(row).join('');

    // Lead with the curb under the pin when there is one; otherwise with the best spot nearby.
    const hereKeys = new Set(near.here.map((x) => x.item.key));
    const best = near.best.filter((x) => !hereKeys.has(x.item.key));
    const fallback = near.fallback.filter((x) => !hereKeys.has(x.item.key));
    const spots = (n: number) => `${n} ${n === 1 ? 'spot' : 'spots'}`;
    let title: string, more: string, peek: typeof best, moreTitle: string, moreRows: typeof best;
    if (near.here.length) {
      title = 'At your pin';
      peek = near.here;
      more = best.length ? `${best.length} clear nearby` : 'Nearby';
      moreTitle = best.length ? 'Clear the whole time nearby' : fallback.length ? 'Nothing certain nearby. Worth checking:' : 'Nothing clear nearby';
      moreRows = best.length ? best.slice(0, 6) : fallback.slice(0, 5);
    } else if (best.length) {
      title = `${spots(best.length)} clear the whole time`;
      peek = best.slice(0, 1);
      more = best.length > 1 ? 'Show all' : 'More';
      moreTitle = best.length > 1 ? 'More clear spots' : '';
      moreRows = best.slice(1, 6);
    } else if (fallback.length) {
      title = 'Nothing certain nearby';
      peek = fallback.slice(0, 1);
      more = 'Show all';
      moreTitle = fallback.length > 1 ? 'Also worth checking' : '';
      moreRows = fallback.slice(1, 5);
    } else {
      title = 'Nothing clear nearby';
      peek = [];
      more = 'More';
      moreTitle = '';
      moreRows = [];
    }
    $('answer-title').textContent = title;
    $('answer-more').textContent = more;
    $('answer-list').innerHTML = rows(peek) || '<li class="empty">Try a shorter stay, a wider radius, or another spot.</li>';
    $('more-title').textContent = moreRows.length || near.here.length ? moreTitle : '';
    $('more-list').innerHTML = rows(moreRows) || (near.here.length ? '<li class="empty">Try a shorter stay, a wider radius, or another spot.</li>' : '');

    if ($<HTMLDialogElement>('when').open) this.renderWhen();
  }

  private renderWhen(): void {
    const stay = this.stay();
    const today = dayOfMoment(laNow());
    const startDay = dayOfMoment(stay.start);
    const endDay = dayOfMoment(stay.end);
    const mins = minutesOfMoment(this.end);
    $('when-sub').textContent = `${returnLabel(stay.end)} · ${stayLength(stay)}`;

    const days = Array.from({ length: PICKER_DAYS }, (_, i) => today + i);
    $('days').innerHTML = days.slice(0, 7).map((d) => `<span class="dow" aria-hidden="true">${WEEKDAY_SHORT[weekdayOf(d)]!.charAt(0)}</span>`).join('')
      + days.map((d) => {
        const cls = [d === startDay ? 'start' : '', d === endDay ? 'end' : '', d > startDay && d < endDay ? 'in' : ''].filter(Boolean).join(' ');
        const label = `${formatDay(d)}${d === today ? ', today' : ''}`;
        return `<button type="button" data-day="${d}"${cls ? ` class="${cls}"` : ''}${d < startDay ? ' disabled' : ''}`
          + ` aria-label="${label}" aria-pressed="${d === endDay}"><span>${ymd(d).day}</span></button>`;
      }).join('');

    const later = $('later-date');
    const beyond = endDay >= today + PICKER_DAYS;
    later.textContent = beyond ? formatDay(endDay) : 'Later date';
    later.classList.toggle('on', beyond);

    const presets = TIME_PRESETS.some(([m]) => m === mins) ? TIME_PRESETS : [...TIME_PRESETS, [mins, formatTime(mins)] as [number, string]].sort((a, b) => a[0] - b[0]);
    $('times').innerHTML = presets.map(([m, word]) => {
      const past = moment(endDay, m) <= stay.start;
      return `<button type="button" class="chip${m === mins ? ' on' : ''}" data-min="${m}" aria-pressed="${m === mins}"${past ? ' disabled' : ''}>${word}</button>`;
    }).join('') + '<button type="button" class="chip" data-min="other">Other time</button>';

    $('start-label').textContent = this.start === null ? `Starting now, ${formatTime(minutesOfMoment(stay.start))}` : `Starting ${formatMoment(this.start)}`;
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
    const stay = this.ev.stay;
    const sides = item.sides;
    const color = COLORS[item.status];
    const sideOf = (side: string | undefined) => (item.city === 'la' && side ? ` (${esc(side)})` : '');

    const last = sides.map(({ verdict }) => verdict.sweeps?.last).filter(Boolean).sort((a, b) => b!.end - a!.end)[0];
    const next = sides.map(({ verdict }) => verdict.sweeps?.next).filter(Boolean).sort((a, b) => a!.start - b!.start)[0];
    const during = sides.flatMap(({ verdict, curb }) => (verdict.sweeps?.during ?? []).map((e) => ({ e, side: curb.side })))
      .sort((a, b) => a.e.start - b.e.start);
    const skipped = sides.flatMap(({ verdict }) => verdict.sweeps?.skipped ?? []);
    const hasSchedule = sides.some(({ curb }) => curb.schedules.length > 0);

    // Three key facts: the sweep that matters, the permit situation, distance from the pin.
    const sweepStat = during[0]
      ? `<div class="bad"><dt>Swept</dt><dd>${esc(eventDay(during[0].e))}<small>${esc(eventHours(during[0].e))}</small></dd></div>`
      : next
        ? `<div><dt>Next sweep</dt><dd>${esc(eventDay(next))}<small>${esc(eventHours(next))}</small></dd></div>`
        : `<div><dt>Next sweep</dt><dd>${hasSchedule ? 'None soon' : 'No data'}<small>${hasSchedule ? 'for months' : 'no schedule'}</small></dd></div>`;
    const dist = distanceTo(item, this.spot);
    const stats = `<dl class="stats">${sweepStat}${this.permitStat(sides)}`
      + `<div><dt>Distance</dt><dd>${distWord(dist)}<small>${dist <= HERE_M ? 'at your pin' : 'from your pin'}</small></dd></div></dl>`;

    const sections: string[] = [];

    if (hasSchedule && (last || next || during.length || skipped.length)) {
      type Point = { at: number; cls: string; label: string; when: string; note?: string };
      const points: Point[] = [];
      if (last) points.push({ at: last.start, cls: '', label: 'Last sweep', when: sweepLabel(last) });
      points.push({ at: stay.start, cls: 'you', label: 'You park', when: this.start === null ? `Now, ${formatTime(minutesOfMoment(stay.start))}` : formatMoment(stay.start) });
      for (const { e, side } of during) points.push({ at: e.start, cls: 'bad', label: `Swept${sideOf(side)}`, when: sweepLabel(e) });
      for (const e of skipped) points.push({ at: e.start, cls: '', label: `Skipped: ${e.holiday!.name}`, when: sweepLabel(e) });
      points.push({ at: stay.end, cls: 'you', label: "You're back", when: returnLabel(stay.end).replace(' · ', ', ') });
      if (next) points.push({ at: next.start, cls: '', label: 'Next sweep', when: sweepLabel(next), note: next.holiday ? 'may be skipped: holiday not yet confirmed' : undefined });
      points.sort((a, b) => a.at - b.at);
      sections.push(`<h3 class="label">Your stay</h3><ol class="stayline" style="--c:${color}">${points.map((p) => {
        const seg = p.at >= stay.start && p.at < stay.end ? ' seg' : '';
        const cls = `${p.cls}${seg}`.trim();
        return `<li${cls ? ` class="${cls}"` : ''}><i></i><span>${esc(p.label)}</span><b>${esc(p.when)}${p.note ? `<small>${esc(p.note)}</small>` : ''}</b></li>`;
      }).join('')}</ol>`);
    }

    if (item.city === 'la' && sides.length > 1) {
      sections.push(`<h3 class="label">Each side</h3><ul class="sides">${sides.map(({ curb, verdict }) =>
        `<li><i class="dot" style="background:${COLORS[verdict.status]}"></i><span><b>${esc(curb.side ?? curb.label)}</b>${esc(verdict.headline)}</span></li>`).join('')}</ul>
        <p class="hint">The city's data doesn't say which side is which. The posted sign does.</p>`);
    }

    const schedules = sides.flatMap(({ curb }) => curb.schedules.map((s) => ({ s, side: curb.side })));
    if (schedules.length) {
      sections.push(`<h3 class="label">Schedule</h3><ul class="plain">${schedules.map(({ s, side }) =>
        `<li>${item.city === 'la' && side ? `${esc(side)}: ` : ''}${esc(describeSchedule(s))}<small>City wording: “${esc(s.text)}”</small></li>`).join('')}</ul>`);
    }

    const permit = sides.map(({ verdict }) => verdict.permit).find((p) => p != null);
    if (permit) sections.push(`<h3 class="label">Permit</h3><p>${esc(permit.reason)}</p>`);

    const reasons = [...new Set(sides.flatMap(({ verdict }) => verdict.reasons))].filter((r) => r !== item.headline);
    if (reasons.length) sections.push(`<h3 class="label">Worth knowing</h3><ul class="plain">${reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>`);

    sections.push(`<h3 class="label">Source</h3><p class="source">${esc(this.sourceLine(sides[0]!.curb))}</p>`);

    box.innerHTML = `
      <span class="pill" style="--c:${color}">${STATUS_WORD[item.status]}</span>
      <h2>${esc(item.label)}</h2>
      <p class="sub">${esc([item.detail, item.city === 'la' ? 'Los Angeles' : 'West Hollywood'].filter(Boolean).join(' · '))}</p>
      <p class="verdict">${esc(item.headline)}</p>
      ${stats}
      ${sections.join('')}`;
  }

  private permitStat(sides: { curb: CurbProps; verdict: Verdict }[]): string {
    const cell = (value: string, note: string) => `<div><dt>Permit</dt><dd>${esc(value)}<small>${esc(note)}</small></dd></div>`;
    const curb = sides[0]!.curb;
    if (curb.city === 'la') {
      const ppd = sides.map((s) => s.curb.laPpd).find(Boolean);
      return ppd ? cell(`PPD ${ppd}`, 'hours unpublished') : cell('No district', 'on LADOT map');
    }
    const permit = sides[0]!.verdict.permit;
    if (curb.permit === null) return cell('None listed', 'check the sign');
    if (!curb.permit || !permit) return cell('Unknown', 'no permit data');
    const note = permit.kind === 'blocked' ? 'not for you' : permit.kind === 'allowed' ? 'fine for this stay' : 'check the sign';
    return cell(curb.permit.district, note);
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
