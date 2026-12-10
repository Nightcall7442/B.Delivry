import { ApiError } from '@bazar/api-client';
import type { SubstitutionAskDto } from '@bazar/types';
import { describe, expect, it } from 'vitest';

import {
  askCountdown,
  checkoutBillLimit,
  hasWeighedLines,
  isAskOpen,
  isSettledAskError,
  mergeAsks,
  overrunChoices,
  receiveAsk,
  receiveOrder,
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
  msLeft: 161_000,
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
  it('is open while unanswered, before the deadline and while the courier is buying', () => {
    expect(isAskOpen(ask(), 'PICKING_UP', NOW)).toBe(true);
    expect(isAskOpen(ask({ answer: 'REPLACE' }), 'PICKING_UP', NOW)).toBe(false);
    expect(isAskOpen(ask({ dueAt: '2026-12-10T09:59:59Z' }), 'PICKING_UP', NOW)).toBe(false);
    // The courier has left the stall (or the order was cancelled): the server takes no answer.
    expect(isAskOpen(ask(), 'PICKED_UP', NOW)).toBe(false);
    expect(isAskOpen(ask(), 'CANCELLED', NOW)).toBe(false);
  });

  it('counts the deadline on this device from what the server said was left', () => {
    // The phone is five minutes fast: `dueAt` read against it would already be past.
    const fastPhone = NOW + 5 * 60_000;
    const received = receiveAsk(ask(), fastPhone);
    expect(received.dueAt).toBe(new Date(fastPhone + 161_000).toISOString());
    expect(isAskOpen(received, 'PICKING_UP', fastPhone + 1_000)).toBe(true);
    // An answered question keeps its own times.
    const answered = ask({ answer: 'REMOVE', answeredBy: 'customer', msLeft: 0 });
    expect(receiveAsk(answered, fastPhone)).toBe(answered);
  });

  it('never lets an older unanswered copy undo an answer', () => {
    const answered = ask({ answer: 'REMOVE', answeredBy: 'customer', msLeft: 0 });
    expect(mergeAsks([answered], [ask()])).toEqual([answered]);
    expect(mergeAsks([ask()], [answered])).toEqual([answered]);
  });

  it('keeps a socket question a slower read did not have yet', () => {
    const order = {
      id: 'o-1',
      substitutionAsks: [ask({ id: 'ask-2', createdAt: '2026-12-10T09:59:00Z' })],
    };
    const read = receiveOrder(order, { id: 'o-1', substitutionAsks: [ask()] }, NOW);
    expect(read.substitutionAsks.map((row) => row.id)).toEqual(['ask-1', 'ask-2']);
    // An older API without the field reads as no questions, not a crash.
    const old: { id: string; substitutionAsks?: SubstitutionAskDto[] } = { id: 'o-1' };
    expect(receiveOrder(null, old, NOW).substitutionAsks).toEqual([]);
  });

  it('counts down in minutes and seconds', () => {
    expect(askCountdown('2026-12-10T10:02:41Z', NOW)).toBe('2:41');
    expect(askCountdown('2026-12-10T09:00:00Z', NOW)).toBe('0:00');
  });

  it('replaces a known question and appends a new one, without the event order id', () => {
    const settled = {
      ...ask({ answer: 'REPLACE', answeredBy: 'customer', msLeft: 0 }),
      orderId: 'o-1',
    };
    expect(upsertSubstitutionAsk([ask()], settled, NOW)).toEqual([
      ask({ answer: 'REPLACE', answeredBy: 'customer', msLeft: 0 }),
    ]);
    expect(upsertSubstitutionAsk([ask()], ask({ id: 'ask-2' }), NOW)).toHaveLength(2);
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
