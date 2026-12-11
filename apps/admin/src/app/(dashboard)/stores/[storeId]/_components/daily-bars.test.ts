import { describe, expect, it } from 'vitest';

import { dailyBars } from './daily-bars';

describe('a month of takings, a bar a day', () => {
  const now = new Date('2026-12-10T07:00:00Z');

  it('has a bar for every day, the quiet ones at zero', () => {
    const bars = dailyBars([], 3, now);
    expect(bars.map((bar) => bar.key)).toEqual(['2026-12-08', '2026-12-09', '2026-12-10']);
    expect(bars.every((bar) => bar.value === 0)).toBe(true);
    expect(bars[2]?.label).toBe('10 дек.');
  });

  it('puts an evening sale on its Tashkent day and adds up a day’s buckets', () => {
    const bars = dailyBars(
      [
        { at: '2026-12-08T19:30:00Z', value: 500 }, // 00:30 on the 9th in Tashkent
        { at: '2026-12-09T05:00:00Z', value: 200 },
        { at: '2026-12-08T10:00:00Z', value: 100 },
      ],
      3,
      now,
    );
    expect(bars.map((bar) => bar.value)).toEqual([100, 700, 0]);
  });
});
