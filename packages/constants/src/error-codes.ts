/**
 * Machine-readable error codes the API returns, shared with the apps that switch on them.
 */

/**
 * Clients switch on these and translate them locally, so they are part of the
 * public contract: rename one and every app breaks. Add, never repurpose.
 */
export const ERROR_CODE = {
  // generic
  INTERNAL: 'INTERNAL',
  VALIDATION: 'VALIDATION',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  FORBIDDEN: 'FORBIDDEN',
  UNAUTHORIZED: 'UNAUTHORIZED',
  RATE_LIMITED: 'RATE_LIMITED',
  UNAVAILABLE: 'UNAVAILABLE',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',

  // auth
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  INVALID_OTP: 'INVALID_OTP',
  OTP_EXPIRED: 'OTP_EXPIRED',
  OTP_ATTEMPTS_EXCEEDED: 'OTP_ATTEMPTS_EXCEEDED',
  OTP_COOLDOWN: 'OTP_COOLDOWN',
  ACCOUNT_BLOCKED: 'ACCOUNT_BLOCKED',
  ACCOUNT_LOCKED: 'ACCOUNT_LOCKED',
  TOKEN_EXPIRED: 'TOKEN_EXPIRED',
  TOKEN_INVALID: 'TOKEN_INVALID',
  SESSION_REVOKED: 'SESSION_REVOKED',

  // tenancy
  TENANT_NOT_RESOLVED: 'TENANT_NOT_RESOLVED',
  TENANT_INACTIVE: 'TENANT_INACTIVE',

  // orders
  INVALID_STATE_TRANSITION: 'INVALID_STATE_TRANSITION',
  ORDER_NOT_CANCELLABLE: 'ORDER_NOT_CANCELLABLE',
  ORDER_BELOW_MINIMUM: 'ORDER_BELOW_MINIMUM',
  // B2B: INVOICE needs an approved company with room in its credit limit.
  CREDIT_LIMIT: 'CREDIT_LIMIT',
  /** A weighing would take the bill past the limit the customer agreed to at checkout. */
  BILL_LIMIT: 'BILL_LIMIT',
  /** The courier is no longer buying at the stall: nothing is weighed, asked or answered now. */
  WEIGHING_CLOSED: 'WEIGHING_CLOSED',
  /** The order is paid: a weighing may only take its bill down. */
  BILL_ONLY_DOWN: 'BILL_ONLY_DOWN',
  /** The order changed between the read and the write of a weighing: weigh again. */
  ORDER_CHANGED: 'ORDER_CHANGED',
  /** The customer (or the clock) took this line out: it is not bought after all. */
  LINE_REMOVED: 'LINE_REMOVED',
  /** A weighing names a quantity no scale or count could show for the line ordered. */
  QUANTITY_OUT_OF_RANGE: 'QUANTITY_OUT_OF_RANGE',
  /** The scale photo is not a file the app uploaded: it would be shown to the customer as proof. */
  PHOTO_NOT_UPLOADED: 'PHOTO_NOT_UPLOADED',
  /** A weighing would leave the bag empty: that order is failed, not repriced. */
  NOTHING_LEFT: 'NOTHING_LEFT',
  /** The courier asked about a missing line, but the customer chose to be called on nothing. */
  POLICY_NOT_CALL: 'POLICY_NOT_CALL',
  /** A substitution question already has its answer: a different one does not replace it. */
  ASK_SETTLED: 'ASK_SETTLED',
  /** A substitution question is still waiting for the customer: the bag does not leave before it. */
  ASK_OPEN: 'ASK_OPEN',
  ORDERS_DISABLED: 'ORDERS_DISABLED',
  CART_EMPTY: 'CART_EMPTY',

  // catalog
  PRODUCT_UNAVAILABLE: 'PRODUCT_UNAVAILABLE',
  INSUFFICIENT_STOCK: 'INSUFFICIENT_STOCK',
  STORE_CLOSED: 'STORE_CLOSED',
  PRICE_CHANGED: 'PRICE_CHANGED',

  // delivery & geo
  UNDELIVERABLE_ADDRESS: 'UNDELIVERABLE_ADDRESS',
  NO_COURIER_AVAILABLE: 'NO_COURIER_AVAILABLE',
  OFFER_EXPIRED: 'OFFER_EXPIRED',
  COURIER_BUSY: 'COURIER_BUSY',
  INVALID_HANDOVER_CODE: 'INVALID_HANDOVER_CODE',
  /** The courier's position at the handover is too far from the customer's door. */
  TOO_FAR_FROM_DROPOFF: 'TOO_FAR_FROM_DROPOFF',
  /** The goods have not left the stall: the trip goes through pickup before anything after it. */
  NOT_PICKED_UP: 'NOT_PICKED_UP',

  // payments
  PAYMENT_FAILED: 'PAYMENT_FAILED',
  PAYMENT_NOT_REFUNDABLE: 'PAYMENT_NOT_REFUNDABLE',
  INSUFFICIENT_BALANCE: 'INSUFFICIENT_BALANCE',
  WEBHOOK_SIGNATURE_INVALID: 'WEBHOOK_SIGNATURE_INVALID',

  // promotions
  COUPON_INVALID: 'COUPON_INVALID',
  COUPON_EXPIRED: 'COUPON_EXPIRED',
  COUPON_EXHAUSTED: 'COUPON_EXHAUSTED',

  // integrations
  PROVIDER_ERROR: 'PROVIDER_ERROR',
} as const;

export type ErrorCode = (typeof ERROR_CODE)[keyof typeof ERROR_CODE];
