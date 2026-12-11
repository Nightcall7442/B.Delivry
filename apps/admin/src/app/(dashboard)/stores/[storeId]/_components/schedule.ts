/**
 * The stall's week as the desk edits it: each day «08:00»–«20:00» or closed. The API counts minutes
 * from midnight and numbers days from Sunday; the form keeps clock text and the bazaar's own order.
 */
import type { StoreScheduleDto } from '@bazar/types';

/** A day as the API stores and takes it. */
type ScheduleRow = Pick<StoreScheduleDto, 'weekday' | 'opensAt' | 'closesAt' | 'closed'>;

/** Monday first, as the bazaar's week reads; the numbers are the API's (0 = Sunday). */
export const WEEK: readonly { weekday: number; label: string }[] = [
  { weekday: 1, label: 'Пн' },
  { weekday: 2, label: 'Вт' },
  { weekday: 3, label: 'Ср' },
  { weekday: 4, label: 'Чт' },
  { weekday: 5, label: 'Пт' },
  { weekday: 6, label: 'Сб' },
  { weekday: 0, label: 'Вс' },
];

export interface DayForm {
  weekday: number;
  opens: string;
  closes: string;
  closed: boolean;
}

/** «Пн» for 1: the day's name in the form. */
export const dayLabel = (weekday: number): string =>
  WEEK.find((day) => day.weekday === weekday)?.label ?? '';

/** 510 → «08:30». */
export const clock = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** «08:30» → 510. */
export const minutesOf = (value: string): number => {
  const [h, m] = value.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

/** The week as stored: a weekday with no row is closed, as the API reads it. */
export const weekForm = (schedule: readonly ScheduleRow[]): DayForm[] =>
  WEEK.map(({ weekday }) => {
    const row = schedule.find((entry) => entry.weekday === weekday);
    return row
      ? { weekday, opens: clock(row.opensAt), closes: clock(row.closesAt), closed: row.closed }
      : { weekday, opens: '08:00', closes: '20:00', closed: true };
  });

/** The form → the rows the API stores. */
export const scheduleOf = (week: readonly DayForm[]): ScheduleRow[] =>
  week.map((day) => ({
    weekday: day.weekday,
    opensAt: minutesOf(day.opens),
    closesAt: minutesOf(day.closes),
    closed: day.closed,
  }));

/** The first open day that does not open before it closes, or `undefined` when the week is sound. */
export const backwardDay = (week: readonly DayForm[]): DayForm | undefined =>
  week.find((day) => !day.closed && minutesOf(day.opens) >= minutesOf(day.closes));
