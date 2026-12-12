/**
 * The bazaar's calendar. A day at the desk is Tashkent's, whatever zone the browser is in: a laptop
 * on UTC or a desk abroad still counts days, months and «сегодня» the way the stalls do.
 */
import { DEFAULT_TIMEZONE } from '@bazar/constants';

/** The bazaar's clock, not the browser's. */
export const DESK_ZONE = DEFAULT_TIMEZONE;

/** Tashkent keeps no summer time, so a day there is always this long. */
export const DAY_MS = 86_400_000;

/** «2026-12-10»: the day an instant falls on in Tashkent. Sorts and compares as text. */
export const deskDay = (at: Date): string =>
  at.toLocaleDateString('en-CA', { timeZone: DESK_ZONE });

/**
 * «2026-12-01»: the first of the month `at` falls in. On the 1st before 05:00 Tashkent a UTC clock
 * would still be in last month.
 */
export const deskMonthStart = (at: Date): string => `${deskDay(at).slice(0, 7)}-01`;

/** «10.12.2026»: a day in Tashkent, in full — a due date, say. */
export const deskDate = (at: Date): string =>
  at.toLocaleDateString('ru-RU', { timeZone: DESK_ZONE });

/** «12 дек.»: a day in Tashkent, short, for a chart's axis or beside an hour. */
export const deskShortDate = (at: Date): string =>
  at.toLocaleDateString('ru-RU', { timeZone: DESK_ZONE, day: 'numeric', month: 'short' });

/** The instant `days` days before `now`: where a «за N дней» window starts. */
export const daysBefore = (days: number, now: Date = new Date()): Date =>
  new Date(now.getTime() - days * DAY_MS);

/** One instant in each of the last `count` desk days, today's last: the bars of a daily chart. */
export const lastDeskDays = (count: number, now: Date = new Date()): Date[] =>
  Array.from({ length: count }, (_, i) => daysBefore(count - 1 - i, now));
