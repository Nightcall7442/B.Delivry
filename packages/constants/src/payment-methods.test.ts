/**
 * An invoice that was paid and then partly or wholly returned stayed «open» everywhere: the desk
 * offered «Оплачен» on it again, the company's open total counted it, and the API counted it as debt
 * against the credit limit forever. A cancelled or failed order's invoice is owed by nobody.
 */
import { describe, expect, it } from 'vitest';

import { ORDER_STATUS, type OrderStatus } from './order-status.js';
import { PAYMENT_STATUS, type PaymentStatus, isOpenInvoice } from './payment-methods.js';

const invoice = (status: OrderStatus, paymentStatus: PaymentStatus) => ({ status, paymentStatus });

describe('an open invoice', () => {
  it('is one whose transfer has not come in, on an order that went ahead', () => {
    for (const paymentStatus of [
      PAYMENT_STATUS.PENDING,
      PAYMENT_STATUS.AUTHORIZED,
      PAYMENT_STATUS.FAILED,
      PAYMENT_STATUS.CANCELLED,
    ]) {
      expect(isOpenInvoice(invoice(ORDER_STATUS.DELIVERED, paymentStatus))).toBe(true);
      expect(isOpenInvoice(invoice(ORDER_STATUS.CONFIRMED, paymentStatus))).toBe(true);
    }
  });

  it('is closed once paid, even when part or all of it went back since', () => {
    for (const paymentStatus of [
      PAYMENT_STATUS.CAPTURED,
      PAYMENT_STATUS.PARTIALLY_REFUNDED,
      PAYMENT_STATUS.REFUNDED,
    ]) {
      expect(isOpenInvoice(invoice(ORDER_STATUS.DELIVERED, paymentStatus))).toBe(false);
    }
  });

  it('is owed by nobody when the order was cancelled or failed', () => {
    for (const status of [ORDER_STATUS.CANCELLED, ORDER_STATUS.FAILED]) {
      expect(isOpenInvoice(invoice(status, PAYMENT_STATUS.PENDING))).toBe(false);
    }
  });
});
