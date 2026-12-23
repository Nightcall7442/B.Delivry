/**
 * What both clients do between "Заказать" and the order screen: turn the pin
 * on the map into a saved address and explain the API's refusals in words.
 */
import { isApiError, type ApiClient } from '@bazar/api-client';
import {
  ACTIVE_ORDER_STATUSES,
  ERROR_CODE,
  ORDER_STATUS,
  PAID_PAYMENT_STATUSES,
  PAYMENT_METHOD,
  PAYMENT_STATUS,
  type OrderStatus,
  type PaymentMethod,
  type PaymentStatus,
} from '@bazar/constants';
import type { MoneyDto, OrderQuoteDto } from '@bazar/types';
import { createT, type MessageKey } from '@bazar/i18n';

import type { DeliveryAddress } from './address.js';
import type { OnlineProvider } from './labels.js';

/** The API's refusal for a point of sale in another city than the address (`OTHER_CITY_REASON`). */
export const OTHER_CITY_REASON = 'Store is in another city than the address';

/**
 * A basket from a stall the address is too far from: the customer cannot fix it at checkout, only
 * by taking those goods out and choosing a point of sale near the address.
 */
export const isOtherCityRefusal = (error: unknown): boolean =>
  isApiError(error) && error.message === OTHER_CITY_REASON;

/** The API's quote/create refusals → catalogue keys, so the customer reads them in their language. */
const ORDER_REASON_KEY: Record<string, MessageKey> = {
  'Order is below the minimum for this zone': 'checkout.reason.minOrder',
  'Address is outside every delivery zone': 'checkout.reason.outOfZone',
  [OTHER_CITY_REASON]: 'checkout.reason.otherCity',
  'Store is closed': 'checkout.reason.storeClosed',
  'The delivery window has already started': 'checkout.reason.windowStarted',
};

export function orderReasonText(reason: string | null | undefined, locale = 'ru'): string | null {
  const key = reason === undefined || reason === null ? undefined : ORDER_REASON_KEY[reason];
  return key === undefined ? null : createT(locale)(key);
}

/**
 * Online orders are paid on the provider's page: open (or reuse) the payment
 * for the order and hand back the URL to send the customer to. Null when the
 * provider is not configured — the order stands, the desk collects later.
 */
export async function startOnlinePayment(
  api: ApiClient,
  orderId: string,
  provider: OnlineProvider,
  returnUrl: string,
): Promise<string | null> {
  try {
    const payment = await api.payments.create({ orderId, method: 'ONLINE', provider, returnUrl });
    return payment.confirmationUrl;
  } catch {
    return null;
  }
}

const CLICK_SITE = 'https://my.click.uz/';

/** Click's payment page as a link into its app (its own site builds the same one); null for other links. */
export const clickAppUrl = (url: string): string | null =>
  url.startsWith(CLICK_SITE) ? `click://my.click.uz/${url.slice(CLICK_SITE.length)}` : null;

/** The goods have left the stall and are on their way: every line is weighed, the bill is final. */
const ON_THE_WAY: readonly OrderStatus[] = [
  ORDER_STATUS.PICKED_UP,
  ORDER_STATUS.IN_DELIVERY,
  ORDER_STATUS.COURIER_ARRIVED,
];

/**
 * Online orders are paid from the moment the order is confirmed: before that it may still be
 * declined, so the order screen explains the wait instead of showing a pay button. Paid before the
 * weighing, the bill can only go down (the API holds the courier to it) and what was paid above it
 * goes back to the balance; at the door the courier takes whatever is still unpaid. A BALANCE order
 * is charged at pickup by itself, and is due here only when the wallet was short then.
 */
export function onlinePaymentDue(order: {
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  status: OrderStatus;
}): 'not-online' | 'paid' | 'waiting' | 'due' {
  if (
    PAID_PAYMENT_STATUSES.includes(order.paymentStatus) ||
    order.paymentStatus === PAYMENT_STATUS.AUTHORIZED
  ) {
    return 'paid';
  }
  const onTheWay = ON_THE_WAY.includes(order.status);
  if (order.paymentMethod === PAYMENT_METHOD.ONLINE) {
    if (order.status === ORDER_STATUS.PENDING) return 'waiting';
    return ACTIVE_ORDER_STATUSES.includes(order.status) ? 'due' : 'not-online';
  }
  const walletShort =
    order.paymentMethod === PAYMENT_METHOD.BALANCE && order.paymentStatus === PAYMENT_STATUS.FAILED;
  return walletShort && onTheWay ? 'due' : 'not-online';
}

/** What the pay card says: a final bill once the goods have left the stall, an estimate before. */
export function payDueKey(order: {
  paymentMethod: PaymentMethod;
  status: OrderStatus;
}): 'order.payBalanceShort' | 'order.payNow' | 'order.payEarly' {
  if (order.paymentMethod === PAYMENT_METHOD.BALANCE) return 'order.payBalanceShort';
  return ON_THE_WAY.includes(order.status) ? 'order.payNow' : 'order.payEarly';
}

/** The API's code for both credit refusals (`ERROR_CODE.CREDIT_LIMIT` in apps/api). */
const CREDIT_LIMIT_CODE = 'CREDIT_LIMIT';
/** The API's credit refusal for an INVOICE order that is not switched on for the customer. */
const INVOICE_OFF_REASON = 'Invoice payment is not enabled';

/**
 * The credit refusals by code: the API checks the open invoices plus this order's bill limit (the
 * total and the chosen share for heavier weighed goods), so «Не дороже» is often the way to fit.
 */
function creditReasonText(error: { code: string; message: string }, locale: string): string | null {
  if (error.code !== CREDIT_LIMIT_CODE) return null;
  return createT(locale)(
    error.message === INVOICE_OFF_REASON
      ? 'checkout.reason.invoiceOff'
      : 'checkout.reason.creditLimit',
  );
}

/**
 * A BALANCE order the wallet does not cover: the API holds it to the bill limit (the total and the
 * chosen share for heavier weighed goods), less what other BALANCE orders still at their stalls are
 * promised. «Не дороже» or another way to pay is the way out.
 */
const balanceReasonText = (error: { code: string }, locale: string): string | null =>
  error.code === ERROR_CODE.INSUFFICIENT_BALANCE
    ? createT(locale)('checkout.reason.balanceShort')
    : null;

export const describeOrderError = (error: unknown, locale = 'ru'): string =>
  isApiError(error)
    ? (orderReasonText(error.message, locale) ??
      creditReasonText(error, locale) ??
      balanceReasonText(error, locale) ??
      `${error.message} (${error.code})`)
    : createT(locale)('common.error');

/**
 * The API wants a saved address; the pin on the map is not one yet. Save it the
 * first time, update it while the id is known, so a customer does not grow a
 * new address row per order.
 */
export async function ensureServerAddress(
  api: ApiClient,
  address: DeliveryAddress,
  remember: (saved: DeliveryAddress) => void,
): Promise<string> {
  const details = {
    ...(address.apartment ? { apartment: address.apartment } : {}),
    ...(address.entrance ? { entrance: address.entrance } : {}),
    point: address.point,
  };

  if (address.serverId) {
    const saved = await api.addresses
      .update(address.serverId, { street: address.text, ...details })
      .catch(() => null);
    if (saved) {
      remember(address);
      return saved.id;
    }
  }

  const zone = await api.geo.resolveZone(address.point).catch(() => null);
  const cities = zone?.cityId ? [] : await api.geo.cities();
  const cityId =
    zone?.cityId ?? cities.find((city) => city.code === 'UZ-TK-C')?.id ?? cities[0]?.id;
  if (!cityId) throw new Error('No city configured');

  const created = await api.addresses.create({ cityId, street: address.text, ...details });
  remember({ ...address, serverId: created.id, cityId });
  return created.id;
}

/**
 * Cross-bazaar: one quote per stall comes back; the screen shows one total.
 * Deliverable only when every stall is; the leader's distance, minimum and
 * free-delivery threshold; the slowest stall's ETA.
 */
export function combineQuotes(quotes: readonly OrderQuoteDto[]): OrderQuoteDto | null {
  const [leader] = quotes;
  if (leader === undefined) return null;
  const sum = (pick: (q: OrderQuoteDto) => MoneyDto): MoneyDto => ({
    amount: quotes.reduce((total, q) => total + pick(q).amount, 0),
    currency: pick(leader).currency,
  });
  const blocked = quotes.find((q) => !q.deliverable);
  return {
    deliverable: blocked === undefined,
    reason: blocked?.reason ?? null,
    distanceMeters: leader.distanceMeters,
    etaMinutes: Math.max(...quotes.map((q) => q.etaMinutes)),
    totals: {
      subtotal: sum((q) => q.totals.subtotal),
      deliveryFee: sum((q) => q.totals.deliveryFee),
      serviceFee: sum((q) => q.totals.serviceFee),
      discount: sum((q) => q.totals.discount),
      total: sum((q) => q.totals.total),
    },
    minOrder: leader.minOrder,
    freeDeliveryThreshold: leader.freeDeliveryThreshold,
    heavy: quotes.some((q) => q.heavy),
    heavySurcharge: sum((q) => q.heavySurcharge),
  };
}
