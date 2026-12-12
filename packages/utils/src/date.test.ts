import { describe, expect, it } from 'vitest';

import { localDateKey, nextLocalOccurrence, startOfLocalDay } from './date.js';

// Saturday 2026-09-12 07:30 Tashkent = 02:30 UTC.
const from = new Date('2026-09-12T02:30:00Z');

describe('nextLocalOccurrence', () => {
  it('lands on the coming slot the same day when it has not started', () => {
    expect(nextLocalOccurrence(6, 8, from).toISOString()).toBe('2026-09-12T03:00:00.000Z');
  });

  it('skips a week once the slot hour has passed', () => {
    expect(nextLocalOccurrence(6, 8, new Date('2026-09-12T03:00:00Z')).toISOString()).toBe(
      '2026-09-19T03:00:00.000Z',
    );
  });

  it('counts forward to another weekday', () => {
    // Monday 18:00 Tashkent = 13:00 UTC.
    expect(nextLocalOccurrence(1, 18, from).toISOString()).toBe('2026-09-14T13:00:00.000Z');
  });
});

describe('the local day', () => {
  it('turns over at Tashkent midnight, not at UTC midnight', () => {
    // 19:30 UTC on the 11th is 00:30 on the 12th in Tashkent; 18:59 UTC is still the 11th.
    expect(localDateKey(new Date('2026-12-11T19:30:00Z'))).toBe('2026-12-12');
    expect(localDateKey(new Date('2026-12-11T18:59:00Z'))).toBe('2026-12-11');
    expect(startOfLocalDay(new Date('2026-12-11T19:30:00Z')).toISOString()).toBe(
      '2026-12-11T19:00:00.000Z',
    );
  });
});
