/**
 * Automation persistence: the tenant's policy row, the decision log, and the few facts about an
 * order and its customer the rules look at. Tenant-scoped like every repository.
 */
import { AUTOMATION, ORDER_STATUS } from '@bazar/constants';
import type { AutomationDecision, AutomationPolicy, Prisma } from '@prisma/client';
import type { DecisionReasonDto } from '@bazar/types';
import { BaseRepository } from '../../../common/base/base.repository.js';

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
  paymentStatus: string;
  itemCount: number;
  placedAt: Date;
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

  /** Every save is a new version, so a decision can always name the rules it was made under. */
  savePolicy(
    policy: { orderConfirm: Prisma.InputJsonValue; sensors: Prisma.InputJsonValue },
    userId: string | null,
  ): Promise<AutomationPolicy> {
    const { tenantId } = this.tenantScope();
    return this.prisma.automationPolicy.upsert({
      where: { tenantId },
      create: { tenantId, ...policy, updatedById: userId },
      update: { ...policy, updatedById: userId, version: { increment: 1 } },
    });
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
        paymentStatus: true,
        placedAt: true,
        _count: { select: { items: true } },
      },
    });
    if (row === null) return null;
    const { _count, addressCityId, ...rest } = row;
    return { ...rest, cityId: addressCityId, itemCount: _count.items };
  }

  /** The customer's record: how often they took delivery, and how often it went wrong lately. */
  async customerRecord(
    customerId: string,
    exceptOrderId: string,
    now: Date,
  ): Promise<{ delivered: number; problems: number }> {
    const since = new Date(now.getTime() - AUTOMATION.PROBLEM_WINDOW_DAYS * 86_400_000);
    const mine = this.scoped({ customerId, id: { not: exceptOrderId } });
    const [delivered, problems] = await Promise.all([
      this.prisma.order.count({ where: { ...mine, status: ORDER_STATUS.DELIVERED } }),
      // A customer who cancels before anyone said yes changed their mind; one who cancels after the
      // courier set out, or never opens the door, cost a trip.
      this.prisma.order.count({
        where: {
          ...mine,
          placedAt: { gte: since },
          OR: [
            { status: ORDER_STATUS.FAILED },
            { status: ORDER_STATUS.CANCELLED, confirmedAt: { not: null } },
          ],
        },
      }),
    ]);
    return { delivered, problems };
  }

  /** One decision per order: a second look (the money arrived) replaces the first. */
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

  /** The clock starts once: a re-decision does not give the desk a fresh five minutes. */
  async markReady(subjectId: string, readyAt: Date, dueAt: Date | null): Promise<void> {
    await this.prisma.automationDecision.updateMany({
      where: this.scoped({ kind: ORDER_CONFIRM, subjectId, readyAt: null }),
      data: { readyAt, dueAt },
    });
  }

  async markEscalated(subjectId: string, at: Date): Promise<void> {
    await this.prisma.automationDecision.updateMany({
      where: this.scoped({ kind: ORDER_CONFIRM, subjectId, escalatedAt: null }),
      data: { escalatedAt: at },
    });
  }

  /** The first person's call is the one that counts; later moves are a different question. */
  async recordHuman(subjectId: string, verdict: string, at: Date): Promise<boolean> {
    const { count } = await this.prisma.automationDecision.updateMany({
      where: this.scoped({ kind: ORDER_CONFIRM, subjectId, humanVerdict: null }),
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
