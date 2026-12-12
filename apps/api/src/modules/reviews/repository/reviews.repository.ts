/**
 * Reviews persistence (Prisma). Tenant-scoped.
 */
import type { Prisma, Review } from '@prisma/client';
import { BaseRepository } from '../../../common/base/base.repository.js';
import { ConflictError } from '../../../common/errors/domain.errors.js';
import { isUniqueViolation } from '../../../common/errors/database.js';
import type { PaginatedResult } from '../../../common/pagination/index.js';
import type {
  CreateReviewInput,
  RatingSummary,
  ReviewListFilters,
  ReviewTarget,
} from '../types/index.js';

export class ReviewsRepository extends BaseRepository {
  async create(input: CreateReviewInput, customerId: string): Promise<Review> {
    try {
      return await this.prisma.review.create({
        data: {
          tenantId: this.tenantScope().tenantId,
          orderId: input.orderId,
          customerId,
          target: input.target,
          targetId: input.targetId,
          rating: input.rating,
          comment: input.comment ?? null,
          photoUrls: input.photoUrls ?? [],
        },
      });
    } catch (error) {
      // Two taps on "send" both pass the exists() check; the unique key is what lets only one in.
      if (isUniqueViolation(error)) {
        throw new ConflictError('You have already reviewed this');
      }
      throw error;
    }
  }

  async findById(id: string): Promise<Review | null> {
    return this.prisma.review.findFirst({ where: this.scoped({ id }) });
  }

  /** The unique key is (orderId, target, targetId): one review per thing per order. */
  async exists(orderId: string, target: ReviewTarget, targetId: string): Promise<boolean> {
    const count = await this.prisma.review.count({
      where: this.scoped({ orderId, target, targetId }),
    });
    return count > 0;
  }

  async list(filters: ReviewListFilters): Promise<PaginatedResult<Review>> {
    const where: Prisma.ReviewWhereInput = {
      ...this.tenantScope(),
      ...(filters.orderId !== undefined ? { orderId: filters.orderId } : {}),
      ...(filters.target !== undefined ? { target: filters.target } : {}),
      ...(filters.targetId !== undefined ? { targetId: filters.targetId } : {}),
      ...(filters.customerId !== undefined ? { customerId: filters.customerId } : {}),
      ...(filters.minRating !== undefined ? { rating: { gte: filters.minRating } } : {}),
      // Customers only ever see published reviews; moderators pass this explicitly.
      published: filters.published ?? true,
    };

    return this.page(
      filters,
      async (page) =>
        (
          await this.prisma.review.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            ...page,
            include: {
              customer: { include: { user: { select: { firstName: true, lastName: true } } } },
            },
          })
        ).map(({ customer, ...review }) => ({
          ...review,
          authorName: authorName(customer.user.firstName, customer.user.lastName),
        })),
      () => this.prisma.review.count({ where }),
    );
  }

  /** Null when the review already has a reply: the first answer stands, a racing second one does not overwrite it. */
  async reply(id: string, reply: string): Promise<Review | null> {
    const result = await this.prisma.review.updateMany({
      where: this.scoped({ id, reply: null }),
      data: { reply, repliedAt: new Date() },
    });
    return result.count === 0 ? null : this.findById(id);
  }

  async setPublished(id: string, published: boolean): Promise<Review> {
    return this.prisma.review.update({ where: { id, ...this.tenantScope() }, data: { published } });
  }

  /** Average plus the star histogram, in one grouped query. */
  async summary(target: ReviewTarget, targetId: string): Promise<RatingSummary> {
    const grouped = await this.prisma.review.groupBy({
      by: ['rating'],
      where: { ...this.tenantScope(), target, targetId, published: true },
      _count: true,
    });

    const distribution: Record<1 | 2 | 3 | 4 | 5, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    let total = 0;
    let sum = 0;

    for (const row of grouped) {
      const star = row.rating as 1 | 2 | 3 | 4 | 5;
      distribution[star] = row._count;
      total += row._count;
      sum += row.rating * row._count;
    }

    return {
      average: total === 0 ? 0 : Math.round((sum / total) * 10) / 10,
      count: total,
      distribution,
    };
  }
}

/** "Aziz K." — a name the stall can recognise, not a full identity. */
function authorName(first: string | null, last: string | null): string {
  const initial = last ? ` ${last.slice(0, 1)}.` : '';
  return first ? `${first}${initial}` : 'Покупатель';
}
