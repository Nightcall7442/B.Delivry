/**
 * Substitution questions (Prisma). Tenant-scoped. Settling is a single conditional write, so the
 * customer's tap, the desk's answer and the clock can race and exactly one of them wins.
 */
import type { SubstitutionAnswer, SubstitutionAnsweredBy } from '@bazar/constants';
import type { SubstitutionAsk } from '@prisma/client';
import { BaseRepository } from '../../../common/base/base.repository.js';
import { isUniqueViolation } from '../../../common/errors/database.js';

export interface NewSubstitutionAsk {
  orderId: string;
  orderItemId: string;
  courierId: string;
  fallback: SubstitutionAnswer;
  dueAt: Date;
}

export class SubstitutionsRepository extends BaseRepository {
  /** The question about this line, if one was asked. One per line, ever. */
  byItem(orderItemId: string): Promise<SubstitutionAsk | null> {
    return this.prisma.substitutionAsk.findFirst({ where: this.scoped({ orderItemId }) });
  }

  byId(id: string): Promise<SubstitutionAsk | null> {
    return this.prisma.substitutionAsk.findFirst({ where: this.scoped({ id }) });
  }

  /**
   * Null when the line was asked about meanwhile (two taps, two couriers' phones): the unique
   * index on the line, not a read before the write, decides.
   */
  async create(data: NewSubstitutionAsk): Promise<SubstitutionAsk | null> {
    try {
      return await this.prisma.substitutionAsk.create({
        data: { ...data, tenantId: this.tenantScope().tenantId },
      });
    } catch (error) {
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  /**
   * Writes the answer when the question is still open — and, for a person, still in time; for the
   * clock, already due. Null when somebody else settled it first.
   */
  async settle(
    id: string,
    answer: SubstitutionAnswer,
    answeredBy: SubstitutionAnsweredBy,
    now: Date,
  ): Promise<SubstitutionAsk | null> {
    const inTime = answeredBy === 'timeout' ? { lte: now } : { gt: now };
    const moved = await this.prisma.substitutionAsk.updateMany({
      where: this.scoped({ id, answer: null, dueAt: inTime }),
      data: { answer, answeredBy, answeredAt: now },
    });
    return moved.count === 0 ? null : this.byId(id);
  }

  /** Open questions of an order whose time is up: the clock answers them. */
  overdue(orderId: string, now: Date): Promise<SubstitutionAsk[]> {
    return this.prisma.substitutionAsk.findMany({
      where: this.scoped({ orderId, answer: null, dueAt: { lte: now } }),
    });
  }

  /** Every open question past its time, for the sweep that covers a lost timer. */
  allOverdue(now: Date, take: number): Promise<SubstitutionAsk[]> {
    return this.prisma.substitutionAsk.findMany({
      where: this.scoped({ answer: null, dueAt: { lte: now } }),
      orderBy: { dueAt: 'asc' },
      take,
    });
  }
}
