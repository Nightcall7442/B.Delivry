/**
 * The desk's autopilot for new orders.
 *
 * Every order is decided twice at most — when it is placed, and again when its money arrives — by
 * the pure rules in `domain/order-policy`. The decision is written down with its reasons. What
 * happens next depends on the tenant's mode:
 *   off    — nothing is written; the old cash switch still confirms cash orders;
 *   shadow — a person still confirms; their call is set beside the machine's (`recordHuman`), and
 *            the agreement is what tells the desk when the rules can be trusted;
 *   live   — a «confirm» verdict confirms the order; the rest go to a person, reasons attached.
 * An order that is a person's to answer gets a deadline (shadow and live; off neither decides nor
 * watches); when it passes, the policy's fallback runs.
 */
import {
  AUTOMATION,
  AUTOMATION_MODE,
  DECISION_VERDICT,
  PAYMENT_METHOD,
  PERMISSION,
  ORDER_STATUS,
  REVIEW_FALLBACK,
  type HumanVerdict,
  type LookSource,
  type PaymentMethod,
  type PaymentStatus,
  type SubstitutionAnsweredBy,
} from '@bazar/constants';
import {
  WS_EVENT,
  type AutomationDecisionDto,
  type AutomationPolicyDto,
  type AutomationStatsDto,
  type DecisionReasonDto,
  type OrderConfirmPolicy,
  type OrderReviewDto,
  type SensorsPolicy,
  type SubstitutionsPolicy,
} from '@bazar/types';
import type { AutomationPolicy } from '@prisma/client';
import type { z } from 'zod';
import { BaseService, type ServiceDeps } from '../../../common/base/base.service.js';
import { ConflictError } from '../../../common/errors/index.js';
import { cached, type CacheStore } from '../../../infrastructure/redis/cache.js';
import type { JobQueue } from '../../../infrastructure/redis/queue.js';
import type { RealtimePublisher } from '../../../infrastructure/redis/realtime-events.js';
import {
  automationDeadlines,
  automationDecisions,
} from '../../../infrastructure/telemetry/metrics.js';
import { JOB, JOB_QUEUE, type OrderReviewDeadlineJob } from '../../../jobs/queues.js';
import { room } from '../../../websocket/rooms.js';
import { agreementStats, type DecisionPair } from '../domain/agreement.js';
import { evaluateOrder, paymentReady } from '../domain/order-policy.js';
import type {
  AutomationRepository,
  DecisionRow,
  OrderSnapshot,
} from '../repository/automation.repository.js';
import {
  orderConfirmPolicySchema,
  sensorsPolicySchema,
  substitutionsPolicySchema,
  type UpdatePolicyBody,
} from '../schemas/index.js';

const POLICY_TTL_SECONDS = 300;
const POLICY_TAG = 'automation-policy';
/** Overdue deadlines one sweep handles; the next minute takes the rest. */
const SWEEP_BATCH = 200;

export interface AutomationServiceDeps extends ServiceDeps {
  repository: AutomationRepository;
  cache: CacheStore;
  queue: JobQueue;
  realtime: RealtimePublisher;
  /** The tenant's old switch: confirm cash orders without looking. Honoured unless live. */
  legacyAutoConfirm: (tenantId: string) => Promise<boolean>;
  now?: () => Date;
}

/** What the deadline found, for the job to act on: only cancelling needs the orders module. */
export type DeadlineOutcome = 'none' | 'escalated' | 'cancel';

export class AutomationService extends BaseService {
  private readonly repository: AutomationRepository;
  private readonly cache: CacheStore;
  private readonly queue: JobQueue;
  private readonly realtime: RealtimePublisher;
  private readonly legacyAutoConfirm: (tenantId: string) => Promise<boolean>;
  private readonly now: () => Date;

  constructor(deps: AutomationServiceDeps) {
    super(deps);
    this.repository = deps.repository;
    this.cache = deps.cache;
    this.queue = deps.queue;
    this.realtime = deps.realtime;
    this.legacyAutoConfirm = deps.legacyAutoConfirm;
    this.now = deps.now ?? (() => new Date());
  }

  // ------------------------------------------------------------------ policy

  /** On the hot path of every order, so cached; dropped on every save of this tenant's rules. */
  private policy(): Promise<AutomationPolicyDto> {
    const tenantId = this.tenantId();
    return cached(
      this.cache,
      `${POLICY_TAG}:${tenantId}`,
      POLICY_TTL_SECONDS,
      async () => this.read(await this.repository.policy()),
      [`${POLICY_TAG}:${tenantId}`],
    );
  }

  /**
   * Defaults fill whatever the stored JSON lacks, so a rule added later needs no migration. A part
   * that no longer reads at all (a hand edit, a rule removed) falls back to its defaults, loudly:
   * the autopilot keeps working on known rules instead of failing every order.
   */
  private read(row: AutomationPolicy | null): AutomationPolicyDto {
    const part = <T>(
      name: string,
      schema: z.ZodType<T, z.ZodTypeDef, unknown>,
      value: unknown,
    ): T => {
      const parsed = schema.safeParse(value ?? {});
      if (parsed.success) return parsed.data;
      this.logger.error(
        { part: name, issues: parsed.error.issues },
        'stored automation policy unreadable; defaults used',
      );
      return schema.parse({});
    };
    return {
      orderConfirm: part('orderConfirm', orderConfirmPolicySchema, row?.orderConfirm),
      sensors: part('sensors', sensorsPolicySchema, row?.sensors),
      substitutions: part('substitutions', substitutionsPolicySchema, row?.substitutions),
      version: row?.version ?? 0,
      updatedAt: row?.updatedAt.toISOString() ?? null,
    };
  }

  /** The desk reads the rules it works under; only those who configure the platform change them. */
  async getPolicy(): Promise<AutomationPolicyDto> {
    this.authorize(PERMISSION.ORDER_READ_ANY);
    return this.policy();
  }

  /**
   * Any part, and within a part any rule: what is not sent is kept as it is — never reset to a
   * default. Merged over the stored row, not the cache, and written only if nobody saved in between
   * (two admins editing different parts must not undo each other).
   */
  async updatePolicy(input: UpdatePolicyBody): Promise<AutomationPolicyDto> {
    this.authorize(PERMISSION.SETTINGS_WRITE);
    const row = await this.repository.policy();
    if (input.version !== undefined && input.version !== (row?.version ?? 0)) {
      throw new ConflictError('The rules were changed meanwhile: reload and try again');
    }
    const before = this.read(row);
    const valid = {
      orderConfirm: orderConfirmPolicySchema.parse({
        ...before.orderConfirm,
        ...defined(input.orderConfirm),
      }),
      sensors: sensorsPolicySchema.parse({ ...before.sensors, ...defined(input.sensors) }),
      substitutions: substitutionsPolicySchema.parse({
        ...before.substitutions,
        ...defined(input.substitutions),
      }),
    };
    const saved = await this.repository.savePolicy(
      valid,
      this.context().user?.id ?? null,
      row?.version ?? null,
    );
    if (!saved) throw new ConflictError('The rules were changed meanwhile: reload and try again');
    await this.cache.invalidateByTag(`${POLICY_TAG}:${this.tenantId()}`);
    this.logger.warn(
      {
        before: {
          orderConfirm: before.orderConfirm,
          sensors: before.sensors,
          substitutions: before.substitutions,
        },
        after: valid,
        actorId: this.context().user?.id ?? null,
      },
      'automation policy changed',
    );
    return this.policy();
  }

  /** The courier-as-sensor settings, for the handlers and services that act on a report. */
  async sensors(): Promise<SensorsPolicy> {
    return (await this.policy()).sensors;
  }

  /** How long a substitution question stays open, and what stands when nobody answers. */
  async substitutions(): Promise<SubstitutionsPolicy> {
    return (await this.policy()).substitutions;
  }

  // ------------------------------------------------------------------ deciding

  /**
   * Decides a waiting order and reports whether to confirm it now. Called when the order is placed
   * and again when its money arrives — then with the payment event's status, which is newer than the
   * order row (both react to the same event). Anything but a waiting order is left alone. Never throws for
   * want of a decision: a broken rule must not cost a customer their order, so a failure is logged
   * and the order goes to a person, as it would have before there was an autopilot.
   */
  async decideOrder(orderId: string, paymentStatus?: PaymentStatus): Promise<boolean> {
    try {
      return await this.decide(orderId, paymentStatus);
    } catch (error) {
      this.logger.error({ err: error, orderId }, 'automation could not decide; left to the desk');
      return false;
    }
  }

  private async decide(orderId: string, paymentStatus?: PaymentStatus): Promise<boolean> {
    const order = await this.repository.order(orderId);
    if (order === null || order.status !== ORDER_STATUS.PENDING) return false;
    const paid = paymentStatus ?? (order.paymentStatus as PaymentStatus);

    const now = this.now();
    const { orderConfirm: policy, version } = await this.policy();
    const method = order.paymentMethod as PaymentMethod;
    const ready = paymentReady(method, paid);
    const legacy =
      method === PAYMENT_METHOD.CASH && (await this.legacyAutoConfirm(this.tenantId()));

    // Off neither decides nor watches: the desk works as it did before the autopilot.
    if (policy.mode === AUTOMATION_MODE.OFF) return legacy;

    const record = await this.repository.customerRecord(order.customerId, order.id, now);
    const { verdict, reasons } = evaluateOrder(
      {
        total: order.total,
        itemCount: order.itemCount,
        paymentMethod: method,
        paymentStatus: paid,
        deliveredOrders: record.delivered,
        recentProblems: record.problems,
        grouped: order.groupId !== null,
      },
      policy,
    );
    await this.repository.upsertDecision({
      subjectId: order.id,
      mode: policy.mode,
      verdict,
      reasons,
      policyVersion: version,
    });
    automationDecisions.labels(policy.mode, verdict).inc();
    this.logger.info(
      { orderId, mode: policy.mode, verdict, reasons: reasons.map((reason) => reason.code) },
      'order decided',
    );

    const confirmNow =
      policy.mode === AUTOMATION_MODE.LIVE ? verdict === DECISION_VERDICT.CONFIRM : legacy;
    // A confirm the caller is about to make can still fail; the timer (not logged as the desk's
    // turn) is the net that brings such an order to a person. It does nothing once confirmed.
    if (ready) await this.startClock(order, policy, now, !confirmNow);
    return confirmNow;
  }

  /**
   * The order is now a person's to answer: the clock starts, once. The deadline job carries its own
   * due time, so a run that comes early (an inline queue) recognises itself and does nothing.
   */
  private async startClock(
    order: OrderSnapshot,
    policy: OrderConfirmPolicy,
    now: Date,
    logged: boolean,
  ): Promise<void> {
    const dueAt =
      policy.reviewMinutes === null
        ? null
        : new Date(now.getTime() + policy.reviewMinutes * 60_000);
    if (logged) await this.repository.markReady(order.id, now, dueAt);
    if (dueAt === null) return;
    const payload: OrderReviewDeadlineJob = {
      tenantId: this.tenantId(),
      orderId: order.id,
      dueAt: dueAt.toISOString(),
    };
    await this.queue.enqueue(
      JOB_QUEUE[JOB.ORDER_REVIEW_DEADLINE],
      JOB.ORDER_REVIEW_DEADLINE,
      payload,
      {
        // One clock per order: the second look at a paid order does not start another.
        jobId: `review-deadline:${order.id}`,
        delayMs: dueAt.getTime() - now.getTime(),
      },
    );
  }

  /**
   * The deadline passed. An order still waiting is either brought to everyone's attention, or —
   * when the tenant would rather say no than keep a customer waiting — handed back to be cancelled.
   */
  async onDeadline(orderId: string, dueAt: Date): Promise<DeadlineOutcome> {
    const now = this.now();
    if (now.getTime() < dueAt.getTime()) return 'none';
    const order = await this.repository.order(orderId);
    if (order === null || order.status !== ORDER_STATUS.PENDING) return 'none';

    const { orderConfirm: policy } = await this.policy();
    automationDeadlines.labels(policy.fallback).inc();
    // Written for either fallback: the record shows the deadline passed, whatever came of it.
    await this.repository.markEscalated(order.id, now);
    if (policy.fallback === REVIEW_FALLBACK.CANCEL) return 'cancel';

    await this.realtime.emit(room.operator(order.cityId), WS_EVENT.OPERATOR_ATTENTION, {
      kind: 'order.overdue',
      orderId: order.id,
      number: order.number,
      cityId: order.cityId,
      waitedMinutes: Math.max(0, Math.round((now.getTime() - order.placedAt.getTime()) / 60_000)),
    });
    this.logger.warn({ orderId, number: order.number }, 'order waited past its review deadline');
    return 'escalated';
  }

  /**
   * A waiting order was confirmed or cancelled by someone. Only the desk's move is a verdict to set
   * beside the machine's: the platform's own (no actor) and the customer's (changing their mind, or
   * their request confirming itself) are not. Every path counts — the desk's buttons and the status
   * override alike — because it is read off the status change, not off one endpoint.
   */
  async recordMove(orderId: string, verdict: HumanVerdict, actorId: string | null): Promise<void> {
    if (actorId === null) return;
    if (await this.repository.isCustomerOf(orderId, actorId)) return;
    await this.repository.recordHuman(orderId, verdict, this.now());
  }

  /**
   * The minute sweep: deadlines whose job was lost or ran early. Each order is handled on its own,
   * so one failure does not hold up the rest. Returns the orders the caller must cancel.
   */
  async sweepDeadlines(): Promise<string[]> {
    const toCancel: string[] = [];
    for (const row of await this.repository.overdueDecisions(this.now(), SWEEP_BATCH)) {
      if (row.dueAt === null) continue;
      try {
        if ((await this.onDeadline(row.subjectId, row.dueAt)) === 'cancel') {
          toCancel.push(row.subjectId);
        }
      } catch (error) {
        this.logger.error(
          { err: error, orderId: row.subjectId },
          'deadline sweep failed for order',
        );
      }
    }
    return toCancel;
  }

  // ------------------------------------------------------------------ reading

  /**
   * For the desk's order lists: whose turn each waiting order is, by when, and whether it ran out.
   * Empty for anyone but the desk, who has no business with the desk's clock.
   */
  async reviewsOf(orderIds: string[]): Promise<Map<string, OrderReviewDto>> {
    const reviews = new Map<string, OrderReviewDto>();
    const user = this.context().user;
    if (
      orderIds.length === 0 ||
      user === null ||
      !user.permissions.includes(PERMISSION.ORDER_READ_ANY)
    ) {
      return reviews;
    }
    for (const row of await this.repository.reviews(orderIds)) {
      if (row.readyAt === null) continue;
      reviews.set(row.subjectId, {
        readyAt: iso(row.readyAt),
        dueAt: iso(row.dueAt),
        escalatedAt: iso(row.escalatedAt),
      });
    }
    return reviews;
  }

  async decisions(filter: { orderId?: string; limit: number }): Promise<AutomationDecisionDto[]> {
    this.authorize(PERMISSION.ORDER_READ_ANY);
    return (await this.repository.decisions(filter)).map(toDecisionDto);
  }

  async stats(days: number): Promise<AutomationStatsDto> {
    this.authorize(PERMISSION.ORDER_READ_ANY);
    const bounded = Math.min(Math.max(1, days), AUTOMATION.STATS_DAYS_MAX);
    const since = new Date(this.now().getTime() - bounded * 86_400_000);
    const pairs = (await this.repository.pairs(since)).map((row): DecisionPair => ({
      verdict: row.verdict as DecisionPair['verdict'],
      reasons: row.reasons as unknown as DecisionReasonDto[],
      readyAt: row.readyAt,
      escalatedAt: row.escalatedAt,
      humanVerdict: row.humanVerdict as DecisionPair['humanVerdict'],
      humanAt: row.humanAt,
    }));
    const [counts, asks] = await Promise.all([
      this.repository.sensorCounts(since, this.now()),
      this.repository.substitutionCounts(since),
    ]);
    const answeredBy: Record<SubstitutionAnsweredBy, number> = { customer: 0, desk: 0, timeout: 0 };
    for (const row of asks) {
      if (row.answeredBy !== null && row.answeredBy in answeredBy) {
        answeredBy[row.answeredBy as SubstitutionAnsweredBy] += row.count;
      }
    }
    const looksAnswered: Record<LookSource, number> = { desk: 0, scale: 0, courier: 0 };
    for (const row of counts.answered) {
      if (row.source !== null && row.source in looksAnswered) {
        looksAnswered[row.source as LookSource] += row.count;
      }
    }
    return {
      ...agreementStats(pairs, since),
      sensors: { looksAnswered, looksLapsed: counts.lapsed, hiddenNow: counts.hiddenNow },
      substitutions: { asked: asks.reduce((sum, row) => sum + row.count, 0), answeredBy },
    };
  }
}

const iso = (date: Date | null): string | null => (date === null ? null : date.toISOString());

/** The rules that were sent: a missing key is "keep", an explicit null is "no limit". */
const defined = <T extends object>(part: T | undefined): Partial<T> =>
  part === undefined
    ? {}
    : (Object.fromEntries(
        Object.entries(part).filter(([, value]) => value !== undefined),
      ) as Partial<T>);

export function toDecisionDto(row: DecisionRow): AutomationDecisionDto {
  return {
    id: row.id,
    orderId: row.subjectId,
    orderNumber: row.orderNumber,
    mode: row.mode as AutomationDecisionDto['mode'],
    verdict: row.verdict as AutomationDecisionDto['verdict'],
    reasons: row.reasons as unknown as DecisionReasonDto[],
    policyVersion: row.policyVersion,
    readyAt: iso(row.readyAt),
    dueAt: iso(row.dueAt),
    escalatedAt: iso(row.escalatedAt),
    humanVerdict: row.humanVerdict as AutomationDecisionDto['humanVerdict'],
    humanAt: iso(row.humanAt),
    createdAt: row.createdAt.toISOString(),
  };
}
