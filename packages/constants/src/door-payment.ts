/**
 * What the courier takes at the door. One rule for the API (what the handover books) and for the
 * courier app (what it tells the courier to ask for before handing the bag over).
 */
import {
  PAID_PAYMENT_STATUSES,
  PAYMENT_METHOD,
  type PaymentMethod,
  type PaymentStatus,
} from './payment-methods.js';

/** How money changes hands at the door: banknotes, or the courier's card terminal. */
export type DoorPaymentMethod = typeof PAYMENT_METHOD.CASH | typeof PAYMENT_METHOD.CARD;

export interface DueAtDoor {
  /** Minor units (tiyin): the order's whole bill. */
  amount: number;
  method: DoorPaymentMethod;
}

/**
 * Whatever is still unpaid when the bag reaches the customer is taken there: a card order by the
 * terminal, everything else in cash — an online or balance payment that never went through
 * included, as the bag is not handed over unpaid. An invoice is the company's bank transfer on its
 * credit days: nothing changes hands at the door. Null: nothing to collect.
 */
export function dueAtDoor(order: {
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  total: number;
}): DueAtDoor | null {
  if (order.paymentMethod === PAYMENT_METHOD.INVOICE) return null;
  if (PAID_PAYMENT_STATUSES.includes(order.paymentStatus) || order.total <= 0) return null;
  return {
    amount: order.total,
    method: order.paymentMethod === PAYMENT_METHOD.CARD ? PAYMENT_METHOD.CARD : PAYMENT_METHOD.CASH,
  };
}
