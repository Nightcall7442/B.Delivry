/**
 * The confirm rules as a table: the same facts and policy always give the same verdict, every
 * objection is listed (not only the first), an objection beats waiting for money, and an unpaid
 * online order waits rather than going to a person.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ORDER_CONFIRM_POLICY,
  agreementStats,
  evaluateOrder,
  paymentReady,
} from '../../src/modules/automation/index.js';
import {
  orderConfirmPolicySchema,
  updatePolicySchema,
} from '../../src/modules/automation/schemas/index.js';
import type { OrderFacts } from '../../src/modules/automation/domain/order-policy.js';
import type { DecisionPair } from '../../src/modules/automation/domain/agreement.js';

const regular: OrderFacts = {
  total: 25_000_000,
  itemCount: 6,
  paymentMethod: 'CASH',
  paymentStatus: 'PENDING',
  deliveredOrders: 4,
  recentProblems: 0,
  grouped: false,
};
const policy = DEFAULT_ORDER_CONFIRM_POLICY;
const codes = (facts: Partial<OrderFacts>, override = {}) =>
  evaluateOrder({ ...regular, ...facts }, { ...policy, ...override }).reasons.map((r) => r.code);

describe('evaluateOrder', () => {
  it('confirms a regular customer’s ordinary cash order', () => {
    expect(evaluateOrder(regular, policy)).toEqual({ verdict: 'confirm', reasons: [] });
  });

  it.each([
    [{ total: 100_000_001 }, 'total_above_limit'],
    [{ itemCount: 31 }, 'too_many_items'],
    [{ deliveredOrders: 0 }, 'new_customer'],
    [{ recentProblems: 1 }, 'recent_problems'],
  ] as const)('sends %o to a person for %s', (facts, code) => {
    const verdict = evaluateOrder({ ...regular, ...facts }, policy);
    expect(verdict.verdict).toBe('review');
    expect(verdict.reasons.map((reason) => reason.code)).toEqual([code]);
  });

  it('names the number behind a reason', () => {
    expect(evaluateOrder({ ...regular, total: 150_000_000 }, policy).reasons).toEqual([
      { code: 'total_above_limit', actual: 150_000_000, limit: 100_000_000 },
    ]);
  });

  it('lists every objection at once', () => {
    expect(codes({ deliveredOrders: 0, itemCount: 40, total: 200_000_000 })).toEqual([
      'total_above_limit',
      'too_many_items',
      'new_customer',
    ]);
  });

  it('refuses a payment method the desk kept for itself', () => {
    expect(codes({ paymentMethod: 'INVOICE' }, { methods: ['CASH', 'CARD'] })).toEqual([
      'method_not_allowed',
    ]);
  });

  it('lets an unpaid online order wait for its money, and confirms it once held', () => {
    expect(evaluateOrder({ ...regular, paymentMethod: 'CARD' }, policy)).toEqual({
      verdict: 'wait',
      reasons: [{ code: 'awaiting_payment' }],
    });
    expect(
      evaluateOrder({ ...regular, paymentMethod: 'CARD', paymentStatus: 'AUTHORIZED' }, policy)
        .verdict,
    ).toBe('confirm');
  });

  it('puts an objection before the wait for money: that order is a person’s either way', () => {
    expect(
      evaluateOrder({ ...regular, paymentMethod: 'CARD', deliveredOrders: 0 }, policy).verdict,
    ).toBe('review');
  });

  it('treats no limit as no limit', () => {
    expect(codes({ total: 10 ** 12, itemCount: 499 }, { maxTotal: null, maxItems: null })).toEqual(
      [],
    );
  });
});

describe('paymentReady', () => {
  it('needs no money first for cash and credit, and held money for the rest', () => {
    expect(paymentReady('CASH', 'PENDING')).toBe(true);
    expect(paymentReady('INVOICE', 'PENDING')).toBe(true);
    expect(paymentReady('CARD', 'PENDING')).toBe(false);
    expect(paymentReady('ONLINE', 'FAILED')).toBe(false);
    expect(paymentReady('ONLINE', 'CAPTURED')).toBe(true);
  });
});

describe('the stored policy', () => {
  it('reads an empty row as the defaults: a new tenant starts in shadow', () => {
    expect(orderConfirmPolicySchema.parse({})).toEqual(DEFAULT_ORDER_CONFIRM_POLICY);
    expect(DEFAULT_ORDER_CONFIRM_POLICY.mode).toBe('shadow');
  });

  it('fills a rule the row was written without, and keeps the ones it has', () => {
    expect(orderConfirmPolicySchema.parse({ mode: 'live', maxTotal: null })).toMatchObject({
      mode: 'live',
      maxTotal: null,
      minDeliveredOrders: 1,
    });
  });

  it('refuses nonsense', () => {
    expect(() => orderConfirmPolicySchema.parse({ mode: 'yolo' })).toThrow();
    expect(() => orderConfirmPolicySchema.parse({ reviewMinutes: 0 })).toThrow();
    expect(() => orderConfirmPolicySchema.parse({ methods: ['BITCOIN'] })).toThrow();
  });

  it('takes a change as sent: a rule left out of a request is not filled with its default', () => {
    // Filled in, «switch to live» would quietly reset the limits and the fallback the desk set.
    expect(updatePolicySchema.parse({ orderConfirm: { mode: 'live' } })).toEqual({
      orderConfirm: { mode: 'live' },
    });
    expect(updatePolicySchema.parse({ sensors: {} })).toEqual({ sensors: {} });
    expect(() => updatePolicySchema.parse({ orderConfirm: { reviewMinutes: 0 } })).toThrow();
  });
});

describe('agreementStats', () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 10, 9, minute));
  const pair = (over: Partial<DecisionPair>): DecisionPair => ({
    verdict: 'confirm',
    reasons: [],
    readyAt: at(0),
    escalatedAt: null,
    humanVerdict: null,
    humanAt: null,
    ...over,
  });

  it('counts agreement, false confirms, needless reviews and the desk’s answer time', () => {
    const stats = agreementStats(
      [
        pair({ humanVerdict: 'confirm', humanAt: at(2) }),
        pair({ humanVerdict: 'confirm', humanAt: at(4) }),
        pair({ humanVerdict: 'cancel', humanAt: at(6) }),
        pair({
          verdict: 'review',
          reasons: [{ code: 'new_customer' }],
          humanVerdict: 'confirm',
          humanAt: at(10),
        }),
        pair({ verdict: 'review', reasons: [{ code: 'new_customer' }], escalatedAt: at(5) }),
        pair({ verdict: 'wait', reasons: [{ code: 'awaiting_payment' }], readyAt: null }),
      ],
      at(0),
    );
    expect(stats).toMatchObject({
      decisions: 6,
      verdicts: { confirm: 3, review: 2, wait: 1 },
      coverage: 3 / 5,
      checkedConfirms: 3,
      falseConfirms: 1,
      precision: 2 / 3,
      needlessReviews: 1,
      escalated: 1,
      // 2, 4, 6 and 10 minutes: the median of four is the mean of the middle two.
      medianAnswerSeconds: 300,
      readyForLive: false,
    });
    expect(stats.topReasons[0]).toEqual({ code: 'new_customer', count: 2 });
  });

  it('is ready for live only with enough checked verdicts and enough agreement', () => {
    const agreed = Array.from({ length: 30 }, () =>
      pair({ humanVerdict: 'confirm', humanAt: at(1) }),
    );
    expect(agreementStats(agreed, at(0)).readyForLive).toBe(true);
    expect(agreementStats(agreed.slice(1), at(0)).readyForLive).toBe(false);
    const oneWrongInTen = [
      ...agreed,
      ...Array.from({ length: 4 }, () => pair({ humanVerdict: 'cancel', humanAt: at(1) })),
    ];
    expect(agreementStats(oneWrongInTen, at(0)).readyForLive).toBe(false);
  });

  it('has no precision or coverage before there is anything to measure', () => {
    expect(agreementStats([], at(0))).toMatchObject({
      precision: null,
      coverage: null,
      medianAnswerSeconds: null,
    });
  });
});
