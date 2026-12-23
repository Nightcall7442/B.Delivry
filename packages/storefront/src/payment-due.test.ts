/**
 * When the order screen asks for money. An online order is paid from its confirmation on, never
 * while it may still be declined; a BALANCE order is charged at
 * pickup by itself, and asked for only when the wallet came up short; a partly refunded order is
 * paid, never asked again.
 */
import { describe, expect, it } from 'vitest';

import { onlinePaymentDue, payDueKey } from './checkout.js';

const order = (over: Partial<Parameters<typeof onlinePaymentDue>[0]> = {}) => ({
  paymentMethod: 'ONLINE' as const,
  paymentStatus: 'PENDING' as const,
  status: 'CONFIRMED' as const,
  ...over,
});

describe('online payment on the order screen', () => {
  it('waits while the order may still be declined', () => {
    expect(onlinePaymentDue(order({ status: 'PENDING' }))).toBe('waiting');
  });

  it('is due from the confirmation to the door', () => {
    for (const status of [
      'CONFIRMED',
      'SEARCHING_COURIER',
      'COURIER_ASSIGNED',
      'COURIER_ARRIVED_PICKUP',
      'PICKING_UP',
      'PICKED_UP',
      'IN_DELIVERY',
      'COURIER_ARRIVED',
    ] as const) {
      expect(onlinePaymentDue(order({ status }))).toBe('due');
    }
  });

  it('calls the amount final only once the goods have left the stall', () => {
    expect(payDueKey(order({ status: 'CONFIRMED' }))).toBe('order.payEarly');
    expect(payDueKey(order({ status: 'PICKING_UP' }))).toBe('order.payEarly');
    expect(payDueKey(order({ status: 'PICKED_UP' }))).toBe('order.payNow');
    expect(payDueKey(order({ paymentMethod: 'BALANCE', status: 'IN_DELIVERY' }))).toBe(
      'order.payBalanceShort',
    );
  });

  it('is paid when the money is taken, partly returned since or not', () => {
    for (const paymentStatus of ['CAPTURED', 'PARTIALLY_REFUNDED', 'AUTHORIZED'] as const) {
      expect(onlinePaymentDue(order({ status: 'IN_DELIVERY', paymentStatus }))).toBe('paid');
    }
  });

  it('asks nothing of an order that is over', () => {
    for (const status of ['DELIVERED', 'CANCELLED', 'FAILED'] as const) {
      expect(onlinePaymentDue(order({ status }))).toBe('not-online');
    }
  });

  it('asks for a BALANCE order only when the wallet came up short at pickup', () => {
    const balance = { paymentMethod: 'BALANCE' as const };
    expect(onlinePaymentDue(order({ ...balance, status: 'PICKING_UP' }))).toBe('not-online');
    expect(onlinePaymentDue(order({ ...balance, status: 'IN_DELIVERY' }))).toBe('not-online');
    expect(
      onlinePaymentDue(order({ ...balance, status: 'IN_DELIVERY', paymentStatus: 'FAILED' })),
    ).toBe('due');
    expect(
      onlinePaymentDue(order({ ...balance, status: 'IN_DELIVERY', paymentStatus: 'CAPTURED' })),
    ).toBe('paid');
  });

  it('leaves cash, card and invoice alone', () => {
    for (const paymentMethod of ['CASH', 'CARD', 'INVOICE'] as const) {
      expect(onlinePaymentDue(order({ paymentMethod, status: 'IN_DELIVERY' }))).toBe('not-online');
    }
  });
});
