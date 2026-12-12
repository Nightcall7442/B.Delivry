import { describe, expect, it } from 'vitest';

import { deskTime } from './labels';

describe('a deadline as the desk reads it', () => {
  // 12:00 in Tashkent (UTC+5).
  const now = new Date('2026-12-10T07:00:00Z');

  it('names the morning: today bare, tomorrow and yesterday by word, else the date', () => {
    expect(deskTime('2026-12-10T04:00:00Z', now)).toBe('09:00');
    expect(deskTime('2026-12-11T04:00:00Z', now)).toBe('завтра, 09:00');
    expect(deskTime('2026-12-09T04:00:00Z', now)).toBe('вчера, 09:00');
    expect(deskTime('2026-12-12T04:00:00Z', now)).toBe('12 дек., 09:00');
  });

  it('counts days in Tashkent: 20:00 UTC is already tomorrow there', () => {
    expect(deskTime('2026-12-10T20:00:00Z', now)).toBe('завтра, 01:00');
  });
});
