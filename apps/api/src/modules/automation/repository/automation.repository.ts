/**
 * Automation persistence: the tenant's policy row, the decision log, and the few facts about an
 * order and its customer the rules look at. Tenant-scoped like every repository.
 */
import { AUTOMATION, AUTOMATION_MODE, DECISION_VERDICT, ORDER_STATUS } from '@bazar/constants';
import type { AutomationDecision, AutomationPolicy, Prisma } from '@prisma/client';
import type { DecisionReasonDto } from '@bazar/types';
import { BaseRepository } from '../../../common/base/base.repository.js';
import { isUniqueViolation } from '../../../common/errors/database.js';

export const ORDER_CONFIRM = 'order.confirm';

export type DecisionRow = AutomationDecision & { orderNumber: string | null };

export interface OrderSnapshot {
  id: string;
  number: string;
  status: string;
  customerId: string;
  cityId: string;
  total: number;
  paymentMethod: string;
  itemCount: number;
  placedAt: Date;
  /** The slot's start for an order placed for later; null — as soon as possible. */
  scheduledFor: Date | null;
  groupId: string | null;
}

export interface DecisionWrite {
  subjectId: string;
  mode: string;
  verdict: string;
  reasons: DecisionReasonDto[];
  policyVersion: number;
}

export class AutomationRepository extends BaseRepository {
  policy(): Promise<AutomationPolicy | null> {
    return this.prisma.automationPolicy.findUnique({ where: this.tenantScope() });
  }

  /**
   * Every save is a new version, so a decision can always name the rules it was made under. Written
   * only over the version the caller read (null: there was no row): false when somebody saved first.
   */
  async savePolicy(
    policy: {
      orderConfirm: Prisma.InputJsonValue;
      sensors: Prisma.InputJsonValue;
      substitutions: Prisma.InputJsonValue;
    },
    userId: string | null,
    expectedVersion: number | null,
  ): Promise<boolean> {
    const { tenantId } = this.tenantScope();
    if (expectedVersion === null) {
      try {
        await this.prisma.automationPolicy.create({
          data: { tenantId, ...policy, updatedById: userId },
        });
        return true;
      } catch (error) {
        if (isUniqueViolation(error)) return false;
        throw error;
      }
    }
    const { count } = await this.prisma.automationPolicy.updateMany({
      where: { tenantId, version: expectedVersion },
      data: { ...policy, updatedById: userId, version: { increment: 1 } },
    });
    return count === 1;
  }

  /** What the courier's reports did on their own, over the window. */
  async sensorCounts(since: Date, now: Date) {
    const scope = this.tenantScope();
    const [answered, lapsed, hiddenNow] = await Promise.all([
      this.prisma.productLook.groupBy({
        by: ['source'],
        where: { ...scope, answeredAt: { gte: since } },
        _count: { _all: true },
      }),
      this.prisma.productLook.count({
        where: { ...scope, photoUrl: null, expiresAt: { gte: since, lte: now } },
      }),
      this.prisma.product.count({
        where: { ...scope, deletedAt: null, available: false, hiddenUntil: { gt: now } },
      }),
    ]);
    return {
      answered: answered.map((row) => ({ source: row.source, count: row._count._all })),
      lapsed,
      hiddenNow,
    };
  }

  /** Substitution questions asked in the window, by who settled them (null: still open). */
  async substitutionCounts(since: Date) {
    const rows = await this.prisma.substitutionAsk.groupBy({
      by: ['answeredBy'],
      where: { ...this.tenantScope(), createdAt: { gte: since } },
      _count: { _all: true },
    });
    return rows.map((row) => ({ answeredBy: row.answeredBy, count: row._count._all }));
  }

  async order(orderId: string): Promise<OrderSnapshot | null> {
    const row = await this.prisma.order.findFirst({
      where: this.scoped({ id: orderId }),
      select: {
        id: true,
        number: true,
        status: true,
        customerId: true,
        addressCityId: true,
        total: true,
        paymentMethod: true,
        placedAt: true,
        scheduledFor: true,
        groupId: true,
        _count: { select: { items: true } },
      },
    });
    if (row === null) return null;
    const { _count, addressCityId, ...rest } = row;
    return { ...rest, cityId: addressCityId, itemCount: _count.items };
  }

  /**
   * The customer's record: how often they took delivery, and how often it went wrong lately through
   * them — the courier stood at their door and it failed there, or they cancelled after the desk
   * confirmed. A customer who cancels before anyone said yes changed their mind; a stall out of
   * goods or no courier found is the platform's failure, not theirs.
   */
  async customerRecord(
    customerId: string,
    exceptOrderId: string,
    now: Date,
  ): Promise<{ delivered: number; problems: number }> {
    const since = new Date(now.getTime() - AUTOMATION.PROBLEM_WINDOW_DAYS * 86_400_000);
    const mine = this.scoped({ customerId, id: { not: exceptOrderId } });
    const customer = await this.prisma.customer.findFirst({
      where: this.scoped({ id: customerId }),
      select: { userId: true },
    });
    const [delivered, problems] = await Promise.all([
      this.prisma.order.count({ where: { ...mine, status: ORDER_STATUS.DELIVERED } }),
      this.prisma.order.count({
        where: {
          ...mine,
          placedAt: { gte: since },
          OR: [
            {
              status: ORDER_STATUS.FAILED,
              statusHistory: { some: { status: ORDER_STATUS.COURIER_ARRIVED } },
            },
            ...(customer === null
              ? []
              : [
                  {
                    status: ORDER_STATUS.CANCELLED,
                    confirmedAt: { not: null },
                    statusHistory: {
                      some: { status: ORDER_STATUS.CANCELLED, actorId: customer.userId },
                    },
                  },
                ]),
          ],
        },
      }),
    ]);
    return { delivered, problems };
  }

  /** Whether this user is the customer of this order (who moved it, as opposed to the desk). */
  async isCustomerOf(orderId: string, userId: string): Promise<boolean> {
    const order = await this.prisma.order.findFirst({
      where: this.scoped({ id: orderId }),
      select: { customer: { select: { userId: true } } },
    });
    return order?.customer.userId === userId;
  }

  /**
   * Decisions whose desk deadline passed with nobody looking: the sweep for lost deadline jobs. Only
   * the last day: an order the customer cancelled while waiting keeps its row but needs nothing, and
   * must not crowd the batch forever.
   */
  overdueDecisions(now: Date, take: number) {
    return this.prisma.automationDecision.findMany({
      where: this.scoped({
        kind: ORDER_CONFIRM,
        dueAt: { lte: now, gte: new Date(now.getTime() - 86_400_000) },
        escalatedAt: null,
        humanVerdict: null,
      }),
      select: { subjectId: true, dueAt: true },
      orderBy: { dueAt: 'asc' },
      take,
    });
  }

  /** One decision per order: a second look (a retried placement) replaces the first. */
  upsertDecision(input: DecisionWrite): Promise<AutomationDecision> {
    const { tenantId } = this.tenantScope();
    const data = {
      mode: input.mode,
      verdict: input.verdict,
      reasons: input.reasons as unknown as Prisma.InputJsonValue,
      policyVersion: input.policyVersion,
    };
    return this.prisma.automationDecision.upsert({
      where: { kind_subjectId: { kind: ORDER_CONFIRM, subjectId: input.subjectId } },
      create: { tenantId, kind: ORDER_CONFIRM, subjectId: input.subjectId, ...data },
      update: data,
    });
  }

  /**
   * The clock starts once: a re-decision does not give the desk a fresh five minutes. `readyAt` is
   * the desk's turn beginning; it stays empty when the autopilot confirms itself, and the deadline
   * is written all the same — the net for a confirm that fails.
   */
  async startClock(subjectId: string, readyAt: Date | null, dueAt: Date | null): Promise<void> {
    await this.prisma.automationDecision.updateMany({
      // The desk's turn may begin after a net was set (a confirm that failed); a net never
      // replaces a running turn.
      where: this.scoped({
        kind: ORDER_CONFIRM,
        subjectId,
        readyAt: null,
        ...(readyAt === null ? { dueAt: null } : {}),
      }),
      data: { readyAt, dueAt },
    });
  }

  /** The order left the wait some other way (the customer cancelled): its deadline means nothing. */
  async stopClock(subjectId: string): Promise<void> {
    await this.prisma.automationDecision.updateMany({
      where: this.scoped({ kind: ORDER_CONFIRM, subjectId, escalatedAt: null }),
      data: { dueAt: null },
    });
  }

  /** Whether this call marked it: only the first one past the deadline raises the alarm. */
  async markEscalated(subjectId: string, at: Date): Promise<boolean> {
    const { count } = await this.prisma.automationDecision.updateMany({
      where: this.scoped({ kind: ORDER_CONFIRM, subjectId, escalatedAt: null }),
      data: { escalatedAt: at },
    });
    return count > 0;
  }

  /** The first person's call is the one that counts; later moves are a different question. */
  async recordHuman(subjectId: string, verdict: string, at: Date): Promise<boolean> {
    const { count } = await this.prisma.automationDecision.updateMany({
      where: this.scoped({ kind: ORDER_CONFIRM, subjectId, humanVerdict: null }),
      data: { humanVerdict: verdict, humanAt: at },
    });
    return count > 0;
  }

  /**
   * How an order the autopilot confirmed by itself in live mode turned out: delivered (it was
   * right) or cancelled by the desk afterwards (a false confirm). Without this, live mode would
   * never learn of its own mistakes.
   */
  async recordLiveOutcome(subjectId: string, verdict: string, at: Date): Promise<boolean> {
    const { count } = await this.prisma.automationDecision.updateMany({
      where: this.scoped({
        kind: ORDER_CONFIRM,
        subjectId,
        mode: AUTOMATION_MODE.LIVE,
        verdict: DECISION_VERDICT.CONFIRM,
        humanVerdict: null,
      }),
      data: { humanVerdict: verdict, humanAt: at },
    });
    return count > 0;
  }

  async decisions(filter: { orderId?: string; limit: number }): Promise<DecisionRow[]> {
    const rows = await this.prisma.automationDecision.findMany({
      where: this.scoped({
        kind: ORDER_CONFIRM,
        ...(filter.orderId !== undefined ? { subjectId: filter.orderId } : {}),
      }),
      orderBy: { createdAt: 'desc' },
      take: filter.limit,
    });
    const numbers = new Map(
      (
        await this.prisma.order.findMany({
          where: this.scoped({ id: { in: rows.map((row) => row.subjectId) } }),
          select: { id: true, number: true },
        })
      ).map((order) => [order.id, order.number]),
    );
    return rows.map((row) => ({ ...row, orderNumber: numbers.get(row.subjectId) ?? null }));
  }

  /** The desk's turn on these orders, where the machine left them to a person. */
  reviews(orderIds: string[]) {
    return this.prisma.automationDecision.findMany({
      where: this.scoped({ kind: ORDER_CONFIRM, subjectId: { in: orderIds } }),
      select: { subjectId: true, readyAt: true, dueAt: true, escalatedAt: true },
    });
  }

  /** One order's clock, for its deadline: the stored due time is the truth, not the job's copy. */
  clock(orderId: string) {
    return this.prisma.automationDecision.findFirst({
      where: this.scoped({ kind: ORDER_CONFIRM, subjectId: orderId }),
      select: { dueAt: true, escalatedAt: true },
    });
  }

  pairs(since: Date) {
    return this.prisma.automationDecision.findMany({
      where: this.scoped({ kind: ORDER_CONFIRM, createdAt: { gte: since } }),
      select: {
        verdict: true,
        reasons: true,
        readyAt: true,
        escalatedAt: true,
        humanVerdict: true,
        humanAt: true,
      },
    });
  }
}
