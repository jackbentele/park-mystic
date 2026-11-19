import {
  dayFromYMD, isoDate, lastWeekdayOfMonth, nthWeekdayOfMonth, parseIsoDate, weekdayOf, ymd,
  SATURDAY, SUNDAY,
} from './calendar.ts';

// Holiday files live in config/holidays.<city>.json. A year listed under
// `verified` was checked against the city's own published list; every other
// year is projected from `rules` and marked unverified. The evaluator never
// calls a block clear because of an unverified holiday.

export type HolidayRule =
  | { name: string; type: 'fixed'; month: number; day: number }
  | { name: string; type: 'nth'; month: number; weekday: number; n: number }
  | { name: string; type: 'last'; month: number; weekday: number }
  | { name: string; type: 'dayAfter'; of: string };

export interface HolidayConfig {
  city: 'la' | 'weho';
  label: string;
  /** Saturday holidays move to Friday, Sunday ones to Monday. */
  observedShift: boolean;
  /** WeHo: "Changes in restrictions occur on both the holiday and the observed holiday." */
  keepActualDay: boolean;
  rules: HolidayRule[];
  verified: Record<string, {
    source: string;
    checked: string;
    dates: { date: string; name: string }[];
  }>;
}

export interface Holiday {
  day: number;
  name: string;
  verified: boolean;
}

export class HolidayCalendar {
  readonly city: HolidayConfig['city'];
  private readonly byDay = new Map<number, Holiday>();
  private readonly verifiedYears: Set<number>;
  private readonly config: HolidayConfig;

  constructor(config: HolidayConfig, fromYear: number, toYear: number) {
    this.config = config;
    this.city = config.city;
    this.verifiedYears = new Set(Object.keys(config.verified).map(Number));
    for (const [year, entry] of Object.entries(config.verified)) {
      for (const { date, name } of entry.dates) {
        const day = parseIsoDate(date);
        if (ymd(day).year !== Number(year)) throw new Error(`${config.city} holiday ${date} filed under ${year}`);
        this.byDay.set(day, { day, name, verified: true });
      }
    }
    // Project one extra year each side: New Year's 2028 (a Saturday) is observed on Dec 31, 2027.
    for (let year = fromYear - 1; year <= toYear + 1; year++) {
      for (const h of projectYear(config, year)) {
        if (this.verifiedYears.has(ymd(h.day).year)) continue; // the verified list is authoritative
        if (!this.byDay.has(h.day)) this.byDay.set(h.day, h);
      }
    }
  }

  get(day: number): Holiday | undefined {
    return this.byDay.get(day);
  }

  isVerifiedYear(year: number): boolean {
    return this.verifiedYears.has(year);
  }

  get label(): string {
    return this.config.label;
  }

  list(fromDay: number, toDay: number): Holiday[] {
    return [...this.byDay.values()].filter((h) => h.day >= fromDay && h.day <= toDay).sort((a, b) => a.day - b.day);
  }
}

function ruleDay(rule: HolidayRule, year: number, resolved: Map<string, number>): number {
  switch (rule.type) {
    case 'fixed': return dayFromYMD(year, rule.month, rule.day);
    case 'nth': return nthWeekdayOfMonth(year, rule.month, rule.weekday, rule.n);
    case 'last': return lastWeekdayOfMonth(year, rule.month, rule.weekday);
    case 'dayAfter': {
      const base = resolved.get(rule.of);
      if (base === undefined) throw new Error(`Holiday rule "${rule.name}" refers to unknown "${rule.of}"`);
      return base + 1;
    }
  }
}

/** Holidays for one calendar year, computed from the rules (unverified). */
export function projectYear(config: HolidayConfig, year: number): Holiday[] {
  const out: Holiday[] = [];
  const actual = new Map<string, number>();
  for (const rule of config.rules) {
    const day = ruleDay(rule, year, actual);
    actual.set(rule.name, day);
    const wd = weekdayOf(day);
    let observed = day;
    if (config.observedShift && rule.type === 'fixed') {
      if (wd === SATURDAY) observed = day - 1;
      else if (wd === SUNDAY) observed = day + 1;
    }
    out.push({ day: observed, name: observed === day ? rule.name : `${rule.name} (observed)`, verified: false });
    if (observed !== day && config.keepActualDay) out.push({ day, name: rule.name, verified: false });
  }
  return out;
}

export function describeHoliday(h: Holiday): string {
  return `${h.name}, ${isoDate(h.day)}${h.verified ? '' : ' (not yet confirmed)'}`;
}
