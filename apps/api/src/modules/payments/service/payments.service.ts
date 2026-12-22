/**
 * Payments business logic. Payments, transactions, refunds via PaymentProvider abstraction, wallet/balance.
 */
import type { AuthenticatedUser } from '@bazar/auth';
import {
  CASHBACK,
  OFFLINE_PAYMENT_METHODS,
  PAYMENT_METHOD,
  PAYMENT_PROVIDER,
  PAYMENT_PURPOSE,
  PAYMENT_STATUS,
  PERMISSION,
  PLUS,
  PROMOTION,
  isTerminalOrderStatus,
  type Currency,
  type PaymentMethod,
  type PaymentStatus,
} from '@bazar/constants';
import {
  compare,
  money,
  subtract,
  type Money,
  type PaymentProvider,
  type WebhookRequest,
} from '@bazar/payments';
import type { Payment, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { PrismaTransaction } from '../../../common/base/base.repository.js';
import { BaseService, type ServiceDeps } from '../../../common/base/base.service.js';
import { isDesk } from '../../../common/base/desk.js';
import { runWithContext } from '../../../common/tenant/tenant-context.js';
import { systemContext } from '../../../common/types/request-context.js';
import { ERROR_CODE } from '../../../common/errors/error-codes.js';
import {
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  PaymentFailedError,
  isAppError,
} from '../../../common/errors/index.js';
import type { PaginatedResult } from '../../../common/pagination/index.js';
import { runSerializableWithRetry } from '../../../database/transaction.js';
import { createEvent } from '../../../events/event-bus.js';
import { paymentsTotal } from '../../../infrastructure/telemetry/metrics.js';
import type { OrdersService } from '../../orders/service/orders.service.js';
import { PAYMENT_EVENT } from '../domain/payment.events.js';
import type { PaymentsRepository } from '../repository/payments.repository.js';
import type {
  CreatePaymentInput,
  Payable,
  PaymentListFilters,
  RefundInput,
  WalletEntry,
} from '../types/index.js';

export interface PaymentsServiceDeps extends ServiceDeps {
  prisma: PrismaClient;
  repository: PaymentsRepository;
  orders: OrdersService;
  /** One provider per id: cash, payme, click, uzum, balance. */
  providers: Map<string, PaymentProvider>;
  defaultProvider: string;
}

/**
 * Methods settled by people, not a gateway: cash at the door, the courier's card terminal (the
 * acquirer pays the platform; there is no transaction of ours to capture or refund through), the
 * ledger, a bank transfer.
 */
const NO_PROVIDER_METHODS: readonly PaymentMethod[] = [
  PAYMENT_METHOD.CASH,
  PAYMENT_METHOD.CARD,
  PAYMENT_METHOD.BALANCE,
  PAYMENT_METHOD.INVOICE,
];

/**
 * Gateways whose reversals are made in their own merchant cabinet, never from here: their adapters'
 * refund moves no money. What the platform gives back on such a payment goes to the balance.
 */
const CABINET_REFUND_PROVIDERS: readonly string[] = [
  PAYMENT_PROVIDER.PAYME,
  PAYMENT_PROVIDER.CLICK,
  PAYMENT_PROVIDER.UZUM,
];

const SHORT_BALANCE = 'Insufficient balance';
const STALE_LINK = 'Replaced: the amount or the way to pay changed';

const ABANDONED = 'Click never completed the payment';

/**
 * Click completes a payment moments after Prepare, and tells us nothing when it never will. Past this
 * the attempt is dead: a Complete that still comes is refused, and Click returns the money.
 */
const CLICK_HOLD_MS = 15 * 60 * 1000;

/** The only states a payment can still be captured from; every other one is over, one way or another. */
const CAPTURABLE: readonly PaymentStatus[] = [PAYMENT_STATUS.PENDING, PAYMENT_STATUS.AUTHORIZED];

/**
 * What a provider's word may change, and from where. A callback is evidence of what happened on the
 * provider's side, not an instruction: a replayed or reordered one must never walk a payment
 * backwards (a captured one to authorized, a refunded one to failed). Capture has its own door.
 */
const WEBHOOK_MOVES: Partial<Record<PaymentStatus, readonly PaymentStatus[]>> = {
  [PAYMENT_STATUS.AUTHORIZED]: [PAYMENT_STATUS.PENDING],
  [PAYMENT_STATUS.FAILED]: [PAYMENT_STATUS.PENDING, PAYMENT_STATUS.AUTHORIZED],
  [PAYMENT_STATUS.CANCELLED]: [PAYMENT_STATUS.PENDING, PAYMENT_STATUS.AUTHORIZED],
  [PAYMENT_STATUS.REFUNDED]: [PAYMENT_STATUS.CAPTURED, PAYMENT_STATUS.PARTIALLY_REFUNDED],
};

/**
 * The payable a provider names, or null when there is no such thing to pay for. Only our own answer
 * («not found», «not a tip amount») means that: a database that did not reply is not a missing order,
 * and saying so to a gateway that has already taken the money would lose the payment.
 */
export async function findPayable(
  payments: Pick<PaymentsService, 'resolvePayable'>,
  subject: string,
): Promise<Payable | null> {
  try {
    return await payments.resolvePayable(subject);
  } catch (error) {
    if (isAppError(error) && error.expected) return null;
    throw error;
  }
}

export class PaymentsService extends BaseService {
  private readonly prisma: PrismaClient;
  private readonly repository: PaymentsRepository;
  private readonly orders: OrdersService;
  private readonly providers: Map<string, PaymentProvider>;
  private readonly defaultProvider: string;

  constructor(deps: PaymentsServiceDeps) {
    super(deps);
    this.prisma = deps.prisma;
    this.repository = deps.repository;
    this.orders = deps.orders;
    this.providers = deps.providers;
    this.defaultProvider = deps.defaultProvider;
  }

  /**
   * What `subject` is and whether it can still be paid: an order (by id), a
   * Plus month ("plus:<customerId>:<period>") or a tip ("tip:<orderId>:<minor>").
   * Provider callbacks and the checkout both come through here, so every
   * amount check has one source.
   */
  async resolvePayable(subject: string): Promise<Payable> {
    const [kind, ...rest] = subject.split(':');
    if (kind === 'plus' && rest.length === 2) {
      const [customerId, period] = rest as [string, string];
      const paid = (await this.repository.findBySubject(subject)).some(
        (payment) => payment.status === PAYMENT_STATUS.CAPTURED,
      );
      return {
        subject,
        purpose: PAYMENT_PURPOSE.PLUS,
        orderId: null,
        customerId,
        amount: money(PLUS.PRICE_MINOR, 'UZS'),
        description: `Bazar Plus ${period}`,
        paid,
        closed: false,
        refundable: true,
      };
    }
    // A week on top of the home list for a stall, bought by the desk on the vendor's behalf: the
    // payer is the vendor's user, given a customer profile on the spot so the wallet and provider
    // paths work.
    if (kind === 'promo' && rest.length === 2) {
      const [storeId, period] = rest as [string, string];
      const store = await this.prisma.store.findFirst({
        where: { id: storeId, tenantId: this.tenantId() },
        select: { tenantId: true, vendorId: true, vendor: { select: { userId: true } } },
      });
      if (store === null) throw new NotFoundError('Store', storeId);
      // Only the desk starting the purchase makes the profile: a provider callback only finds the
      // one that purchase already created.
      const caller = this.payer();
      const deskBuys = caller !== null && isDesk(caller);
      const customer = deskBuys
        ? await this.prisma.customer.upsert({
            where: { userId: store.vendor.userId },
            update: {},
            create: { tenantId: store.tenantId, userId: store.vendor.userId },
            select: { id: true },
          })
        : await this.prisma.customer.findUnique({
            where: { userId: store.vendor.userId },
            select: { id: true },
          });
      if (customer === null) throw new NotFoundError('Customer');
      const paid = (await this.repository.findBySubject(subject)).some(
        (payment) => payment.status === PAYMENT_STATUS.CAPTURED,
      );
      return {
        subject,
        purpose: PAYMENT_PURPOSE.PROMO,
        orderId: null,
        customerId: customer.id,
        vendorId: store.vendorId,
        amount: money(PROMOTION.PRICE_MINOR, 'UZS'),
        description: `Promotion ${period}`,
        paid,
        closed: false,
        refundable: true,
      };
    }
    if (kind === 'tip' && rest.length === 2) {
      const [orderId, minor] = rest as [string, string];
      const order = await this.orders.get(orderId);
      const amount = Number(minor);
      if (!Number.isInteger(amount) || amount <= 0) {
        throw new AppError(ERROR_CODE.VALIDATION, 422, 'Tip amount is not a whole number');
      }
      const paid = (await this.repository.findBySubject(subject)).some(
        (payment) => payment.status === PAYMENT_STATUS.CAPTURED,
      );
      return {
        subject,
        purpose: PAYMENT_PURPOSE.TIP,
        orderId,
        customerId: order.customerId,
        amount: money(amount, order.currency as Currency),
        description: `Tip for order ${order.number}`,
        paid,
        // A tip thanks for a delivery: it stays closed until there is one.
        closed: order.status !== 'DELIVERED',
        refundable: true,
      };
    }
    const order = await this.orders.get(subject);
    return {
      subject,
      purpose: PAYMENT_PURPOSE.ORDER,
      orderId: order.id,
      customerId: order.customerId,
      amount: this.orders.totalsOf(order).total,
      description: `Order ${order.number}`,
      // Partly refunded (a line the stall did not have) is still paid: never a second charge.
      paid:
        order.paymentStatus === PAYMENT_STATUS.CAPTURED ||
        order.paymentStatus === PAYMENT_STATUS.PARTIALLY_REFUNDED,
      closed: isTerminalOrderStatus(order.status),
      refundable: order.status !== 'DELIVERED',
    };
  }

  /**
   * Starts a charge. Cash needs no provider call: the money moves when the
   * courier hands over the goods, so the payment waits in PENDING until
   * delivery captures it. Balance is settled here and now, from the ledger.
   */
  async create(input: CreatePaymentInput): Promise<Payment> {
    const subject = input.subject ?? input.orderId;
    if (subject === undefined) {
      throw new AppError(ERROR_CODE.VALIDATION, 422, 'orderId or subject is required');
    }
    const payable = await this.resolvePayable(subject);
    this.assertPayer(payable);
    if (payable.purpose === PAYMENT_PURPOSE.TIP && payable.closed) {
      throw new ConflictError('A tip can be left once the order is delivered');
    }
    if (payable.paid) {
      throw new ConflictError('Already paid');
    }

    const providerId = this.providerIdFor(input.method, input.provider);
    // A retried checkout must not create a second charge for the same thing.
    const live = await this.livePayment(payable, providerId);
    if (live !== undefined) return live;

    if (input.method === PAYMENT_METHOD.BALANCE) await this.assertOwnWallet(payable.customerId);
    const payment = await this.open(payable, input.method, providerId);

    if (OFFLINE_PAYMENT_METHODS.includes(input.method)) return payment;
    if (input.method === PAYMENT_METHOD.BALANCE) return this.settleFromBalance(payment);

    const provider = this.provider(providerId);
    const result = await provider.createPayment({
      orderId: subject,
      idempotencyKey: `${subject}:charge`,
      amount: payable.amount,
      method: input.method,
      customerId: payable.customerId,
      description: payable.description,
      ...(input.returnUrl !== undefined ? { returnUrl: input.returnUrl } : {}),
    });

    await this.repository.recordTransaction({
      paymentId: payment.id,
      type: 'CHARGE',
      status: result.status,
      amount: payable.amount.amount,
      currency: payable.amount.currency,
      externalId: result.externalId,
      idempotencyKey: `${subject}:charge`,
      raw: result.raw,
    });

    const updated = await this.repository.updateStatus(payment.id, result.status, {
      externalId: result.externalId,
      confirmationUrl: result.confirmationUrl ?? null,
      failureReason: result.failureReason ?? null,
    });

    paymentsTotal.labels(providerId, input.method, result.status).inc();

    if (result.status === PAYMENT_STATUS.FAILED) {
      await this.publish(
        createEvent(PAYMENT_EVENT.FAILED, {
          ...this.eventPayload(updated),
          reason: result.failureReason ?? 'Provider declined the payment',
        }),
      );
      throw new PaymentFailedError(result.failureReason ?? 'Payment failed');
    }

    if (result.status === PAYMENT_STATUS.AUTHORIZED) {
      await this.publish(
        createEvent(PAYMENT_EVENT.AUTHORIZED, {
          ...this.eventPayload(updated),
          externalId: result.externalId,
        }),
      );
    }

    return updated;
  }

  /**
   * A BALANCE order is charged by the platform when the goods leave the stall (the customer-perks
   * handler, on PICKED_UP): every line is weighed by then, so the order's total is the bill. The
   * customer chose the wallet at checkout, and that choice is the owner's word a wallet is spent on;
   * it is the order's own customer's wallet and nobody else's. Idempotent: an order already paid,
   * called off, or with a payment under way is left as it is (null, or that payment). A short wallet
   * comes back as a FAILED payment, not an error, so the caller can ask for another way to pay.
   */
  async chargeOrderFromWallet(orderId: string): Promise<Payment | null> {
    this.assertSystem('Only the platform charges an order from the balance');
    const order = await this.orders.get(orderId);
    if (order.paymentMethod !== PAYMENT_METHOD.BALANCE) {
      throw new ConflictError('This order is not paid from the balance');
    }
    const payable = await this.resolvePayable(order.id);
    if (payable.paid || payable.closed) return null;

    const live = await this.livePayment(payable, PAYMENT_PROVIDER.BALANCE);
    if (live !== undefined) return live;

    const payment = await this.open(payable, PAYMENT_METHOD.BALANCE, PAYMENT_PROVIDER.BALANCE);
    return this.debitWallet(payment);
  }

  /** What a customer's wallet holds now: what an order paid from it at pickup has to fit. */
  async customerBalance(customerId: string): Promise<Money> {
    const userId = await this.repository.customerUserId(customerId);
    return userId === null ? money(0, 'UZS') : this.balance(userId);
  }

  /**
   * The payment a retried checkout gets back instead of a second charge. A link nobody has used at
   * the provider yet (PENDING, no transaction there) has its amount and its gateway baked in: after
   * a reprice, or when another way to pay is asked for, it would charge the old figure or the wrong
   * gateway. So it is cancelled — the provider holds nothing, there is nobody to call — and a fresh
   * one is made. A payment the provider holds or has settled is never touched.
   */
  private async livePayment(payable: Payable, providerId: string): Promise<Payment | undefined> {
    await this.closeAbandoned(payable.subject);
    for (const payment of await this.repository.findBySubject(payable.subject)) {
      if (payment.status === PAYMENT_STATUS.FAILED || payment.status === PAYMENT_STATUS.CANCELLED) {
        continue;
      }
      const stale =
        payment.status === PAYMENT_STATUS.PENDING &&
        payment.externalId === null &&
        (payment.amount !== payable.amount.amount || payment.provider !== providerId);
      if (!stale) return payment;
      // The order's payment status stays as it is: it still waits for the money, only the link
      // changes.
      if (await this.repository.cancelUnusedLink(payment.id, STALE_LINK)) continue;
      // A gateway took the link up a moment ago: it is that gateway's payment now, live after all.
      return this.getOrThrow(payment.id);
    }
    return undefined;
  }

  /** Click attempts for this subject that were never completed stop holding it for everyone else. */
  async closeAbandoned(subject: string): Promise<void> {
    for (const payment of await this.repository.findBySubject(subject)) {
      if (
        payment.provider === PAYMENT_PROVIDER.CLICK &&
        payment.status === PAYMENT_STATUS.AUTHORIZED &&
        Date.now() - payment.updatedAt.getTime() > CLICK_HOLD_MS
      ) {
        await this.repository.cancelIfOpen(payment.id, ABANDONED);
      }
    }
  }

  /** A new payment row for `payable`, at its amount now; told to the rest of the platform. */
  private async open(
    payable: Payable,
    method: PaymentMethod,
    providerId: string,
  ): Promise<Payment> {
    const payment = await this.repository.create({
      orderId: payable.orderId,
      purpose: payable.purpose,
      subject: payable.subject,
      customerId: payable.customerId,
      method,
      provider: providerId,
      amount: payable.amount.amount,
      currency: payable.amount.currency,
    });
    await this.publish(createEvent(PAYMENT_EVENT.CREATED, this.eventPayload(payment)));
    return payment;
  }

  /**
   * Pays from the customer's ledger on their own word: a short balance is refused rather than
   * overdrawn — the screen then offers Payme or Click for the same thing.
   */
  private async settleFromBalance(payment: Payment): Promise<Payment> {
    const settled = await this.debitWallet(payment);
    if (settled.status === PAYMENT_STATUS.FAILED) throw new PaymentFailedError(SHORT_BALANCE);
    return settled;
  }

  /**
   * One debit row, captured at once; FAILED (and said so in an event) when the wallet does not
   * cover the payment, which never overdraws it. The checks, the debit and the capture are one
   * serializable unit: of two payments racing for the same thing the second finds it paid, is
   * cancelled, and gets the first one back.
   */
  private async debitWallet(payment: Payment): Promise<Payment> {
    const userId = await this.repository.customerUserId(payment.customerId);
    const amount = money(payment.amount, payment.currency as Currency);
    const { payment: result, written } = await runSerializableWithRetry(this.prisma, async (tx) => {
      const { repository } = this;
      const rows = await repository.findBySubject(payment.subject, tx);
      const paid = rows.find(
        (row) =>
          row.status === PAYMENT_STATUS.CAPTURED ||
          row.status === PAYMENT_STATUS.PARTIALLY_REFUNDED,
      );
      if (paid !== undefined) {
        if (paid.id !== payment.id) {
          const extra = { failureReason: 'Already paid' };
          await repository.updateStatus(payment.id, PAYMENT_STATUS.CANCELLED, extra, tx);
        }
        return { payment: paid, written: false };
      }
      const own = rows.find((row) => row.id === payment.id);
      // Called off (paid at the door, say) since it was opened: nothing to take.
      if (own !== undefined && !CAPTURABLE.includes(own.status)) {
        return { payment: own, written: false };
      }

      const balance = userId === null ? 0 : await repository.walletBalance(userId, tx);
      if (userId === null || compare(money(balance, 'UZS'), amount) < 0) {
        const extra = { failureReason: SHORT_BALANCE };
        const failed = await repository.updateStatus(payment.id, PAYMENT_STATUS.FAILED, extra, tx);
        return { payment: failed, written: true };
      }
      await repository.appendWalletEntry(
        {
          userId,
          type: 'PAYMENT',
          amount: money(-amount.amount, amount.currency),
          orderId: payment.orderId,
          comment: payment.subject,
        },
        tx,
      );
      return { payment: await this.markCaptured(payment, tx), written: true };
    });
    if (!written) return result;
    if (result.status === PAYMENT_STATUS.FAILED) {
      await this.publish(
        createEvent(PAYMENT_EVENT.FAILED, {
          ...this.eventPayload(result),
          reason: SHORT_BALANCE,
        }),
      );
      return result;
    }
    await this.repository.recordTransaction({
      paymentId: payment.id,
      type: 'CHARGE',
      status: PAYMENT_STATUS.CAPTURED,
      amount: amount.amount,
      currency: amount.currency,
      externalId: null,
      idempotencyKey: `${payment.subject}:charge`,
      raw: null,
    });
    paymentsTotal.labels('balance', payment.method, PAYMENT_STATUS.CAPTURED).inc();
    await this.publish(
      createEvent(PAYMENT_EVENT.CAPTURED, {
        ...this.eventPayload(result),
        externalId: null,
        capturedAt: new Date().toISOString(),
      }),
    );
    return result;
  }

  /**
   * The flip to CAPTURED, and the order's own payment status with it: the event that follows is
   * delivered once, in memory, and an order left unpaid by a lost one is charged again at the door.
   */
  private async markCaptured(payment: Payment, tx: PrismaTransaction): Promise<Payment> {
    if (payment.purpose === PAYMENT_PURPOSE.ORDER && payment.orderId !== null) {
      await this.orders.setPaymentStatus(payment.orderId, PAYMENT_STATUS.CAPTURED, tx);
    }
    const extra = { paidAt: new Date() };
    return this.repository.updateStatus(payment.id, PAYMENT_STATUS.CAPTURED, extra, tx);
  }

  /**
   * Takes the money. For cash this is the courier confirming they collected it,
   * which also puts that cash on the courier's balance as a debt to settle.
   *
   * Settling is not something a customer, vendor or courier asks for: the provider callbacks, the
   * jobs and the delivery handler act as the platform, and the desk marks a bank transfer paid.
   */
  async capture(paymentId: string, collectedBy?: string): Promise<Payment> {
    this.assertSettler();
    const payment = await this.getOrThrow(paymentId);

    if (payment.status === PAYMENT_STATUS.CAPTURED) return payment;
    this.assertCapturable(payment);

    const amount = money(payment.amount, payment.currency as Currency);

    if (!NO_PROVIDER_METHODS.includes(payment.method)) {
      // A gateway payment with no transaction on the provider's side was never charged: there is
      // nothing to capture, and the provider's own capture would still answer "captured".
      if (payment.externalId === null) {
        throw new ConflictError('This payment has no provider transaction to capture');
      }
      const provider = this.provider(payment.provider);
      const result = await provider.capture(payment.externalId, amount);

      // A row already there is a retry, or another worker on the same payment. Either way the money
      // may not be written down yet (the first try can have died right after this row), so it is
      // `settle` that decides: it flips the payment once and tells everyone else it was done.
      await this.repository.recordTransaction({
        paymentId,
        type: 'CAPTURE',
        status: result.status,
        amount: amount.amount,
        currency: amount.currency,
        externalId: result.externalId,
        idempotencyKey: `payment:${paymentId}:capture`,
        raw: result.raw,
      });

      if (result.status !== PAYMENT_STATUS.CAPTURED) {
        throw new PaymentFailedError(result.failureReason ?? 'Capture failed');
      }
    }

    const { payment: captured, settled } = await this.settle(paymentId, collectedBy);
    // Somebody else got there between the read above and the write: their capture is the one that
    // counts, and a second CAPTURED event (or a second cash debt on the courier) is not.
    if (!settled) return captured;

    paymentsTotal.labels(payment.provider, payment.method, PAYMENT_STATUS.CAPTURED).inc();

    await this.publish(
      createEvent(PAYMENT_EVENT.CAPTURED, {
        ...this.eventPayload(captured),
        externalId: captured.externalId,
        capturedAt: new Date().toISOString(),
      }),
    );

    return captured;
  }

  /**
   * The order was paid at the door another way (`keep`: cash, or the courier's terminal). A charge
   * still open for it by any other method will not be paid now, and left open it could be: the
   * customer finishing an online checkout later would pay twice, and `create` would hand that row
   * back instead of one for what changed hands. Each is cancelled only while it is still open: a
   * capture that landed a moment earlier is money taken, and stays.
   */
  async cancelOpenCharges(orderId: string, keep: PaymentMethod, reason: string): Promise<number> {
    this.assertSettler();
    let cancelled = 0;
    for (const payment of await this.repository.findBySubject(orderId)) {
      if (payment.method === keep || !CAPTURABLE.includes(payment.status)) continue;
      const closed = await this.repository.cancelIfOpen(payment.id, reason);
      if (closed === null) continue;
      cancelled += 1;
      await this.voidAtProvider(closed, reason);
      await this.publish(
        createEvent(PAYMENT_EVENT.CANCELLED, { ...this.eventPayload(closed), reason }),
      );
    }
    return cancelled;
  }

  /**
   * Tells the gateway the charge is off, where there is one. Best effort: the row is cancelled
   * already, which is what stops it being captured here; a gateway that does not hear of it only
   * keeps a transaction that nobody will complete.
   */
  private async voidAtProvider(payment: Payment, reason: string): Promise<void> {
    if (NO_PROVIDER_METHODS.includes(payment.method) || payment.externalId === null) return;
    try {
      await this.provider(payment.provider).cancel(payment.externalId, reason);
    } catch (error) {
      this.logger.warn(
        { err: error, paymentId: payment.id },
        'open charge cancelled here, not at the provider',
      );
    }
  }

  /**
   * The flip to CAPTURED, and the courier's cash debt that goes with it, as one serializable unit:
   * the status is read again inside it, so two captures racing for one payment cannot both see
   * "not yet" and both write — one commits, the other retries and finds it done.
   */
  private async settle(
    paymentId: string,
    collectedBy: string | undefined,
  ): Promise<{ payment: Payment; settled: boolean }> {
    return runSerializableWithRetry(this.prisma, async (tx) => {
      const current = await this.repository.findById(paymentId, tx);
      if (current === null) throw new NotFoundError('Payment', paymentId);
      if (current.status === PAYMENT_STATUS.CAPTURED) return { payment: current, settled: false };
      this.assertCapturable(current);

      if (collectedBy !== undefined && NO_PROVIDER_METHODS.includes(current.method)) {
        // Cash the courier is now holding on the platform's behalf.
        await this.repository.appendWalletEntry(
          {
            userId: collectedBy,
            type: 'CASH_COLLECTED',
            amount: money(-current.amount, current.currency as Currency),
            orderId: current.orderId,
            comment: 'Cash collected on delivery',
          },
          tx,
        );
      }

      return { payment: await this.markCaptured(current, tx), settled: true };
    });
  }

  /**
   * Refunds, in part or in full. Refusing to refund more than was captured is the whole job here:
   * the money goes back through the provider where the provider can send it, and to the customer's
   * balance where it cannot (cash, and Payme and Click, which reverse only from their cabinet).
   */
  async refund(paymentId: string, input: RefundInput): Promise<Payment> {
    this.authorize(PERMISSION.PAYMENT_REFUND);
    const payment = await this.getOrThrow(paymentId);

    if (
      payment.status !== PAYMENT_STATUS.CAPTURED &&
      payment.status !== PAYMENT_STATUS.PARTIALLY_REFUNDED
    ) {
      throw new AppError(
        ERROR_CODE.PAYMENT_NOT_REFUNDABLE,
        409,
        'Only a captured payment can be refunded',
      );
    }

    const currency = payment.currency as Currency;
    const refundable = subtract(
      money(payment.amount, currency),
      money(payment.refundedAmount, currency),
    );
    const amount = input.amount ?? refundable;

    if (compare(amount, refundable) > 0 || amount.amount <= 0) {
      throw new ConflictError('Refund exceeds the remaining refundable amount');
    }

    // The amount is claimed in one statement before anything moves: two refunds of the same payment
    // (a double click, a retried job) must not each be told "there is still enough left" and each
    // pay it out, to the provider or as store credit.
    if (!(await this.repository.reserveRefund(paymentId, amount.amount, payment.amount))) {
      throw new ConflictError('Refund exceeds the remaining refundable amount');
    }

    // Only a failure before the money moved gives the claim back; once the provider or the ledger
    // has paid, the amount stays spent whatever the bookkeeping after it does.
    const unclaimed = async <T>(step: () => Promise<T>): Promise<T> => {
      try {
        return await step();
      } catch (error) {
        await this.repository.releaseRefund(paymentId, amount.amount);
        throw error;
      }
    };

    const record = (result: { status: PaymentStatus; externalId: string | null }, raw?: unknown) =>
      this.repository.recordTransaction({
        paymentId,
        type: 'REFUND',
        status: result.status,
        amount: amount.amount,
        currency: amount.currency,
        externalId: result.externalId,
        // Keyed on the amount so two different partial refunds both go through.
        idempotencyKey: `payment:${paymentId}:refund:${amount.amount}:${randomUUID()}`,
        raw,
      });

    if (this.refundsToBalance(payment)) {
      // Nothing goes back through the gateway, so the provider is not asked to pretend it did: the
      // money becomes store credit, and the row says so.
      await unclaimed(() => this.creditRefund(payment, amount, input.reason));
      if (!NO_PROVIDER_METHODS.includes(payment.method)) {
        await record({ status: PAYMENT_STATUS.REFUNDED, externalId: null }, { to: 'balance' });
      }
    } else {
      const provider = this.provider(payment.provider);
      const result = await unclaimed(async () => {
        const refunded = await provider.refund(payment.externalId ?? '', amount, input.reason);
        if (refunded.status === PAYMENT_STATUS.FAILED) {
          await record(refunded);
          throw new PaymentFailedError(refunded.failureReason ?? 'Refund failed');
        }
        return refunded;
      });
      await record(result);
    }

    const refreshed = await this.getOrThrow(paymentId);
    const remaining = subtract(
      money(refreshed.amount, currency),
      money(refreshed.refundedAmount, currency),
    );

    const updated = await this.repository.updateStatus(
      paymentId,
      remaining.amount === 0 ? PAYMENT_STATUS.REFUNDED : PAYMENT_STATUS.PARTIALLY_REFUNDED,
    );

    await this.publish(
      createEvent(PAYMENT_EVENT.REFUNDED, {
        ...this.eventPayload(updated),
        refundedAmount: amount.amount,
        reason: input.reason,
        full: remaining.amount === 0,
      }),
    );

    return updated;
  }

  /**
   * The gateway has already sent the whole payment back to the card (Payme's CancelTransaction on a
   * performed transaction): this only writes it down — refunded in full, the order following through
   * the event — and never pays the balance as well. Claimed from nothing returned yet: had part of it
   * gone to the balance meanwhile, the card refund would pay the customer a second time, so it is
   * refused instead. Only a verified provider callback says this.
   */
  async recordProviderReversal(paymentId: string, reason: string): Promise<Payment> {
    this.assertSystem('Only a provider callback reports its own reversal');
    const payment = await this.getOrThrow(paymentId);
    if (!(await this.repository.claimRefundFrom(payment.id, 0, payment.amount))) {
      throw new ConflictError('Part of this payment has already been returned to the balance');
    }
    await this.repository.recordTransaction({
      paymentId,
      type: 'REFUND',
      status: PAYMENT_STATUS.REFUNDED,
      amount: payment.amount,
      currency: payment.currency,
      externalId: payment.externalId,
      idempotencyKey: `${payment.provider}:${payment.externalId ?? payment.id}:reversal`,
      raw: { reason, to: 'card' },
    });
    // The reason is kept where a cancelled transaction keeps it: Payme asks for it back.
    const updated = await this.repository.updateStatus(payment.id, PAYMENT_STATUS.REFUNDED, {
      failureReason: reason,
    });
    await this.publish(
      createEvent(PAYMENT_EVENT.REFUNDED, {
        ...this.eventPayload(updated),
        refundedAmount: payment.amount,
        reason,
        full: true,
      }),
    );
    return updated;
  }

  /** Cash, the ledger, a bank transfer, and the gateways that reverse only from their cabinet. */
  private refundsToBalance(payment: Payment): boolean {
    return (
      NO_PROVIDER_METHODS.includes(payment.method) ||
      CABINET_REFUND_PROVIDERS.includes(payment.provider)
    );
  }

  /** Store credit for the payment's customer: where every refund the gateways cannot make goes. */
  private async creditRefund(payment: Payment, amount: Money, reason: string): Promise<void> {
    const userId = await this.repository.customerUserId(payment.customerId);
    if (userId === null) throw new NotFoundError('Customer', payment.customerId);
    await this.creditWallet({
      userId,
      type: 'REFUND',
      amount,
      orderId: payment.orderId,
      comment: reason,
    });
  }

  /**
   * The bill went down after the money was taken — a line the stall did not have, a lighter
   * weighing: what was paid above the order's total as it stands now goes back to the balance (the
   * gateways cannot return part of a payment; the balance is where every guarantee pays out). Read
   * fresh, claimed with a compare-and-set, so a second correction or a double tap never returns the
   * same money twice. The platform's own call (the guarantee handler).
   */
  async refundOverpayment(orderId: string): Promise<Money | null> {
    const held = await this.heldFor(orderId);
    if (held === undefined) return null;
    const order = await this.orders.get(orderId);
    const over = held.amount - held.refundedAmount - order.total;
    if (over <= 0) return null;
    return this.returnToBalance(held, over, 'bought less than was paid for');
  }

  /**
   * A paid order that will never reach the door: what is still held — not the bill, which may have
   * moved since — goes back to the balance. The platform's own call (the guarantee handler).
   */
  async refundRemainder(orderId: string, reason: string): Promise<Money | null> {
    const held = await this.heldFor(orderId);
    if (held === undefined) return null;
    const rest = held.amount - held.refundedAmount;
    if (rest <= 0) return null;
    return this.returnToBalance(held, rest, reason);
  }

  /** The payment that took the order's money, still holding some of it. */
  private async heldFor(orderId: string): Promise<Payment | undefined> {
    return (await this.repository.findBySubject(orderId)).find(
      (payment) =>
        payment.status === PAYMENT_STATUS.CAPTURED ||
        payment.status === PAYMENT_STATUS.PARTIALLY_REFUNDED,
    );
  }

  private async returnToBalance(
    payment: Payment,
    minor: number,
    reason: string,
  ): Promise<Money | null> {
    if (!(await this.repository.claimRefundFrom(payment.id, payment.refundedAmount, minor))) {
      return null;
    }
    const amount = money(minor, payment.currency as Currency);
    try {
      await this.creditRefund(payment, amount, reason);
    } catch (error) {
      await this.repository.releaseRefund(payment.id, minor);
      throw error;
    }
    const full = payment.refundedAmount + minor >= payment.amount;
    const updated = await this.repository.updateStatus(
      payment.id,
      full ? PAYMENT_STATUS.REFUNDED : PAYMENT_STATUS.PARTIALLY_REFUNDED,
    );
    // The order follows (order-payment handler) and the customer is told (order-notifications).
    await this.publish(
      createEvent(PAYMENT_EVENT.REFUNDED, {
        ...this.eventPayload(updated),
        refundedAmount: minor,
        reason,
        full,
      }),
    );
    return amount;
  }

  /**
   * Handles a provider callback. The signature is checked before anything in
   * the payload is believed: a webhook endpoint is public by necessity.
   *
   * What a verified callback may do is narrower than what it says: the payment is looked up inside
   * the tenant and among that provider's own, the amount it reports has to be the amount we asked
   * for before it can settle anything, and it can only move a payment forward.
   */
  async handleWebhook(providerId: string, request: WebhookRequest): Promise<void> {
    const provider = this.provider(providerId);
    const verification = await provider.verifyWebhook(request);

    if (!verification.valid) {
      throw new AppError(ERROR_CODE.WEBHOOK_SIGNATURE_INVALID, 401, 'Invalid webhook signature');
    }

    if (verification.externalId === null || verification.status === null) return;
    const { externalId, status, amount } = verification;

    // Past the signature the callback acts as the platform inside its tenant, like the Payme and
    // Click endpoints do; this is the only way an anonymous request ever reaches `capture`.
    const context = this.context();
    await runWithContext(
      systemContext(context.tenantId, `webhook:${providerId}:${externalId}`, context.locale),
      () => this.applyWebhook(providerId, externalId, status, amount),
    );
  }

  private async applyWebhook(
    providerId: string,
    externalId: string,
    status: PaymentStatus,
    reported: Money | undefined,
  ): Promise<void> {
    const payment = await this.repository.findByExternalId(externalId, providerId);
    if (payment === null || payment.provider !== providerId) {
      this.logger.warn({ externalId, providerId }, 'webhook for unknown payment');
      return;
    }

    // Providers resend callbacks; landing on the state we already hold is
    // normal and must not be treated as an error.
    if (payment.status === status) return;

    // Money coming in is only believed at the amount we asked for. A capture that does not state
    // its amount is refused too: "paid" without saying how much is not a confirmation.
    const capturing = status === PAYMENT_STATUS.CAPTURED;
    if (capturing && reported === undefined) {
      this.logger.error({ paymentId: payment.id, providerId }, 'webhook capture without an amount');
      throw new ConflictError('The callback does not state the amount paid');
    }
    if (
      (capturing || status === PAYMENT_STATUS.AUTHORIZED) &&
      reported !== undefined &&
      (reported.amount !== payment.amount || reported.currency !== payment.currency)
    ) {
      this.logger.error(
        { paymentId: payment.id, providerId, expected: payment.amount, reported: reported.amount },
        'webhook amount does not match the payment',
      );
      throw new ConflictError('The callback amount does not match the payment');
    }

    if (capturing) {
      await this.capture(payment.id);
      return;
    }

    if (!(WEBHOOK_MOVES[status] ?? []).includes(payment.status)) {
      this.logger.warn(
        { paymentId: payment.id, from: payment.status, to: status },
        'webhook would move the payment backwards or sideways: ignored',
      );
      return;
    }

    await this.repository.updateStatus(payment.id, status);

    if (status === PAYMENT_STATUS.FAILED) {
      await this.publish(
        createEvent(PAYMENT_EVENT.FAILED, {
          ...this.eventPayload(payment),
          reason: 'Provider reported failure',
        }),
      );
    }
  }

  /** The gateways this deployment has keys for: the only ones a screen may offer. */
  onlineProviders(): string[] {
    const offline: readonly string[] = [PAYMENT_PROVIDER.CASH, PAYMENT_PROVIDER.BALANCE];
    return [...this.providers.keys()].filter((id) => !offline.includes(id));
  }

  async list(filters: PaymentListFilters): Promise<PaginatedResult<Payment>> {
    const user = this.currentUser();
    this.authorize(PERMISSION.PAYMENT_READ);

    // The desk reads what it filters for, a customer only their own. Nobody else has payments to
    // read: a token without a customer profile must not mean "no scope", so it means no access.
    if (isDesk(user)) return this.repository.list(filters);
    if (user.customerId === undefined) throw new ForbiddenError('Payments are read by their payer');
    return this.repository.list({ ...filters, customerId: user.customerId });
  }

  async get(paymentId: string): Promise<Payment> {
    const payment = await this.getOrThrow(paymentId);
    const user = this.context().user;
    // The desk reads any payment of its tenant (the repository already scoped it); there is no
    // payment:read_any for can() to find, so asking it would refuse the desk.
    this.authorize(
      PERMISSION.PAYMENT_READ,
      user !== null && isDesk(user)
        ? undefined
        : { tenantId: payment.tenantId, customerId: payment.customerId },
    );
    return payment;
  }

  // ------------------------------------------------------------------ wallet

  /**
   * The ledger is the balance. Serializable, because the running total is read
   * and written: two concurrent payouts must not both start from the same
   * number and lose one of them.
   */
  async creditWallet(entry: WalletEntry): Promise<void> {
    await runSerializableWithRetry(this.prisma, (tx) =>
      this.repository.appendWalletEntry(entry, tx),
    );
  }

  /**
   * Cashback burns after CASHBACK.EXPIRES_DAYS. ponytail: no FIFO — each
   * expired grant debits min(grant, current balance), which never overdraws
   * and treats spending as "oldest first"; a real ledger with lots is the upgrade.
   */
  async expireCashback(now: Date = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - CASHBACK.EXPIRES_DAYS * 86_400_000);
    const grants = await this.repository.unexpiredCashback(cutoff);
    let expired = 0;
    for (const grant of grants) {
      const balance = await this.repository.walletBalance(grant.userId);
      const burn = Math.min(grant.amount, Math.max(0, balance));
      await this.creditWallet({
        userId: grant.userId,
        type: 'ADJUSTMENT',
        amount: money(-burn, grant.currency as Currency),
        comment: `expired:${grant.id}`,
      });
      expired += burn;
    }
    return expired;
  }

  async balance(userId: string): Promise<Money> {
    const amount = await this.repository.walletBalance(userId);
    return money(amount, 'UZS');
  }

  async walletHistory(userId: string, filters: { page?: number; pageSize?: number }) {
    return this.repository.walletHistory(userId, filters);
  }

  /** Courier earns their share once the trip is done. */
  async payoutCourier(userId: string, amount: Money, orderId: string): Promise<void> {
    await this.creditWallet({ userId, type: 'ORDER_PAYOUT', amount, orderId });
  }

  /** The signed-in user behind this request; null for callbacks and jobs, which act as the platform. */
  private payer(): AuthenticatedUser | null {
    const context = this.context();
    return context.system === true ? null : context.user;
  }

  /**
   * Everything `resolvePayable` can name is reachable from POST /payments, and the order's courier
   * may read an order — being a party to a thing is not being its payer. The platform itself
   * (callbacks, jobs) and the desk settle for other people (a stall's promotion is always the
   * desk's); everyone else pays only their own, and a missing id on the token is never the desk's.
   */
  private assertPayer(payable: Payable): void {
    if (this.context().system === true) return;
    const user = this.currentUser();
    if (isDesk(user)) return;
    const own =
      payable.purpose !== PAYMENT_PURPOSE.PROMO &&
      user.customerId !== undefined &&
      user.customerId === payable.customerId;
    if (!own) throw new ForbiddenError('Only the payer can pay for this');
  }

  /**
   * Who may settle a payment: the platform (provider callbacks, jobs, the delivery handler) and
   * the desk. Having a payment of one's own does not make it the payer's to mark paid.
   */
  private assertSettler(): void {
    if (this.context().system === true) return;
    if (!isDesk(this.currentUser())) {
      throw new ForbiddenError('Only the desk or a verified provider callback settles a payment');
    }
  }

  /** A cancelled, failed or refunded payment is not brought back to life by a late callback. */
  private assertCapturable(payment: Payment): void {
    if (!CAPTURABLE.includes(payment.status)) {
      throw new ConflictError(`A ${payment.status.toLowerCase()} payment cannot be captured`);
    }
  }

  /**
   * A wallet is spent on its owner's own word: never by a callback, the desk or another account.
   * The one charge the platform makes on it — a BALANCE order at pickup — has its own door,
   * `chargeOrderFromWallet`, where the owner's word is the payment method chosen at checkout.
   */
  private async assertOwnWallet(customerId: string): Promise<void> {
    const owner = await this.repository.customerUserId(customerId);
    const caller = this.payer();
    if (caller === null || owner !== caller.id) {
      throw new ForbiddenError('A wallet is paid from by its owner only');
    }
  }

  private providerIdFor(method: PaymentMethod, requested?: string): string {
    if (method === PAYMENT_METHOD.CASH) return 'cash';
    // A label for reports, not a provider: nothing is ever asked of a terminal payment's provider.
    if (method === PAYMENT_METHOD.CARD) return 'terminal';
    if (method === PAYMENT_METHOD.BALANCE) return 'balance';
    if (method === PAYMENT_METHOD.INVOICE) return 'invoice';
    if (requested !== undefined) return this.provider(requested).id;
    return this.defaultProvider;
  }

  private provider(id: string): PaymentProvider {
    const provider = this.providers.get(id);
    if (provider === undefined) {
      throw new AppError(
        ERROR_CODE.PROVIDER_ERROR,
        503,
        `Payment provider ${id} is not configured`,
      );
    }
    return provider;
  }

  private async getOrThrow(paymentId: string): Promise<Payment> {
    const payment = await this.repository.findById(paymentId);
    if (payment === null) throw new NotFoundError('Payment', paymentId);
    return payment;
  }

  private eventPayload(payment: Payment) {
    return {
      paymentId: payment.id,
      orderId: payment.orderId,
      purpose: payment.purpose,
      subject: payment.subject,
      customerId: payment.customerId,
      amount: payment.amount,
      currency: payment.currency,
      method: payment.method,
      provider: payment.provider,
    };
  }
}
