/**
 * When the order screen asks for money. An online order is paid once the goods have left the stall
 * (every line weighed, the bill final), not after the first weighing; a BALANCE order is charged at
 * pickup by itself, and asked for only when the wallet came up short; a partly refunded order is
 * paid, never asked again.
 */
import { describe, expect, it } from 'vitest';

import { onlinePaymentDue } from './checkout.js';

const order = (over: Partial<Parameters<typeof onlinePaymentDue>[0]> = {}) => ({
  paymentMethod: 'ONLINE' as const,
  paymentStatus: 'PENDING' as const,
  status: 'CONFIRMED' as const,
  ...over,
});

describe('online payment on the order screen', () => {
  it('waits while the goods are still at the stall, weighed or not', () => {
    for (const status of ['PENDING', 'CONFIRMED', 'COURIER_ASSIGNED', 'PICKING_UP'] as const) {
      expect(onlinePaymentDue(order({ status }))).toBe('waiting');
    }
  });

  it('is due once the goods have left the stall', () => {
    for (const status of ['PICKED_UP', 'IN_DELIVERY', 'COURIER_ARRIVED'] as const) {
      expect(onlinePaymentDue(order({ status }))).toBe('due');
    }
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
