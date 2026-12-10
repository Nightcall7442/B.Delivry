import { ApiError } from '@bazar/api-client';
import type { SubstitutionAskDto } from '@bazar/types';
import { describe, expect, it } from 'vitest';

import {
  askCountdown,
  checkoutBillLimit,
  hasWeighedLines,
  isAskOpen,
  isSettledAskError,
  overrunChoices,
  substitutionAskSummary,
  upsertSubstitutionAsk,
} from './substitution-asks.js';

const NOW = Date.parse('2026-12-10T10:00:00Z');

const ask = (over: Partial<SubstitutionAskDto> = {}): SubstitutionAskDto => ({
  id: 'ask-1',
  orderItemId: 'item-1',
  fallback: 'REMOVE',
  answer: null,
  answeredBy: null,
  dueAt: '2026-12-10T10:02:41Z',
  answeredAt: null,
  createdAt: '2026-12-10T09:58:00Z',
  ...over,
});

describe('bill limit', () => {
  const lines = [
    { unit: 'KG' as const, total: 60_000_00 },
    { unit: 'PCS' as const, total: 20_000_00 },
  ];

  it('adds the share of the weighed lines only, rounded up', () => {
    expect(checkoutBillLimit(120_000_00, lines, 20)).toBe(132_000_00);
    expect(checkoutBillLimit(120_000_00, lines, 0)).toBe(120_000_00);
    expect(checkoutBillLimit(100, [{ unit: 'G', total: 333 }], 10)).toBe(134);
  });

  it('asks only when something is weighed', () => {
    expect(hasWeighedLines(lines)).toBe(true);
    expect(hasWeighedLines([{ unit: 'PCS' }])).toBe(false);
  });

  it('labels every choice', () => {
    expect(overrunChoices('ru').map((c) => c.label)).toEqual(['Не дороже', 'до +10%', 'до +20%']);
  });
});

describe('substitution questions', () => {
  it('is open while unanswered and before the deadline', () => {
    expect(isAskOpen(ask(), NOW)).toBe(true);
    expect(isAskOpen(ask({ answer: 'REPLACE' }), NOW)).toBe(false);
    expect(isAskOpen(ask({ dueAt: '2026-12-10T09:59:59Z' }), NOW)).toBe(false);
  });

  it('counts down in minutes and seconds', () => {
    expect(askCountdown('2026-12-10T10:02:41Z', NOW)).toBe('2:41');
    expect(askCountdown('2026-12-10T09:00:00Z', NOW)).toBe('0:00');
  });

  it('replaces a known question and appends a new one, without the event order id', () => {
    const settled = { ...ask({ answer: 'REPLACE', answeredBy: 'customer' }), orderId: 'o-1' };
    expect(upsertSubstitutionAsk([ask()], settled)).toEqual([
      ask({ answer: 'REPLACE', answeredBy: 'customer' }),
    ]);
    expect(upsertSubstitutionAsk([ask()], ask({ id: 'ask-2' }))).toHaveLength(2);
  });

  it('sums up a settled line in the customer words', () => {
    expect(
      substitutionAskSummary(ask({ answer: 'REPLACE', answeredBy: 'customer' }), 'Укроп', 'ru'),
    ).toBe('Укроп: заменили похожим (ваш ответ)');
    expect(substitutionAskSummary(ask({ dueAt: '2026-12-10T09:00:00Z' }), 'Укроп', 'ru')).toBe(
      'Укроп: убрали (время вышло)',
    );
  });

  it('reads a 409 as already settled', () => {
    expect(isSettledAskError(new ApiError(409, { code: 'CONFLICT', message: 'x' }))).toBe(true);
    expect(isSettledAskError(new ApiError(500, { code: 'X', message: 'x' }))).toBe(false);
  });
});
