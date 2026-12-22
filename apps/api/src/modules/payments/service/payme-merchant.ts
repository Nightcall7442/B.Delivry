/**
 * Payme Merchant API — the JSON-RPC endpoint Payme calls while a customer
 * pays on checkout.paycom.uz. Payme drives the transaction: it asks whether
 * the order can be paid, creates its transaction against our order, performs
 * it, and cancels it; we answer with the exact shapes and error codes its
 * spec lists, because anything else is a failed integration check.
 *
 * Our Payment row is the transaction: `externalId` is Payme's id, the status
 * maps onto Payme's `state`, and the transaction rows carry the timestamps.
 */
import { PAYMENT_METHOD, PAYMENT_STATUS } from '@bazar/constants';
import type { Payment, PaymentTransaction } from '@prisma/client';
import { ConflictError } from '../../../common/errors/index.js';
import type { Logger } from '../../../infrastructure/logger/index.js';
import type { PaymentsRepository } from '../repository/payments.repository.js';
import { findPayable, type PaymentsService } from './payments.service.js';

/** Payme's transaction states. */
const STATE = { CREATED: 1, PERFORMED: 2, CANCELLED: -1, CANCELLED_AFTER_PERFORM: -2 } as const;

const PROVIDER = 'payme';

/** Twelve hours: a created transaction Payme never performed is dead. */
const TRANSACTION_TIMEOUT_MS = 12 * 60 * 60 * 1000;

/**
 * Payme's cancel reasons we give ourselves. 3 is its «ошибка выполнения транзакции»: the order
 * changed under the transaction (called off, paid another way, repriced) and cannot be performed.
 */
const CANCEL_REASON = { ORDER_CHANGED: 3, TIMEOUT: 4, REFUND: 5 } as const;

const MESSAGES = {
  auth: { ru: 'Недостаточно привилегий', uz: 'Huquq yetarli emas', en: 'Insufficient privilege' },
  method: { ru: 'Метод не найден', uz: 'Metod topilmadi', en: 'Method not found' },
  request: { ru: 'Неверный запрос', uz: "Noto'g'ri so'rov", en: 'Invalid request' },
  order: { ru: 'Заказ не найден', uz: 'Buyurtma topilmadi', en: 'Order not found' },
  paid: { ru: 'Заказ уже оплачен', uz: "Buyurtma allaqachon to'langan", en: 'Order already paid' },
  closed: {
    ru: 'Заказ отменён или закрыт',
    uz: 'Buyurtma bekor qilingan yoki yopilgan',
    en: 'Order is cancelled or closed',
  },
  amount: { ru: 'Неверная сумма', uz: "Noto'g'ri summa", en: 'Incorrect amount' },
  busy: {
    ru: 'По заказу уже есть активная транзакция',
    uz: 'Buyurtma bo‘yicha faol tranzaksiya mavjud',
    en: 'Another transaction is in progress for this order',
  },
  state: {
    ru: 'Невозможно выполнить операцию',
    uz: 'Amalni bajarib bo‘lmaydi',
    en: 'Cannot perform operation',
  },
  missing: {
    ru: 'Транзакция не найдена',
    uz: 'Tranzaksiya topilmadi',
    en: 'Transaction not found',
  },
  cancel: {
    ru: 'Заказ выполнен, отмена невозможна',
    uz: 'Buyurtma bajarilgan, bekor qilib bo‘lmaydi',
    en: 'Order is complete, cannot cancel',
  },
  refunded: {
    ru: 'Часть платежа уже возвращена, отмена невозможна',
    uz: 'To‘lovning bir qismi allaqachon qaytarilgan, bekor qilib bo‘lmaydi',
    en: 'Part of the payment was already refunded, cannot cancel',
  },
} as const;

export const PAYME_ERROR = {
  INSUFFICIENT_PRIVILEGE: -32504,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  CANNOT_PERFORM: -31008,
  CANNOT_CANCEL: -31007,
  TRANSACTION_NOT_FOUND: -31003,
  WRONG_AMOUNT: -31001,
  ORDER_NOT_FOUND: -31050,
  ORDER_PAID: -31051,
  ORDER_CLOSED: -31052,
  ORDER_BUSY: -31099,
} as const;

export class PaymeError extends Error {
  constructor(
    readonly code: number,
    readonly text: { ru: string; uz: string; en: string },
    readonly data?: string,
  ) {
    super(text.en);
  }
}

export interface RpcRequest {
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
}

export type RpcResponse =
  | { jsonrpc: '2.0'; id: number | string | null; result: unknown }
  | {
      jsonrpc: '2.0';
      id: number | string | null;
      error: { code: number; message: { ru: string; uz: string; en: string }; data?: string };
    };

interface Deps {
  repository: PaymentsRepository;
  payments: PaymentsService;
  logger: Logger;
}

export class PaymeMerchantApi {
  constructor(private readonly deps: Deps) {}

  /** One entry point: dispatches by method and wraps the answer in JSON-RPC. */
  async handle(body: RpcRequest): Promise<RpcResponse> {
    const id = body.id ?? null;
    try {
      const result = await this.dispatch(body.method, body.params ?? {});
      return { jsonrpc: '2.0', id, result };
    } catch (error) {
      if (error instanceof PaymeError) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: error.code,
            message: error.text,
            ...(error.data ? { data: error.data } : {}),
          },
        };
      }
      this.deps.logger.error({ err: error, method: body.method }, 'payme rpc failed');
      return {
        jsonrpc: '2.0',
        id,
        error: { code: PAYME_ERROR.INVALID_REQUEST, message: MESSAGES.request },
      };
    }
  }

  private async dispatch(method: string | undefined, params: Record<string, unknown>) {
    switch (method) {
      case 'CheckPerformTransaction':
        return this.checkPerform(params);
      case 'CreateTransaction':
        return this.create(params);
      case 'PerformTransaction':
        return this.perform(params);
      case 'CancelTransaction':
        return this.cancel(params);
      case 'CheckTransaction':
        return this.check(params);
      case 'GetStatement':
        return this.statement(params);
      default:
        throw new PaymeError(PAYME_ERROR.METHOD_NOT_FOUND, MESSAGES.method);
    }
  }

  // ------------------------------------------------------------- methods

  private async checkPerform(params: Record<string, unknown>) {
    await this.payable(params);
    return { allow: true };
  }

  private async create(params: Record<string, unknown>) {
    const transactionId = str(params['id']);
    const time = num(params['time']);
    if (transactionId === null || time === null) {
      throw new PaymeError(PAYME_ERROR.INVALID_REQUEST, MESSAGES.request);
    }

    const existing = await this.deps.repository.findByExternalId(transactionId, PROVIDER);
    if (existing !== null) {
      // Payme retries CreateTransaction; the same id must get the same answer.
      if (stateOf(existing) !== STATE.CREATED) {
        throw new PaymeError(PAYME_ERROR.CANNOT_PERFORM, MESSAGES.state);
      }
      if (Date.now() - time > TRANSACTION_TIMEOUT_MS) {
        await this.cancelPayment(existing, CANCEL_REASON.TIMEOUT);
        throw new PaymeError(PAYME_ERROR.CANNOT_PERFORM, MESSAGES.state);
      }
      return {
        create_time: await this.createTime(existing),
        transaction: existing.id,
        state: STATE.CREATED,
      };
    }

    const { payable, amount } = await this.payable(params);

    await this.deps.payments.closeAbandoned(payable.subject);
    const live = (await this.deps.repository.findBySubject(payable.subject)).find(
      (payment) =>
        payment.externalId !== null &&
        payment.externalId !== transactionId &&
        stateOf(payment) === STATE.CREATED,
    );
    if (live !== undefined) throw new PaymeError(PAYME_ERROR.ORDER_BUSY, MESSAGES.busy);

    // Reuse the pending row the checkout created, or open one now: a customer
    // who paid straight from a Payme link never called POST /payments.
    const pending =
      (await this.deps.repository.findBySubject(payable.subject)).find(
        (payment) => payment.provider === 'payme' && payment.status === PAYMENT_STATUS.PENDING,
      ) ??
      (await this.deps.repository.create({
        orderId: payable.orderId,
        purpose: payable.purpose,
        subject: payable.subject,
        customerId: payable.customerId,
        method: PAYMENT_METHOD.ONLINE,
        provider: 'payme',
        amount,
        currency: payable.amount.currency,
      }));

    await this.deps.repository.recordTransaction({
      paymentId: pending.id,
      type: 'CHARGE',
      status: PAYMENT_STATUS.AUTHORIZED,
      amount,
      currency: payable.amount.currency,
      externalId: transactionId,
      idempotencyKey: `payme:${transactionId}:create`,
      raw: { time, params },
    });
    // The amount Payme just agreed to charge, which `payable` has already checked against the order:
    // a checkout row opened before a reprice must not capture at its old figure.
    const created = await this.deps.repository.updateStatus(pending.id, PAYMENT_STATUS.AUTHORIZED, {
      externalId: transactionId,
      amount,
    });

    return { create_time: time, transaction: created.id, state: STATE.CREATED };
  }

  private async perform(params: Record<string, unknown>) {
    const payment = await this.transaction(params);
    const state = stateOf(payment);

    if (state === STATE.PERFORMED) {
      return {
        transaction: payment.id,
        perform_time: payment.paidAt?.getTime() ?? 0,
        state: STATE.PERFORMED,
      };
    }
    if (state !== STATE.CREATED) throw new PaymeError(PAYME_ERROR.CANNOT_PERFORM, MESSAGES.state);

    const createdAt = await this.createTime(payment);
    if (Date.now() - createdAt > TRANSACTION_TIMEOUT_MS) {
      await this.cancelPayment(payment, CANCEL_REASON.TIMEOUT);
      throw new PaymeError(PAYME_ERROR.CANNOT_PERFORM, MESSAGES.state);
    }
    // Between CreateTransaction and now the order may have been called off, paid another way or
    // repriced: money taken now would only have to go back, so the transaction is cancelled instead.
    if (!(await this.stillPayable(payment))) {
      await this.cancelPayment(payment, CANCEL_REASON.ORDER_CHANGED);
      throw new PaymeError(PAYME_ERROR.CANNOT_PERFORM, MESSAGES.state);
    }

    const captured = await this.deps.payments.capture(payment.id);
    return {
      transaction: captured.id,
      perform_time: captured.paidAt?.getTime() ?? Date.now(),
      state: STATE.PERFORMED,
    };
  }

  private async cancel(params: Record<string, unknown>) {
    const payment = await this.transaction(params);
    const reason = num(params['reason']) ?? 0;
    const state = stateOf(payment);

    if (state === STATE.CREATED) {
      const cancelled = await this.cancelPayment(payment, reason);
      return {
        transaction: payment.id,
        cancel_time: cancelled.updatedAt.getTime(),
        state: STATE.CANCELLED,
      };
    }
    if (state === STATE.PERFORMED) {
      // Money already moved: only refundable while the goods are not delivered.
      const payable = await this.deps.payments.resolvePayable(payment.subject);
      if (!payable.refundable) {
        throw new PaymeError(PAYME_ERROR.CANNOT_CANCEL, MESSAGES.cancel);
      }
      // Payme sends the whole amount back to the card. Part of it (or all) already went to the
      // balance — a line the stall did not have, a desk refund — so that would pay twice.
      if (payment.refundedAmount > 0) {
        throw new PaymeError(PAYME_ERROR.CANNOT_CANCEL, MESSAGES.refunded);
      }
      // Recorded only: the money is on its way back to the card, not to the balance.
      const reversed = await this.deps.payments
        .recordProviderReversal(payment.id, reasonText(reason))
        .catch((error: unknown) => {
          // A balance refund landed between the read above and the claim.
          if (error instanceof ConflictError) {
            throw new PaymeError(PAYME_ERROR.CANNOT_CANCEL, MESSAGES.refunded);
          }
          throw error;
        });
      return {
        transaction: payment.id,
        cancel_time: reversed.updatedAt.getTime(),
        state: STATE.CANCELLED_AFTER_PERFORM,
      };
    }
    // Already cancelled: same answer as the first time.
    return { transaction: payment.id, cancel_time: payment.updatedAt.getTime(), state };
  }

  private async check(params: Record<string, unknown>) {
    const payment = await this.transaction(params);
    const state = stateOf(payment);
    const cancelled = state === STATE.CANCELLED || state === STATE.CANCELLED_AFTER_PERFORM;
    return {
      create_time: await this.createTime(payment),
      perform_time: payment.paidAt?.getTime() ?? 0,
      cancel_time: cancelled ? payment.updatedAt.getTime() : 0,
      transaction: payment.id,
      state,
      reason: cancelled ? Number(payment.failureReason?.replace(/\D/g, '') || 0) || null : null,
    };
  }

  private async statement(params: Record<string, unknown>) {
    const from = num(params['from']) ?? 0;
    const to = num(params['to']) ?? Date.now();
    const rows = await this.deps.repository.paymeTransactions(from, to);
    const transactions = rows.map(({ payment, externalId, raw, createdAt }) => {
      const state = stateOf(payment);
      const time = (raw as { time?: number } | null)?.time ?? createdAt.getTime();
      return {
        id: externalId,
        time,
        amount: payment.amount,
        account: { order_id: payment.orderId },
        create_time: time,
        perform_time: payment.paidAt?.getTime() ?? 0,
        cancel_time: state < 0 ? payment.updatedAt.getTime() : 0,
        transaction: payment.id,
        state,
        reason: state < 0 ? Number(payment.failureReason?.replace(/\D/g, '') || 0) || null : null,
      };
    });
    return { transactions };
  }

  // ------------------------------------------------------------- helpers

  /** Whatever `account.order_id` names, checked to be payable for `amount`. */
  private async payable(params: Record<string, unknown>) {
    const account = (params['account'] ?? {}) as Record<string, unknown>;
    const subject = str(account['order_id']);
    const amount = num(params['amount']);
    if (subject === null)
      throw new PaymeError(PAYME_ERROR.ORDER_NOT_FOUND, MESSAGES.order, 'order_id');

    const payable = await findPayable(this.deps.payments, subject);
    if (payable === null)
      throw new PaymeError(PAYME_ERROR.ORDER_NOT_FOUND, MESSAGES.order, 'order_id');
    if (payable.paid) {
      throw new PaymeError(PAYME_ERROR.ORDER_PAID, MESSAGES.paid, 'order_id');
    }
    if (payable.closed) {
      throw new PaymeError(PAYME_ERROR.ORDER_CLOSED, MESSAGES.closed, 'order_id');
    }
    // Payme sends tiyin; totals are stored in tiyin. No conversion, no rounding.
    if (amount === null || amount !== payable.amount.amount) {
      throw new PaymeError(PAYME_ERROR.WRONG_AMOUNT, MESSAGES.amount);
    }
    return { payable, amount };
  }

  private async transaction(params: Record<string, unknown>): Promise<Payment> {
    const transactionId = str(params['id']);
    // Payme's own transactions only: a Click id that happens to read the same is not Payme's.
    const payment =
      transactionId === null
        ? null
        : await this.deps.repository.findByExternalId(transactionId, PROVIDER);
    if (payment === null) throw new PaymeError(PAYME_ERROR.TRANSACTION_NOT_FOUND, MESSAGES.missing);
    return payment;
  }

  /** The transaction may still be performed: its order is open, unpaid, and costs what it holds. */
  private async stillPayable(payment: Payment): Promise<boolean> {
    const payable = await findPayable(this.deps.payments, payment.subject);
    return (
      payable !== null &&
      !payable.paid &&
      !payable.closed &&
      payable.amount.amount === payment.amount &&
      payable.amount.currency === payment.currency
    );
  }

  private async cancelPayment(payment: Payment, reason: number): Promise<Payment> {
    await this.deps.repository.recordTransaction({
      paymentId: payment.id,
      type: 'CANCEL',
      status: PAYMENT_STATUS.CANCELLED,
      amount: payment.amount,
      currency: payment.currency,
      externalId: payment.externalId,
      idempotencyKey: `payme:${payment.externalId}:cancel`,
      raw: { reason },
    });
    return this.deps.repository.updateStatus(payment.id, PAYMENT_STATUS.CANCELLED, {
      failureReason: reasonText(reason),
    });
  }

  /**
   * Payme's `time` from CreateTransaction, kept on that call's own row. The checkout link writes a
   * CHARGE row too, hours earlier perhaps: its age is not the transaction's.
   */
  private async createTime(payment: Payment): Promise<number> {
    const rows = await this.deps.repository.transactionsOf(payment.id);
    const key = `payme:${payment.externalId}:create`;
    const created = rows.find((row: PaymentTransaction) => row.idempotencyKey === key);
    const raw = created?.raw as { time?: number } | null | undefined;
    return raw?.time ?? created?.createdAt.getTime() ?? payment.createdAt.getTime();
  }
}

/** How a cancel reason is kept on the payment; CheckTransaction reads the number back out of it. */
const REASON_PREFIX = 'payme reason';
const reasonText = (reason: number) => `${REASON_PREFIX} ${reason}`;

/**
 * Our status → Payme state. Partial refunds do not exist in Payme's model, and neither does money
 * the platform paid back to the balance: on Payme's side that transaction is still performed. Only
 * a reversal Payme made itself (its CancelTransaction) is «cancelled after perform».
 */
function stateOf(payment: Payment): number {
  switch (payment.status) {
    case PAYMENT_STATUS.AUTHORIZED:
      return STATE.CREATED;
    case PAYMENT_STATUS.CAPTURED:
    case PAYMENT_STATUS.PARTIALLY_REFUNDED:
      return STATE.PERFORMED;
    case PAYMENT_STATUS.REFUNDED:
      return payment.failureReason?.startsWith(REASON_PREFIX) === true
        ? STATE.CANCELLED_AFTER_PERFORM
        : STATE.PERFORMED;
    case PAYMENT_STATUS.CANCELLED:
    case PAYMENT_STATUS.FAILED:
      return STATE.CANCELLED;
    default:
      return 0;
  }
}

const str = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;
const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
