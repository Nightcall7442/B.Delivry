/**
 * PAYMENT_METHOD: CASH | CARD | ONLINE | BALANCE; PAYMENT_STATUS.
 */
import { ORDER_STATUS, type OrderStatus } from './order-status.js';

export const PAYMENT_METHOD = {
  CASH: 'CASH',
  CARD: 'CARD',
  ONLINE: 'ONLINE',
  BALANCE: 'BALANCE',
  /** B2B: bank transfer within the customer's credit days. */
  INVOICE: 'INVOICE',
} as const;

export type PaymentMethod = (typeof PAYMENT_METHOD)[keyof typeof PAYMENT_METHOD];

export const PAYMENT_STATUS = {
  PENDING: 'PENDING',
  AUTHORIZED: 'AUTHORIZED',
  CAPTURED: 'CAPTURED',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
  REFUNDED: 'REFUNDED',
  PARTIALLY_REFUNDED: 'PARTIALLY_REFUNDED',
} as const;

export type PaymentStatus = (typeof PAYMENT_STATUS)[keyof typeof PAYMENT_STATUS];

export const TERMINAL_PAYMENT_STATUSES: readonly PaymentStatus[] = [
  PAYMENT_STATUS.CAPTURED,
  PAYMENT_STATUS.FAILED,
  PAYMENT_STATUS.CANCELLED,
  PAYMENT_STATUS.REFUNDED,
];

/**
 * The order's money is held or taken: the bill may only go down from here. A hold covers what was
 * held and no more, and what went back cannot be taken again.
 */
export const BILL_CAPPED_PAYMENT_STATUSES: readonly PaymentStatus[] = [
  PAYMENT_STATUS.AUTHORIZED,
  PAYMENT_STATUS.CAPTURED,
  PAYMENT_STATUS.PARTIALLY_REFUNDED,
];

/**
 * The order is paid: its money was taken, and a refund of part of it (a line the stall did not
 * have, a lighter weighing) does not undo that. Never asked for a second time.
 */
export const PAID_PAYMENT_STATUSES: readonly PaymentStatus[] = [
  PAYMENT_STATUS.CAPTURED,
  PAYMENT_STATUS.PARTIALLY_REFUNDED,
];

/** An invoice the company owes nothing on any more: the transfer came in, whatever went back since. */
export const SETTLED_INVOICE_STATUSES: readonly PaymentStatus[] = [
  ...PAID_PAYMENT_STATUSES,
  PAYMENT_STATUS.REFUNDED,
];

/**
 * An invoice still owed: the order went ahead (it was not cancelled or failed) and the transfer has
 * not come in. The desk's «Оплачен» button, the open totals of the desk and of the company, and
 * the API's open credit all read it, so they cannot disagree.
 */
export const isOpenInvoice = (order: {
  status: OrderStatus;
  paymentStatus: PaymentStatus;
}): boolean =>
  order.status !== ORDER_STATUS.CANCELLED &&
  order.status !== ORDER_STATUS.FAILED &&
  !SETTLED_INVOICE_STATUSES.includes(order.paymentStatus);

/**
 * Settled by people, with no provider call: cash and the courier's card terminal on handover
 * (captured on delivery), a bank transfer when the desk sees it arrive.
 */
export const OFFLINE_PAYMENT_METHODS: readonly PaymentMethod[] = [
  PAYMENT_METHOD.CASH,
  PAYMENT_METHOD.CARD,
  PAYMENT_METHOD.INVOICE,
];

export const PAYMENT_PROVIDER = {
  CASH: 'cash',
  PAYME: 'payme',
  CLICK: 'click',
  UZUM: 'uzum',
  BALANCE: 'balance',
} as const;

export type PaymentProviderId = (typeof PAYMENT_PROVIDER)[keyof typeof PAYMENT_PROVIDER];

/** What a payment is for. Orders are the rule; the rest are the platform's own products. */
export const PAYMENT_PURPOSE = {
  ORDER: 'ORDER',
  PLUS: 'PLUS',
  TIP: 'TIP',
  PROMO: 'PROMO',
} as const;
export type PaymentPurpose = (typeof PAYMENT_PURPOSE)[keyof typeof PAYMENT_PURPOSE];
