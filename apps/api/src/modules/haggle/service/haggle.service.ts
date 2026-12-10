/**
 * Торг. A customer names a per-unit price for one product; the desk answers for
 * the stall with yes, no, or its own number. Yes makes that number the customer's
 * personal price for a day — the order pricing reads it, nothing else does.
 */
import { HAGGLE, PERMISSION, type Currency } from '@bazar/constants';
import { TEMPLATE } from '@bazar/notifications';
import { money } from '@bazar/payments';
import type { DiscountRequest, PrismaClient } from '@prisma/client';
import { BaseService, type ServiceDeps } from '../../../common/base/base.service.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../../common/errors/domain.errors.js';
import type { JobQueue } from '../../../infrastructure/redis/queue.js';
import type { RealtimePublisher } from '../../../infrastructure/redis/realtime-events.js';
import { JOB, QUEUE } from '../../../jobs/queues.js';
import { room } from '../../../websocket/rooms.js';
import { WS_EVENT } from '@bazar/types';
import { toHaggleDto } from '../../../common/dto/index.js';
import { purchasableStoreWhere } from '../../catalog/domain/visibility.js';

export interface HaggleServiceDeps extends ServiceDeps {
  prisma: PrismaClient;
  queue: JobQueue;
  realtime: RealtimePublisher;
}

export type HaggleRow = DiscountRequest & {
  product: { name: unknown; price: number; currency: string; storeId: string };
};

const INCLUDE = { product: { select: { name: true, price: true, currency: true, storeId: true } } };

export class HaggleService extends BaseService {
  private readonly prisma: PrismaClient;
  private readonly queue: JobQueue;
  private readonly realtime: RealtimePublisher;

  constructor(deps: HaggleServiceDeps) {
    super(deps);
    this.prisma = deps.prisma;
    this.queue = deps.queue;
    this.realtime = deps.realtime;
  }

  async ask(input: {
    productId: string;
    askedPrice: number;
    message?: string | undefined;
  }): Promise<HaggleRow> {
    const customerId = this.callerCustomerId();
    const product = await this.prisma.product.findFirst({
      // Goods of this tenant, in a stall the public may buy from: the same window the shelf shows.
      where: {
        id: input.productId,
        tenantId: this.tenantId(),
        deletedAt: null,
        available: true,
        store: purchasableStoreWhere(),
      },
      select: {
        id: true,
        storeId: true,
        price: true,
        currency: true,
        name: true,
        store: { select: { cityId: true } },
      },
    });
    if (product === null) throw new NotFoundError('Product', input.productId);
    if (input.askedPrice >= product.price)
      throw new ConflictError('Ask for less than the list price');
    if (input.askedPrice < product.price * HAGGLE.MIN_SHARE) {
      throw new ConflictError('That is below half the price — the stall will not answer');
    }
    const open = await this.prisma.discountRequest.findFirst({
      where: {
        customerId,
        productId: product.id,
        status: { in: ['PENDING', 'ACCEPTED'] },
        expiresAt: { gt: new Date() },
      },
    });
    if (open !== null) throw new ConflictError('You already have an open ask for this product');

    const row = await this.prisma.discountRequest.create({
      data: {
        tenantId: this.tenantId(),
        customerId,
        storeId: product.storeId,
        productId: product.id,
        askedPrice: input.askedPrice,
        message: input.message ?? null,
        expiresAt: new Date(Date.now() + HAGGLE.ASK_TTL_HOURS * 3_600_000),
      },
      include: INCLUDE,
    });

    // The desk answers for the stall: the ask lands on the city's board at once.
    await this.realtime.emit(room.operator(product.store.cityId), WS_EVENT.OPERATOR_REQUEST, {
      kind: 'haggle',
      id: row.id,
      storeId: row.storeId,
      cityId: product.store.cityId,
    });
    return row;
  }

  /** The customer's own asks, open or recently answered. */
  async mine(): Promise<HaggleRow[]> {
    const customerId = this.callerCustomerId();
    return this.prisma.discountRequest.findMany({
      where: { customerId, expiresAt: { gt: new Date(Date.now() - 86_400_000) } },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: INCLUDE,
    });
  }

  /** Every ask still waiting for an answer, across the stalls: the desk's queue, oldest first. */
  async open(): Promise<HaggleRow[]> {
    this.assertDesk();
    return this.prisma.discountRequest.findMany({
      where: { tenantId: this.tenantId(), status: 'PENDING', expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'asc' },
      take: 200,
      include: INCLUDE,
    });
  }

  /** What one stall has on the table, answered or not: the desk's view of that stall. */
  async forStore(storeId: string): Promise<HaggleRow[]> {
    await this.assertStoreAccess(storeId);
    return this.prisma.discountRequest.findMany({
      where: {
        storeId,
        OR: [
          { status: 'PENDING', expiresAt: { gt: new Date() } },
          { status: { in: ['ACCEPTED', 'DECLINED'] } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: INCLUDE,
    });
  }

  /**
   * The desk's yes, no or counter. Several operators work the same queue, so the answer is written
   * only if the ask is still waiting and has not run out — checked in the write itself, not on the
   * row read before it: of two answers at once one stands, and the other gets a 409 and sends
   * nothing to the customer.
   */
  async answer(
    id: string,
    input: { accept: boolean; price?: number | undefined; reply?: string | undefined },
  ): Promise<HaggleRow> {
    const row = await this.prisma.discountRequest.findFirst({
      where: { id, tenantId: this.tenantId() },
      include: INCLUDE,
    });
    if (row === null) throw new NotFoundError('Discount request', id);
    await this.assertStoreAccess(row.storeId);

    const offeredPrice = input.accept ? (input.price ?? row.askedPrice) : null;
    if (offeredPrice !== null && offeredPrice > row.product.price) {
      throw new ConflictError('A counter above the list price is not a discount');
    }
    const now = new Date();
    const { count } = await this.prisma.discountRequest.updateMany({
      where: { id, tenantId: this.tenantId(), status: 'PENDING', expiresAt: { gt: now } },
      data: {
        status: input.accept ? 'ACCEPTED' : 'DECLINED',
        offeredPrice,
        reply: input.reply ?? null,
        // A yes is the customer's price for a day from now; a no keeps the ask's own deadline.
        ...(input.accept
          ? { expiresAt: new Date(now.getTime() + HAGGLE.PRICE_TTL_HOURS * 3_600_000) }
          : {}),
      },
    });
    if (count === 0) {
      // Say which: another operator was first, or the ask ran out before anyone answered.
      const latest = await this.prisma.discountRequest.findFirst({
        where: { id, tenantId: this.tenantId() },
        select: { status: true },
      });
      throw new ConflictError(
        latest?.status === 'ACCEPTED' || latest?.status === 'DECLINED'
          ? 'Already answered'
          : 'The ask has expired: the customer has to ask again',
      );
    }
    const updated = await this.prisma.discountRequest.findFirstOrThrow({
      where: { id, tenantId: this.tenantId() },
      include: INCLUDE,
    });

    const dto = toHaggleDto(updated);
    await this.realtime.emit(room.customer(updated.customerId), WS_EVENT.HAGGLE_ANSWERED, dto);
    const name = (updated.product.name as Record<string, string>)['ru'] ?? '';
    await this.queue.enqueue(QUEUE.NOTIFICATIONS, JOB.SEND_NOTIFICATION, {
      tenantId: updated.tenantId,
      userId: updated.customerId,
      template: TEMPLATE.PROMO,
      params: input.accept
        ? {
            title: 'Продавец согласен',
            body: `${name} — ${(offeredPrice ?? 0) / 100} сум для вас до завтра${input.reply ? `: «${input.reply}»` : ''}`,
          }
        : {
            title: 'Скидки не будет',
            body: `${name}: продавец не уступил${input.reply ? ` — «${input.reply}»` : ''}`,
          },
      deepLink: `/stores/${updated.storeId}`,
      idempotencyKey: `notify:haggle-answer:${updated.id}`,
    });
    return updated;
  }

  /** Personal prices for the order pricing: productId → per-unit minor price. */
  async agreedPrices(customerId: string, productIds: string[]): Promise<Map<string, number>> {
    if (productIds.length === 0) return new Map();
    const rows = await this.prisma.discountRequest.findMany({
      where: {
        customerId,
        productId: { in: productIds },
        status: 'ACCEPTED',
        expiresAt: { gt: new Date() },
      },
      select: { productId: true, offeredPrice: true },
    });
    return new Map(
      rows.flatMap((row) => (row.offeredPrice === null ? [] : [[row.productId, row.offeredPrice]])),
    );
  }

  private async assertStoreAccess(storeId: string): Promise<void> {
    const store = await this.prisma.store.findFirst({
      where: { id: storeId, tenantId: this.tenantId() },
      select: { tenantId: true },
    });
    if (store === null) throw new NotFoundError('Store', storeId);
    // The lookup above is the tenant's: a stall of another tenant is already NotFound.
    this.assertDesk();
  }

  /** The desk answers for every stall: it holds store:write, and is whoever may read every order. */
  private assertDesk(): void {
    this.authorize(PERMISSION.STORE_WRITE);
    if (!this.currentUser().permissions.includes(PERMISSION.ORDER_READ_ANY)) {
      throw new ForbiddenError('Requests to a stall are answered by the desk');
    }
  }

  private callerCustomerId(): string {
    const user = this.currentUser();
    if (user.customerId === undefined) throw new ForbiddenError('Customer profile required');
    return user.customerId;
  }

  /** Money helper for callers that hold a row. */
  static price(minor: number, currency: string) {
    return money(minor, currency as Currency);
  }
}
