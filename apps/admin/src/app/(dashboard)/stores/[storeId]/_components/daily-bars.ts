import { deskDay, deskShortDate, lastDeskDays } from '@/lib/desk-day';

export interface DayBar {
  /** «2026-12-10»: the Tashkent day. */
  key: string;
  value: number;
  /** «10 дек.» */
  label: string;
}

/**
 * The last `count` days, today's last, each with what the report's buckets put in it — the quiet
 * days too, at zero. Days are Tashkent's on both sides: the bucket's instant and the bar it lands
 * in. A UTC key would put an evening's sales after 19:00 into the next day's bar.
 */
export function dailyBars(
  series: readonly { at: string; value: number }[],
  count: number,
  now: Date = new Date(),
): DayBar[] {
  const byDay = new Map<string, number>();
  for (const point of series) {
    const key = deskDay(new Date(point.at));
    byDay.set(key, (byDay.get(key) ?? 0) + point.value);
  }
  return lastDeskDays(count, now).map((at) => {
    const key = deskDay(at);
    return { key, value: byDay.get(key) ?? 0, label: deskShortDate(at) };
  });
}
