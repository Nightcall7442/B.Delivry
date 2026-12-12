/**
 * The courier collects at the door whatever is still unpaid: a cash order in cash, a card order by
 * the terminal, an online or balance order that was never paid in cash, an invoice never.
 */
import { describe, expect, it } from 'vitest';

import { dueAtDoor } from './door-payment.js';
import type { PaymentMethod, PaymentStatus } from './payment-methods.js';

const order = (paymentMethod: PaymentMethod, paymentStatus: PaymentStatus, total = 50_000_00) => ({
  paymentMethod,
  paymentStatus,
  total,
});

describe('dueAtDoor', () => {
  it('takes a cash order in cash and a card order by the terminal', () => {
    expect(dueAtDoor(order('CASH', 'PENDING'))).toEqual({ amount: 50_000_00, method: 'CASH' });
    expect(dueAtDoor(order('CARD', 'PENDING'))).toEqual({ amount: 50_000_00, method: 'CARD' });
  });

  it('takes an online or balance order that was never paid in cash', () => {
    for (const method of ['ONLINE', 'BALANCE'] as const) {
      for (const status of ['PENDING', 'AUTHORIZED', 'FAILED', 'CANCELLED'] as const) {
        expect(dueAtDoor(order(method, status))).toEqual({ amount: 50_000_00, method: 'CASH' });
      }
    }
  });

  it('takes nothing for a paid order, an invoice, or an empty bill', () => {
    for (const method of ['CASH', 'CARD', 'ONLINE', 'BALANCE'] as const) {
      expect(dueAtDoor(order(method, 'CAPTURED'))).toBeNull();
      // A line the stall did not have went back: the rest is still paid.
      expect(dueAtDoor(order(method, 'PARTIALLY_REFUNDED'))).toBeNull();
    }
    expect(dueAtDoor(order('INVOICE', 'PENDING'))).toBeNull();
    expect(dueAtDoor(order('CASH', 'PENDING', 0))).toBeNull();
  });
});
