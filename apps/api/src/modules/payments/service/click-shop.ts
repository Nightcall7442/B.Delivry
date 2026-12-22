/**
 * Click SHOP API — the two callbacks Click makes while a customer pays on
 * my.click.uz: Prepare (may this order be paid for this amount?) and
 * Complete (the money moved, or the customer gave up). Both are signed with
 * an MD5 over the fields and the merchant secret; both answer with Click's
 * flat JSON and its own error codes.
 */
import { PAYMENT_METHOD, PAYMENT_STATUS, type PaymentStatus } from '@bazar/constants';
import type { Payment } from '@prisma/client';
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import type { Logger } from '../../../infrastructure/logger/index.js';
import type { PaymentsRepository } from '../repository/payments.repository.js';
import type { Payable } from '../types/index.js';
import { findPayable, type PaymentsService } from './payments.service.js';

export const CLICK_ERROR = {
  SUCCESS: 0,
  SIGN_CHECK_FAILED: -1,
  INCORRECT_AMOUNT: -2,
  ACTION_NOT_FOUND: -3,
  ALREADY_PAID: -4,
  USER_NOT_FOUND: -5,
  TRANSACTION_NOT_FOUND: -6,
  FAILED_TO_UPDATE: -7,
  BAD_REQUEST: -8,
  TRANSACTION_CANCELLED: -9,
} as const;

/** Click declares `merchant_prepare_id` an int: a millisecond timestamp does not fit one. */
const MAX_PREPARE_ID = 2_147_483_647;

const PROVIDER = 'click';

const ACTION = { PREPARE: 0, COMPLETE: 1 } as const;

const prepareKey = (clickTransId: string): string => `click:${clickTransId}:prepare`;

export interface ClickRequest {
  click_trans_id?: string;
  service_id?: string;
  click_paydoc_id?: string;
  merchant_trans_id?: string;
  merchant_prepare_id?: string;
  amount?: string;
  action?: string;
  error?: string;
  error_note?: string;
  sign_time?: string;
  sign_string?: string;
}

export interface ClickResponse {
  click_trans_id: string;
  merchant_trans_id: string;
  merchant_prepare_id?: number;
  merchant_confirm_id?: number;
  error: number;
  error_note: string;
}

interface Deps {
  repository: PaymentsRepository;
  payments: PaymentsService;
  logger: Logger;
  settings: { serviceId: string; secretKey: string };
}

/** Click sends soum with two decimals; everything here is stored in tiyin. */
const tiyin = (amount: string | undefined): number => Math.round(Number(amount) * 100);

const answer = (body: ClickRequest, error: number, note: string): ClickResponse => ({
  click_trans_id: body.click_trans_id ?? '',
  merchant_trans_id: body.merchant_trans_id ?? '',
  error,
  error_note: note,
});

/**
 * What a transaction that is already over answers, or null while it is open. «Already paid» is said
 * only of the transaction that was itself paid: Click takes it as our confirmation of the charge.
 */
function settledAnswer(body: ClickRequest, status: PaymentStatus): ClickResponse | null {
  switch (status) {
    case PAYMENT_STATUS.PENDING:
    case PAYMENT_STATUS.AUTHORIZED:
      return null;
    case PAYMENT_STATUS.CANCELLED:
    case PAYMENT_STATUS.FAILED:
      return answer(body, CLICK_ERROR.TRANSACTION_CANCELLED, 'Transaction cancelled');
    default:
      return answer(body, CLICK_ERROR.ALREADY_PAID, 'Already paid');
  }
}

export class ClickShopApi {
  constructor(private readonly deps: Deps) {}

  async handle(body: ClickRequest): Promise<ClickResponse> {
    if (!this.signed(body)) return answer(body, CLICK_ERROR.SIGN_CHECK_FAILED, 'SIGN CHECK FAILED');
    // Both of these are `CLICK_*` env values that may be present and blank; a blank service id
    // would match a request that simply leaves it out.
    if (this.deps.settings.serviceId === '' || body.service_id !== this.deps.settings.serviceId) {
      return answer(body, CLICK_ERROR.BAD_REQUEST, 'Unknown service');
    }

    const action = Number(body.action);
    try {
      if (action === ACTION.PREPARE) return await this.prepare(body);
      if (action === ACTION.COMPLETE) return await this.complete(body);
    } catch (error) {
      this.deps.logger.error({ err: error, action }, 'click callback failed');
      return answer(body, CLICK_ERROR.FAILED_TO_UPDATE, 'Failed to update');
    }
    return answer(body, CLICK_ERROR.ACTION_NOT_FOUND, 'Action not found');
  }

  /** May this be paid, for this amount? Nothing has been charged yet, so any doubt is a refusal. */
  private async prepare(body: ClickRequest): Promise<ClickResponse> {
    const payable = await findPayable(this.deps.payments, body.merchant_trans_id ?? '');
    if (payable === null) return answer(body, CLICK_ERROR.USER_NOT_FOUND, 'Order not found');
    if (payable.paid) return answer(body, CLICK_ERROR.ALREADY_PAID, 'Already paid');
    if (payable.closed) return answer(body, CLICK_ERROR.TRANSACTION_CANCELLED, 'Order is closed');
    if (tiyin(body.amount) !== payable.amount.amount) {
      return answer(body, CLICK_ERROR.INCORRECT_AMOUNT, 'Incorrect parameter amount');
    }

    // Click repeats a Prepare it got no answer to: the same transaction gets the same answer.
    const transId = body.click_trans_id ?? '';
    const known = await this.deps.repository.findByExternalId(transId, PROVIDER);
    if (known !== null) {
      if (known.subject !== payable.subject) {
        return answer(body, CLICK_ERROR.BAD_REQUEST, 'Transaction belongs to another order');
      }
      const over = settledAnswer(body, known.status);
      if (over !== null) return over;
    }

    const payment = known ?? (await this.takeUp(payable, transId));
    const prepareId =
      (await this.prepareIdOf(payment.id, transId)) ??
      (await this.recordPrepare(payment, body, transId));
    if (prepareId === null) {
      // The same Prepare is being handled twice at once and the other one got to write its id. This
      // row must not stay behind under the same transaction; Click asks again and finds that one.
      if (known === null) {
        await this.deps.repository.updateStatus(payment.id, PAYMENT_STATUS.CANCELLED, {
          externalId: null,
          failureReason: 'duplicate click prepare',
        });
      }
      return answer(body, CLICK_ERROR.FAILED_TO_UPDATE, 'Failed to update');
    }

    return { ...answer(body, CLICK_ERROR.SUCCESS, 'Success'), merchant_prepare_id: prepareId };
  }

  /**
   * The card has been charged, or the customer gave up. The transaction is looked at before the
   * order: what Click says about its own transaction holds whatever has happened to the order since.
   */
  private async complete(body: ClickRequest): Promise<ClickResponse> {
    const transId = body.click_trans_id ?? '';
    // Click's own transactions only, inside this tenant: another provider's id is not ours to settle.
    const payment = await this.deps.repository.findByExternalId(transId, PROVIDER);
    if (payment === null || payment.subject !== body.merchant_trans_id) {
      return answer(body, CLICK_ERROR.TRANSACTION_NOT_FOUND, 'Transaction not found');
    }
    const prepareId = await this.prepareIdOf(payment.id, transId);
    if (prepareId === null || String(prepareId) !== body.merchant_prepare_id) {
      return answer(body, CLICK_ERROR.TRANSACTION_NOT_FOUND, 'Prepare id mismatch');
    }

    const over = settledAnswer(body, payment.status);
    if (over !== null) return over;

    // Click reports its own failure (customer backed out, card declined).
    if (Number(body.error) < 0) {
      return this.callOff(body, payment.id, body.error_note ?? `click error ${body.error}`);
    }
    // What Click reports it took has to be what this payment was opened for.
    if (tiyin(body.amount) !== payment.amount) {
      return answer(body, CLICK_ERROR.INCORRECT_AMOUNT, 'Incorrect parameter amount');
    }

    // Since Prepare the order may have been called off, paid another way or repriced. This money
    // buys nothing then: it is refused, never confirmed, and a person has to see that it goes back.
    const payable = await findPayable(this.deps.payments, payment.subject);
    if (
      payable === null ||
      payable.paid ||
      payable.closed ||
      payable.amount.amount !== payment.amount
    ) {
      const refused = await this.callOff(body, payment.id, 'order changed after click prepare');
      if (refused.error === CLICK_ERROR.TRANSACTION_CANCELLED) {
        this.deps.logger.error(
          { paymentId: payment.id, subject: payment.subject, clickTransId: transId },
          'click charged for an order that can no longer be paid: check the refund with Click',
        );
      }
      return refused;
    }

    await this.deps.payments.capture(payment.id);
    return { ...answer(body, CLICK_ERROR.SUCCESS, 'Success'), merchant_confirm_id: prepareId };
  }

  /**
   * The payment row this transaction pays through: the link the checkout made, if nobody has used
   * it, or one of its own. Never another transaction's, which may still complete.
   */
  private async takeUp(payable: Payable, transId: string): Promise<Payment> {
    const { repository } = this.deps;
    const amount = payable.amount.amount;
    const mine = (await repository.findBySubject(payable.subject)).filter(
      (payment) => payment.provider === PROVIDER,
    );
    for (const link of mine) {
      if (link.status !== PAYMENT_STATUS.PENDING || link.externalId !== null) continue;
      if (await repository.takeUpLink(link.id, transId, amount)) return link;
    }
    const created = await repository.create({
      orderId: payable.orderId,
      purpose: payable.purpose,
      subject: payable.subject,
      customerId: payable.customerId,
      method: PAYMENT_METHOD.ONLINE,
      provider: PROVIDER,
      amount,
      currency: payable.amount.currency,
    });
    // The checkout hands the newest open payment back to a customer who asks again, so it keeps the
    // way to pay the earlier attempt had.
    const link = mine.find((payment) => payment.amount === amount && payment.confirmationUrl);
    return repository.updateStatus(created.id, PAYMENT_STATUS.AUTHORIZED, {
      externalId: transId,
      confirmationUrl: link?.confirmationUrl ?? null,
    });
  }

  /** Writes down a new prepare id; null when this transaction already has one. */
  private async recordPrepare(
    payment: Payment,
    body: ClickRequest,
    transId: string,
  ): Promise<number | null> {
    const prepareId = randomInt(1, MAX_PREPARE_ID);
    const recorded = await this.deps.repository.recordTransaction({
      paymentId: payment.id,
      type: 'CHARGE',
      status: PAYMENT_STATUS.AUTHORIZED,
      amount: tiyin(body.amount),
      currency: payment.currency,
      externalId: transId,
      idempotencyKey: prepareKey(transId),
      raw: { prepareId, body },
    });
    return recorded ? prepareId : null;
  }

  /** Cancels the payment while it is still open; one captured a moment ago keeps its money. */
  private async callOff(
    body: ClickRequest,
    paymentId: string,
    reason: string,
  ): Promise<ClickResponse> {
    if ((await this.deps.repository.cancelIfOpen(paymentId, reason)) === null) {
      const current = await this.deps.repository.findById(paymentId);
      const over = current === null ? null : settledAnswer(body, current.status);
      if (over !== null) return over;
    }
    return answer(body, CLICK_ERROR.TRANSACTION_CANCELLED, 'Transaction cancelled');
  }

  /** md5(click_trans_id + service_id + secret + merchant_trans_id [+ prepare_id] + amount + action + sign_time). */
  private signed(body: ClickRequest): boolean {
    // No secret, no signature to check against: an empty key would let anyone compute a valid one.
    if (this.deps.settings.secretKey === '') return false;
    const parts = [
      body.click_trans_id ?? '',
      body.service_id ?? '',
      this.deps.settings.secretKey,
      body.merchant_trans_id ?? '',
      ...(Number(body.action) === ACTION.COMPLETE ? [body.merchant_prepare_id ?? ''] : []),
      body.amount ?? '',
      body.action ?? '',
      body.sign_time ?? '',
    ];
    const expected = createHash('md5').update(parts.join('')).digest('hex');
    const given = (body.sign_string ?? '').toLowerCase();
    return (
      given.length === expected.length &&
      timingSafeEqual(Buffer.from(given, 'utf8'), Buffer.from(expected, 'utf8'))
    );
  }

  /** The id Click was given for this transaction, if its Prepare got that far. */
  private async prepareIdOf(paymentId: string, clickTransId: string): Promise<number | null> {
    const rows = await this.deps.repository.transactionsOf(paymentId);
    const key = prepareKey(clickTransId);
    const raw = rows.find((row) => row.idempotencyKey === key)?.raw as {
      prepareId?: number;
    } | null;
    return typeof raw?.prepareId === 'number' ? raw.prepareId : null;
  }
}
