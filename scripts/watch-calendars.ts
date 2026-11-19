// Prints, as JSON, the reminders the weekly job should open as GitHub issues:
//  - StreetsLA has posted a sweeping calendar for a year we haven't confirmed.
//  - It's December (or later) and next year's West Hollywood holidays aren't confirmed.
//  - A year has started with either city still unconfirmed.
// Confirming means reading the city's own list and adding the year under
// "verified" in config/holidays.<city>.json. Until then the app treats that
// year's holidays as projected and never shows a block as clear because of one.

import { readFileSync } from 'node:fs';
import { isoDate } from '../src/engine/calendar.ts';
import { projectYear, type HolidayConfig } from '../src/engine/holidays.ts';

const STREETSLA = 'https://streetsla.lacity.org/services/street-sweeping';
const WEHO_HOLIDAYS = 'https://www.weho.org/city-government/city-departments/public-works/parking-services/parking-enforcement#HolidayEnforcement';

const load = (city: string) => JSON.parse(readFileSync(new URL(`../config/holidays.${city}.json`, import.meta.url), 'utf8')) as HolidayConfig;
const la = load('la');
const weho = load('weho');

interface Reminder { title: string; body: string }
const out: Reminder[] = [];

const now = new Date();
const year = now.getUTCFullYear();
const month = now.getUTCMonth() + 1;

const projected = (config: HolidayConfig, y: number) =>
  projectYear(config, y).filter((h) => isoDate(h.day).startsWith(String(y)))
    .sort((a, b) => a.day - b.day).map((h) => `- ${isoDate(h.day)} ${h.name}`).join('\n');

// 1. New StreetsLA calendar posted.
try {
  const res = await fetch(STREETSLA, { headers: { 'User-Agent': 'park-mystic-calendar-check/1.0' }, signal: AbortSignal.timeout(60_000) });
  const html = await res.text();
  const found = new Map<number, string>();
  for (const m of html.matchAll(/href="([^"]*?Sweeping(\d{4})\.pdf)"/gi)) found.set(Number(m[2]), new URL(m[1]!, STREETSLA).href);
  for (const [y, url] of found) {
    if (y < year || la.verified[String(y)]) continue;
    out.push({
      title: `Confirm LA ${y} street sweeping holidays`,
      body: [
        `StreetsLA posted its ${y} calendar: ${url}`,
        '',
        'To confirm:',
        `1. Download it and render it: \`qlmanage -t -s 3200 -o . Sweeping${y}.pdf\` (macOS) or \`pdftoppm -png -r 200\`.`,
        `2. \`uv run --with pillow python -I scripts/extract-la-calendar.py Sweeping${y}.pdf.png ${y} > tests/fixtures/la-${y}-calendar.json\``,
        `3. Copy the black "City Holiday" dates into \`config/holidays.la.json\` under \`verified.${y}\`, and add a calendar test for ${y} like the 2026 one.`,
        '',
        `What the app projects until then:\n${projected(la, y)}`,
      ].join('\n'),
    });
  }
} catch (e) {
  console.error(`Couldn't check StreetsLA for a new calendar: ${e instanceof Error ? e.message : e}`);
}

// 2. WeHo publishes rules, not a dated calendar, and blocks scripts; ask a person in December.
const next = year + 1;
if (month === 12 && !weho.verified[String(next)]) {
  out.push({
    title: `Confirm West Hollywood ${next} holidays`,
    body: `Read the holiday table at ${WEHO_HOLIDAYS} (it blocks scripted access, so open it in a browser).\nIf the rules are unchanged, add these dates under \`verified.${next}\` in \`config/holidays.weho.json\`:\n\n${projected(weho, next)}`,
  });
}

// 3. The year has started and a city is still unconfirmed.
for (const [name, config] of [['LA', la], ['West Hollywood', weho]] as const) {
  if (!config.verified[String(year)]) {
    out.push({
      title: `${name} ${year} holidays are still unconfirmed`,
      body: `The app is using projected ${year} holidays for ${name}, so blocks that are only clear because of a holiday show as "Check". Confirm the list and add it under \`verified.${year}\`.`,
    });
  }
}

console.log(JSON.stringify(out));
