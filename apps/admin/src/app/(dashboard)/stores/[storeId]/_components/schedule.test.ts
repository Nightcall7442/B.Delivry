import { describe, expect, it } from 'vitest';

import { backwardDay, clock, minutesOf, scheduleOf, weekForm } from './schedule';

describe('the stall’s week in the form', () => {
  it('turns minutes into clock text and back', () => {
    expect(clock(510)).toBe('08:30');
    expect(clock(0)).toBe('00:00');
    expect(minutesOf('20:15')).toBe(1215);
  });

  it('reads the week Monday first, a day with no row closed', () => {
    const week = weekForm([{ weekday: 0, opensAt: 600, closesAt: 900, closed: false }]);
    expect(week.map((day) => day.weekday)).toEqual([1, 2, 3, 4, 5, 6, 0]);
    expect(week[0]).toEqual({ weekday: 1, opens: '08:00', closes: '20:00', closed: true });
    expect(week[6]).toEqual({ weekday: 0, opens: '10:00', closes: '15:00', closed: false });
  });

  it('gives back the rows it read', () => {
    const rows = [{ weekday: 3, opensAt: 480, closesAt: 1200, closed: false }];
    expect(scheduleOf(weekForm(rows)).find((row) => row.weekday === 3)).toEqual(rows[0]);
  });

  it('finds an open day that closes before it opens, and ignores closed ones', () => {
    const week = weekForm([]);
    expect(backwardDay(week)).toBeUndefined();
    const broken = week.map((day) =>
      day.weekday === 2 ? { ...day, closed: false, opens: '20:00', closes: '08:00' } : day,
    );
    expect(backwardDay(broken)?.weekday).toBe(2);
  });
});
