/**
 * «Позвонить мне» without the call. The stall does not have a line of an order whose customer asked
 * to be called: the courier asks in the app, the customer taps «Заменить похожим» or «Убрать», and
 * the courier sees the answer while still at the counter. Nobody answers in time — the desk's
 * fallback stands, written down by the clock, so the courier is never left waiting.
 *
 * The answer binds the bill: a line the customer (or the clock) took out may not be bought after all
 * (`OrdersService.reprice` checks it).
 */
import {
  PERMISSION,
  SUBSTITUTION_ANSWERED_BY,
  SUBSTITUTION_POLICY,
  WEIGHING_STATUSES,
  isTerminalOrderStatus,
  type SubstitutionAnswer,
  type SubstitutionAnsweredBy,
} from '@bazar/constants';
import type { SubstitutionsPolicy } from '@bazar/types';
import type { SubstitutionAsk } from '@prisma/client';
import { BaseService, type ServiceDeps } from '../../../common/base/base.service.js';
import {
  ConflictError,
  ERROR_CODE,
  ForbiddenError,
  NotFoundError,
} from '../../../common/errors/index.js';
import { createEvent } from '../../../events/event-bus.js';
import type { JobQueue } from '../../../infrastructure/redis/queue.js';
import { substitutionAsks } from '../../../infrastructure/telemetry/metrics.js';
import { JOB, JOB_QUEUE } from '../../../jobs/queues.js';
import { standingOn } from '../domain/order-party.js';
import { ORDER_EVENT, orderRef } from '../domain/order.events.js';
import type { OrderWithRelations } from '../repository/orders.repository.js';
import type { SubstitutionsRepository } from '../repository/substitutions.repository.js';
import type { OrdersService } from './orders.service.js';

const TIME_IS_UP = 'The time to answer is up';
/** The clock's answer reads as time running out; a person's as the question being answered. */
const settledError = (ask: SubstitutionAsk) =>
  ask.answeredBy === SUBSTITUTION_ANSWERED_BY.TIMEOUT
    ? new ConflictError(TIME_IS_UP)
    : new ConflictError('This question is already answered', ERROR_CODE.ASK_SETTLED);

const BY_THE_CLOCK = 'Only the platform settles questions by the clock';

/** How many overdue questions one sweep settles; the next minute takes the rest. */
const SWEEP_BATCH = 200;

export interface SubstitutionsServiceDeps extends ServiceDeps {
  repository: SubstitutionsRepository;
  /** Reads an order the caller may see (404/403 otherwise). */
  orders: Pick<OrdersService, 'get'>;
  queue: JobQueue;
  /** The desk's current rule: how long to wait, and what stands without an answer. */
  policy: () => Promise<SubstitutionsPolicy>;
  now?: () => Date;
}

export class SubstitutionsService extends BaseService {
  private readonly repository: SubstitutionsRepository;
  private readonly orders: Pick<OrdersService, 'get'>;
  private readonly queue: JobQueue;
  private readonly policy: () => Promise<SubstitutionsPolicy>;
  private readonly now: () => Date;

  constructor(deps: SubstitutionsServiceDeps) {
    super(deps);
    this.repository = deps.repository;
    this.orders = deps.orders;
    this.queue = deps.queue;
    this.policy = deps.policy;
    this.now = deps.now ?? (() => new Date());
  }

  /**
   * The courier buying this order asks about one of its lines. Asking twice returns the first
   * question: the clock does not restart because the courier tapped again.
   */
  async ask(orderId: string, orderItemId: string): Promise<SubstitutionAsk> {
    const order = await this.orders.get(orderId);
    const courierId = this.currentUser().courierId;
    if (courierId === undefined || order.courierId !== courierId) {
      throw new ForbiddenError('Only the courier buying this order may ask about it');
    }
    if (!WEIGHING_STATUSES.includes(order.status)) {
      throw new ConflictError(
        'Questions are asked at the stall, while buying',
        ERROR_CODE.WEIGHING_CLOSED,
      );
    }
    if (order.substitutionPolicy !== SUBSTITUTION_POLICY.CALL) {
      throw new ConflictError(
        'The customer already chose what to do when a good is missing',
        ERROR_CODE.POLICY_NOT_CALL,
      );
    }
    const item = order.items.find((line) => line.id === orderItemId);
    if (item === undefined) throw new NotFoundError('OrderItem', orderItemId);

    const existing = await this.repository.byItem(orderItemId);
    if (existing !== null) return existing;

    const policy = await this.policy();
    const dueAt = new Date(this.now().getTime() + policy.askMinutes * 60_000);
    const created = await this.repository.create({
      orderId,
      orderItemId,
      courierId,
      fallback: policy.unanswered,
      dueAt,
    });
    // Another tap won the unique index: theirs is the question.
    if (created === null) {
      const winner = await this.repository.byItem(orderItemId);
      if (winner === null) throw new ConflictError('The question could not be saved, try again');
      return winner;
    }

    substitutionAsks.labels('asked').inc();
    await this.publish(
      createEvent(ORDER_EVENT.SUBSTITUTION_ASKED, {
        ...orderRef(order),
        askId: created.id,
        orderItemId,
        courierId,
        name: item.name as Record<string, string>,
        fallback: created.fallback as SubstitutionAnswer,
        dueAt: created.dueAt.toISOString(),
        createdAt: created.createdAt.toISOString(),
      }),
    );
    // The clock that answers for a silent customer. The minute sweep covers a lost timer.
    await this.queue.enqueue(
      JOB_QUEUE[JOB.SETTLE_SUBSTITUTION],
      JOB.SETTLE_SUBSTITUTION,
      { tenantId: this.tenantId(), askId: created.id, dueAt: created.dueAt.toISOString() },
      { jobId: `substitution:${created.id}`, delayMs: policy.askMinutes * 60_000 },
    );
    return created;
  }

  /**
   * The customer answers in the app; the desk may answer for them when they phone in. Only while
   * the courier is still buying and the time is not up: after that the courier has moved on.
   */
  async answer(
    orderId: string,
    askId: string,
    answer: SubstitutionAnswer,
  ): Promise<SubstitutionAsk> {
    const order = await this.orders.get(orderId);
    const standing = standingOn(this.currentUser(), order);
    let answeredBy: SubstitutionAnsweredBy;
    if (standing.customer) {
      answeredBy = SUBSTITUTION_ANSWERED_BY.CUSTOMER;
    } else if (standing.staff) {
      this.authorize(PERMISSION.ORDER_UPDATE);
      answeredBy = SUBSTITUTION_ANSWERED_BY.DESK;
    } else {
      throw new ForbiddenError('Only the customer or the desk answers this question');
    }

    const ask = await this.repository.byId(askId);
    if (ask === null || ask.orderId !== orderId) throw new NotFoundError('SubstitutionAsk', askId);
    // A second tap of the same button is not an error; changing a settled answer is. It is told
    // again: the first tap may have been written and then lost before the courier heard of it.
    if (ask.answer === answer) {
      await this.announce(order, ask);
      return ask;
    }
    if (ask.answer !== null) throw settledError(ask);
    if (!WEIGHING_STATUSES.includes(order.status)) {
      throw new ConflictError('The courier has finished buying', ERROR_CODE.WEIGHING_CLOSED);
    }

    const now = this.now();
    if (ask.dueAt.getTime() <= now.getTime()) throw new ConflictError(TIME_IS_UP);
    const settled = await this.repository.settle(askId, answer, answeredBy, now);
    if (settled === null) {
      // Lost the race: to the clock, or to the other side's answer.
      const current = await this.repository.byId(askId);
      if (current?.answer === answer) return current;
      throw current === null ? new ConflictError(TIME_IS_UP) : settledError(current);
    }
    substitutionAsks.labels(`answered_${answeredBy}`).inc();
    await this.announce(order, settled);
    return settled;
  }

  /**
   * The clock's answer for one question, from its timer. Nothing when it was answered meanwhile,
   * or when the timer fired early: the sweep comes back for it.
   */
  async settleDue(askId: string): Promise<boolean> {
    this.assertSystem(BY_THE_CLOCK);
    return this.settleByClock(askId);
  }

  /** Every overdue question of the tenant; the minute sweep, for timers that were lost. */
  async settleAllOverdue(): Promise<number> {
    this.assertSystem(BY_THE_CLOCK);
    let count = 0;
    for (const ask of await this.repository.allOverdue(this.now(), SWEEP_BATCH)) {
      try {
        if (await this.settleByClock(ask.id)) count += 1;
      } catch (error) {
        this.logger.error({ err: error, askId: ask.id }, 'substitution question not settled');
      }
    }
    return count;
  }

  /**
   * Before the bill changes: whatever the clock should have answered on this order, it does. Runs
   * inside the courier's own request — the clock's answer is the same whoever notices it is due.
   */
  async settleOverdueOf(orderId: string): Promise<void> {
    for (const ask of await this.repository.overdue(orderId, this.now())) {
      await this.settleByClock(ask.id);
    }
  }

  /** The fallback written as the clock's answer, unless someone answered first. */
  private async settleByClock(askId: string): Promise<boolean> {
    const ask = await this.repository.byId(askId);
    if (ask === null || ask.answer !== null) return false;
    const settled = await this.repository.settle(
      askId,
      ask.fallback as SubstitutionAnswer,
      SUBSTITUTION_ANSWERED_BY.TIMEOUT,
      this.now(),
    );
    if (settled === null) return false;
    substitutionAsks.labels(`answered_${SUBSTITUTION_ANSWERED_BY.TIMEOUT}`).inc();
    const order = await this.orders.get(settled.orderId);
    if (!WEIGHING_STATUSES.includes(order.status)) {
      this.settledAfterTheStall(order, settled);
      return true;
    }
    await this.announce(order, settled);
    return true;
  }

  /**
   * The question outlived the counter: the goods left the stall, or the order closed, before its
   * clock ran out. The answer is still written so the question is not swept again, but nobody is
   * told — the courier cannot act on it any more and the customer would read a decision that never
   * reached the bill. An open order getting here means the pickup did not wait for the answer, so it
   * is logged for a person to look at; a closed one is ordinary.
   */
  private settledAfterTheStall(order: OrderWithRelations, ask: SubstitutionAsk): void {
    if (isTerminalOrderStatus(order.status)) return;
    this.logger.warn(
      { askId: ask.id, orderId: order.id, status: order.status },
      'substitution question settled after the goods left the stall',
    );
  }

  private async announce(order: OrderWithRelations, ask: SubstitutionAsk): Promise<void> {
    await this.publish(
      createEvent(ORDER_EVENT.SUBSTITUTION_ANSWERED, {
        ...orderRef(order),
        askId: ask.id,
        orderItemId: ask.orderItemId,
        courierId: ask.courierId,
        currentCourierId: order.courierId,
        fallback: ask.fallback as SubstitutionAnswer,
        answer: ask.answer as SubstitutionAnswer,
        answeredBy: ask.answeredBy as SubstitutionAnsweredBy,
        answeredAt: (ask.answeredAt ?? this.now()).toISOString(),
        dueAt: ask.dueAt.toISOString(),
        createdAt: ask.createdAt.toISOString(),
      }),
    );
  }
}
