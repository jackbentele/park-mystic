import { dayOfMoment, moment, MINUTES_PER_DAY } from './calendar.ts';
import type { Holiday, HolidayCalendar } from './holidays.ts';
import { occursOn, type Schedule } from './schedule.ts';

/** A parking stay in LA civil time (moments: day * 1440 + minutes). */
export interface Stay {
  start: number;
  end: number;
}

export interface SweepEvent {
  start: number;
  end: number;
  schedule: Schedule;
  /** Set when the day is a holiday. Unverified holidays may or may not cancel the sweep. */
  holiday?: Holiday;
}

export interface SweepCheck {
  /** Sweeps that will happen while the car is parked. */
  during: SweepEvent[];
  /** Sweeps during the stay that fall on a holiday nobody has confirmed yet. */
  maybeSkipped: SweepEvent[];
  /** Sweeps during the stay cancelled by a confirmed holiday. */
  skipped: SweepEvent[];
  /** The most recent sweep that ended before the stay began. */
  last: SweepEvent | null;
  /** The first sweep that starts after the stay ends: "clear until". */
  next: SweepEvent | null;
}

const HORIZON_DAYS = 120;

/**
 * Every sweep for these schedules that touches the stay, plus the nearest one on
 * each side of it. A sweep "touches" the stay when its window overlaps the stay
 * at all: parking at 9:30 for an 8–10 am sweep still gets a ticket.
 */
export function checkSweeps(schedules: Schedule[], holidays: HolidayCalendar, stay: Stay): SweepCheck {
  const result: SweepCheck = { during: [], maybeSkipped: [], skipped: [], last: null, next: null };
  const firstDay = dayOfMoment(stay.start) - HORIZON_DAYS;
  const lastDay = dayOfMoment(stay.end) + HORIZON_DAYS;

  for (const schedule of schedules) {
    const w = schedule.window ?? { start: 0, end: MINUTES_PER_DAY };
    for (let day = firstDay; day <= lastDay; day++) {
      if (!occursOn(schedule.rule, day)) continue;
      const holiday = holidays.get(day);
      const event: SweepEvent = { start: moment(day, w.start), end: moment(day, w.end), schedule, ...(holiday ? { holiday } : {}) };
      const overlaps = event.start < stay.end && event.end > stay.start;

      if (overlaps) {
        if (!holiday) result.during.push(event);
        else if (holiday.verified) result.skipped.push(event);
        else result.maybeSkipped.push(event);
        continue;
      }
      if (holiday?.verified) continue; // confirmed: no sweep that day
      if (event.end <= stay.start) {
        if (!result.last || event.end > result.last.end) result.last = event;
      } else if (event.start >= stay.end) {
        // Unverified holidays count here: assuming the sweep happens gives the earlier, safer "clear until".
        if (!result.next || event.start < result.next.start) result.next = event;
      }
    }
  }
  const byStart = (a: SweepEvent, b: SweepEvent) => a.start - b.start;
  result.during.sort(byStart);
  result.maybeSkipped.sort(byStart);
  result.skipped.sort(byStart);
  return result;
}
