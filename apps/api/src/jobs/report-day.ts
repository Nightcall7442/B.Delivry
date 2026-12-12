/**
 * Which Tashkent day a nightly job is about, worked out when it runs.
 */
import { localDateKey, startOfLocalDay } from '@bazar/utils';

/** Tashkent keeps UTC+5 all year: every local day is 24 hours. */
const DAY_MS = 86_400_000;

export interface ReportDay {
  /** «2026-12-11». */
  day: string;
  /** Local midnight that starts it, and the last moment before the next one. */
  from: Date;
  to: Date;
}

/**
 * The day named in the payload (a run by hand, `date: '2026-12-11'`), else the local day that ended
 * last. The schedule names no day on purpose: a date fixed when the schedule was registered is the
 * day the process booted, and the same frozen date would be reported on every night after. The
 * nightly jobs fire just after midnight, and a retry hours later still means yesterday.
 */
export function reportDay(date: string | undefined, now: Date = new Date()): ReportDay {
  const from =
    date !== undefined
      ? startOfLocalDay(new Date(date))
      : new Date(startOfLocalDay(now).getTime() - DAY_MS);
  if (Number.isNaN(from.getTime())) throw new RangeError(`Not a day: ${date}`);
  return { day: localDateKey(from), from, to: new Date(from.getTime() + DAY_MS - 1) };
}
