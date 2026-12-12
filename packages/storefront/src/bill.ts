/**
 * The bill and the promise about it. At checkout the customer picks how much more the bill may
 * grow when weighed goods come out heavier; at the stall the courier weighs against that limit
 * and, once the money is held or taken, against what was paid. Pure mirrors of the API's maths,
 * for display only: the API counts the same and decides.
 */
import {
  BILL_CAPPED_PAYMENT_STATUSES,
  ORDER_STATUS,
  OVERRUN_PERCENT_CHOICES,
  type OrderStatus,
  type OverrunPercent,
  type PaymentStatus,
  type ProductUnit,
  WEIGHTED_UNITS,
} from '@bazar/constants';
import { createT, type MessageKey } from '@bazar/i18n';
import type { HaggleDto, MoneyDto, OrderTotalsDto, ProductDto } from '@bazar/types';

import type { CartLine } from './cart.js';
import { haggleFor } from './suggestions.js';

/** A line as the receipt prices it: the weighed share of the limit is taken of these. */
export interface PricedLine {
  unit: ProductUnit;
  total: number;
}

/** A basket line as checkout reads it. */
type BasketLine = Pick<CartLine, 'quantity' | 'unitPrice' | 'total'> & {
  product: Pick<ProductDto, 'id' | 'unit'>;
};

/**
 * What a basket line comes to at checkout. A haggled price stands where it is below the line's own
 * (list or quantity price), as the order prices it.
 */
export function agreedLineTotal(line: BasketLine, haggles: readonly HaggleDto[]): number {
  const agreed = haggleFor(haggles, line.product.id);
  return agreed?.status === 'ACCEPTED' && agreed.offeredPrice
    ? Math.round(Math.min(agreed.offeredPrice.amount, line.unitPrice.amount) * line.quantity)
    : line.total.amount;
}

/** Basket lines priced as the receipt shows them (see `agreedLineTotal`). */
export const priceLines = (
  lines: readonly BasketLine[],
  haggles: readonly HaggleDto[],
): PricedLine[] =>
  lines.map((line) => ({ unit: line.product.unit, total: agreedLineTotal(line, haggles) }));

/** True when at least one line is weighed at the stall, so the limit question makes sense. */
export const hasWeighedLines = (lines: readonly { unit: ProductUnit }[]): boolean =>
  lines.some((line) => WEIGHTED_UNITS.includes(line.unit));

/**
 * The most the order may come to, as the API counts it: the checkout total plus the chosen share
 * of the weighed lines, rounded up. A mirror of the server's `billLimit`.
 */
export function checkoutBillLimit(
  total: number,
  lines: readonly PricedLine[],
  overrunPercent: number,
): number {
  const weighed = lines
    .filter((line) => WEIGHTED_UNITS.includes(line.unit))
    .reduce((sum, line) => sum + line.total, 0);
  return total + Math.ceil((weighed * overrunPercent) / 100);
}

/**
 * A trip that buys at several stalls is one order per stall, and each has its own limit, taken of
 * that stall's own quote. One row per stall with weighed goods; null for a single stall, or while
 * not every stall's quote is in.
 */
export function stallBillLimits<Store>(
  stalls: readonly { store: Store; lines: readonly PricedLine[] }[],
  quotes: readonly { totals: { total: MoneyDto } }[],
  overrunPercent: number,
): { store: Store; limit: number }[] | null {
  if (stalls.length < 2 || quotes.length !== stalls.length) return null;
  return stalls.flatMap(({ store, lines }, index) => {
    const quote = quotes[index];
    return quote && hasWeighedLines(lines)
      ? [{ store, limit: checkoutBillLimit(quote.totals.total.amount, lines, overrunPercent) }]
      : [];
  });
}

/**
 * The most the whole checkout may come to: each stall's own limit, added up (one stall: its limit).
 * Null while not every stall's quote is in.
 */
export function tripBillLimit(
  stalls: readonly { lines: readonly PricedLine[] }[],
  quotes: readonly { totals: { total: MoneyDto } }[],
  overrunPercent: number,
): number | null {
  if (stalls.length === 0 || quotes.length !== stalls.length) return null;
  let limit = 0;
  for (const [index, { lines }] of stalls.entries()) {
    const quote = quotes[index];
    if (quote === undefined) return null;
    limit += checkoutBillLimit(quote.totals.total.amount, lines, overrunPercent);
  }
  return limit;
}

/**
 * The wallet is charged when the goods leave the stall, for what the scale says: it is offered at
 * checkout only when it covers the most the bill may come to, as the API refuses it below that.
 * Unknown (no quote yet) is not «covers».
 */
export const balanceCovers = (balance: number, limit: number | null): boolean =>
  limit !== null && balance >= limit;

/** The chips of the limit choice: «Не дороже» / «до +10%» / «до +20%». */
export const overrunChoices = (
  locale: string,
): ReadonlyArray<{ percent: OverrunPercent; label: string }> => {
  const t = createT(locale);
  return OVERRUN_PERCENT_CHOICES.map((percent) => ({
    percent,
    label: t(`overrun.${percent}` as MessageKey),
  }));
};

/** Nothing is bought yet or the courier is still at the stall: the scale may still move the bill. */
const BEFORE_PICKUP: readonly OrderStatus[] = [
  ORDER_STATUS.PENDING,
  ORDER_STATUS.CONFIRMED,
  ORDER_STATUS.SEARCHING_COURIER,
  ORDER_STATUS.COURIER_ASSIGNED,
  ORDER_STATUS.COURIER_ARRIVED_PICKUP,
  ORDER_STATUS.PICKING_UP,
];

/**
 * The limit agreed at checkout, while the order screen still shows it: only while the goods may
 * yet be weighed (the bag has not left the stall), only when something is weighed at all, and only
 * while the limit says more than the total already does. Null otherwise.
 */
export function shownBillLimit(order: {
  status: OrderStatus;
  items: readonly { unit: ProductUnit }[];
  billLimit: MoneyDto | null;
  totals: { total: MoneyDto };
}): number | null {
  const limit = order.billLimit?.amount ?? null;
  return limit !== null &&
    BEFORE_PICKUP.includes(order.status) &&
    hasWeighedLines(order.items) &&
    limit > order.totals.total.amount
    ? limit
    : null;
}

/** The whole bill as the server counts it: the goods plus delivery and service, less the discount. */
export const billTotal = (
  goods: number,
  totals: Pick<OrderTotalsDto, 'deliveryFee' | 'serviceFee' | 'discount'>,
): number =>
  Math.max(
    0,
    goods + totals.deliveryFee.amount + totals.serviceFee.amount - totals.discount.amount,
  );

/** The money is held or taken: the bill may only go down from here. */
export const isBillPaid = (order: { paymentStatus: PaymentStatus }): boolean =>
  BILL_CAPPED_PAYMENT_STATUSES.includes(order.paymentStatus);

/**
 * The most the bill may come to at the stall: the customer's own limit and, once paid, what was
 * paid (the server checks both in the same write). Null when neither binds.
 */
export function billCap(order: {
  billLimit: MoneyDto | null;
  paymentStatus: PaymentStatus;
  totals: { total: MoneyDto };
}): number | null {
  const cap = Math.min(
    order.billLimit?.amount ?? Infinity,
    isBillPaid(order) ? order.totals.total.amount : Infinity,
  );
  return Number.isFinite(cap) ? cap : null;
}
