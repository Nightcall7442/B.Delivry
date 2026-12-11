import { describe, expect, it } from 'vitest';

import {
  daysBefore,
  deskDate,
  deskDay,
  deskMonthStart,
  deskShortDate,
  lastDeskDays,
} from './desk-day';

describe('the desk counts days in Tashkent', () => {
  it('puts an evening in UTC on the next Tashkent day', () => {
    // 19:30 UTC is 00:30 the next morning in Tashkent (UTC+5).
    expect(deskDay(new Date('2026-12-10T18:59:00Z'))).toBe('2026-12-10');
    expect(deskDay(new Date('2026-12-10T19:30:00Z'))).toBe('2026-12-11');
  });

  it('starts the month on the 1st in Tashkent, even while UTC is still in the last one', () => {
    expect(deskMonthStart(new Date('2026-11-30T20:00:00Z'))).toBe('2026-12-01');
    expect(deskMonthStart(new Date('2026-12-31T18:00:00Z'))).toBe('2026-12-01');
  });

  it('names a day short, in Russian, and in full — Tashkent’s, not the browser’s', () => {
    expect(deskShortDate(new Date('2026-12-10T19:30:00Z'))).toBe('11 дек.');
    expect(deskDate(new Date('2026-12-10T19:30:00Z'))).toBe('11.12.2026');
  });

  it('steps back whole days for a window and for a chart', () => {
    const now = new Date('2026-12-10T12:00:00Z');
    expect(daysBefore(3, now).toISOString()).toBe('2026-12-07T12:00:00.000Z');
    expect(lastDeskDays(3, now).map(deskDay)).toEqual(['2026-12-08', '2026-12-09', '2026-12-10']);
  });
});
