import { formatDay, formatMoment, formatTimeRange, minutesOfMoment, dayOfMoment } from './calendar.ts';
import type { HolidayCalendar } from './holidays.ts';
import { checkPermit, type PermitVerdict, type PermitZone } from './permits.ts';
import type { Schedule } from './schedule.ts';
import { checkSweeps, type Stay, type SweepCheck, type SweepEvent } from './sweeps.ts';

export type City = 'la' | 'weho';

/** "Green means certain": anything short of certain is `check`, never `clear`. */
export type Status = 'clear' | 'swept' | 'check' | 'blocked' | 'nodata';

/** One side of a street (WeHo curb line) or one side-day of an LA route area. */
export interface Curb {
  id: string;
  city: City;
  label: string;
  schedules: Schedule[];
  /** Known problems with this record in the city's data. Any flag means `check`. */
  flags: string[];
  /**
   * WeHo: the permit zone on this block side, or null when the city's permit
   * layer has nothing here (time limits or meters may still apply).
   * undefined: no permit data loaded for this city.
   */
  permit?: PermitZone | null;
  /** LA Preferential Parking District this part of a route lies in. Hours aren't published. */
  laPpd?: string;
}

export interface Context {
  holidays: HolidayCalendar;
  stay: Stay;
  /** The user's residential permit, e.g. "8R". Empty for none. */
  myPermit: string;
  /** Optional memo: many curbs share a schedule, so their sweeps only need computing once per stay. */
  memo?: Map<string, SweepCheck>;
}

export interface Verdict {
  status: Status;
  headline: string;
  reasons: string[];
  sweeps: SweepCheck | null;
  permit: PermitVerdict | null;
}

export function sweepLabel(e: SweepEvent): string {
  const start = minutesOfMoment(e.start);
  const end = start + (e.end - e.start);
  return `${formatDay(dayOfMoment(e.start))}, ${formatTimeRange(start, end)}`;
}

export function judge(curb: Curb, ctx: Context): Verdict {
  const permit = curb.permit ? checkPermit(curb.permit, ctx.myPermit, ctx.stay) : null;
  if (permit?.kind === 'blocked') {
    return { status: 'blocked', headline: permit.reason, reasons: [permit.reason], sweeps: null, permit };
  }
  if (curb.schedules.length === 0) {
    return { status: 'nodata', headline: 'No sweeping schedule on file', reasons: curb.flags, sweeps: null, permit };
  }
  const memoKey = ctx.memo ? `${ctx.holidays.city}|${JSON.stringify(curb.schedules)}` : '';
  let sweeps = ctx.memo?.get(memoKey);
  if (!sweeps) {
    sweeps = checkSweeps(curb.schedules, ctx.holidays, ctx.stay);
    ctx.memo?.set(memoKey, sweeps);
  }
  const reasons: string[] = [];
  const first = sweeps.during[0];
  if (first) {
    const more = sweeps.during.length - 1;
    const headline = `Swept ${sweepLabel(first)}${more > 0 ? ` (+${more} more)` : ''}`;
    return { status: 'swept', headline, reasons: [...curb.flags], sweeps, permit };
  }

  for (const e of sweeps.maybeSkipped) {
    reasons.push(`Clear only if ${formatDay(dayOfMoment(e.start))} is a holiday (${e.holiday!.name}). ${ctx.holidays.label} hasn't confirmed it yet.`);
  }
  if (curb.laPpd) {
    reasons.push(`Inside LA permit district PPD ${curb.laPpd}. Signed blocks here are permit-only at posted hours, and LADOT doesn't publish the hours. A West Hollywood permit doesn't count.`);
  }
  reasons.push(...curb.flags);
  if (curb.permit === null && curb.city === 'weho') {
    reasons.push('No residential permit zone on file for this block. Check the posted signs for time limits or meters.');
  }

  const clearUntil = sweeps.next
    ? `Clear until ${formatMoment(sweeps.next.start)}${sweeps.next.holiday ? ' (or later, if that day turns out to be a holiday)' : ''}`
    : 'No sweep scheduled for months';

  if (reasons.length > 0) {
    return { status: 'check', headline: reasons[0]!, reasons, sweeps, permit };
  }
  return { status: 'clear', headline: clearUntil, reasons: [], sweeps, permit };
}

/**
 * LA records come one per side of the street, and the data doesn't say which
 * side is which. A route area is only clear when every side is clear.
 */
export function judgeSides(verdicts: Verdict[]): { status: Status; headline: string } {
  if (verdicts.length === 0) return { status: 'nodata', headline: 'No sweeping schedule on file' };
  const statuses = new Set(verdicts.map((v) => v.status));
  if (statuses.size === 1) {
    // Same answer on both sides. For "clear", report the side that gets swept first.
    const pick = [...verdicts].sort((a, b) => (a.sweeps?.next?.start ?? Infinity) - (b.sweeps?.next?.start ?? Infinity))[0]!;
    return { status: pick.status, headline: pick.headline };
  }
  const blocked = verdicts.find((v) => v.status === 'blocked');
  if (blocked) return { status: 'blocked', headline: blocked.headline };
  const swept = verdicts.find((v) => v.status === 'swept');
  if (swept && statuses.has('clear')) {
    return { status: 'check', headline: `One side is clear. The other is ${lowerFirst(swept.headline)}. The posted sign says which side is which.` };
  }
  const worst = swept ?? verdicts.find((v) => v.status === 'check') ?? verdicts.find((v) => v.status === 'nodata')!;
  return { status: 'check', headline: worst.headline };
}

function lowerFirst(s: string): string {
  return s.charAt(0).toLowerCase() + s.slice(1);
}
