/**
 * Orders persistence (Prisma). Tenant-scoped.
 */
import {
  ACTIVE_ORDER_STATUSES,
  BILL_CAPPED_PAYMENT_STATUSES,
  ORDER_STATUS,
  SETTLED_INVOICE_STATUSES,
  SUBSTITUTION_ANSWER,
  WEIGHING_STATUSES,
  type OrderStatus,
  type PaymentMethod,
  type SubstitutionPolicy,
} from '@bazar/constants';
import type { Order, Prisma } from '@prisma/client';
import { BaseRepository, type PrismaTransaction } from '../../../common/base/base.repository.js';
import { ConflictError, ERROR_CODE, NotFoundError } from '../../../common/errors/index.js';
import type { PaginatedResult } from '../../../common/pagination/index.js';
import { boughtSoFar } from '../domain/order-weighing.js';
import { effectiveAnswer } from '../domain/substitution.js';
import type {
  ActualQuantity,
  FrozenAddress,
  OrderListFilters,
  OrderTotals,
  PricedItem,
} from '../types/index.js';

/** Not yet out of the stall: the bill may still move, up to the customer's limit. */
const BILL_OPEN_STATUSES: readonly OrderStatus[] = [
  ORDER_STATUS.PENDING,
  ORDER_STATUS.CONFIRMED,
  ORDER_STATUS.SEARCHING_COURIER,
  ORDER_STATUS.COURIER_ASSIGNED,
  ...WEIGHING_STATUSES,
];

/** What a caller almost always wants alongside the order itself. */
const ORDER_INCLUDE = {
  items: true,
  store: {
    select: {
      id: true,
      name: true,
      type: true,
      status: true,
      rating: true,
      logoUrl: true,
      phone: true,
      standNumber: true,
      address: true,
      // The courier is sent here, so the pickup point travels with the order.
      lat: true,
      lng: true,
    },
  },
  statusHistory: { orderBy: { at: 'asc' } },
  substitutionAsks: { orderBy: { createdAt: 'asc' } },
  delivery: { select: { id: true, status: true, courierId: true, etaAt: true } },
  customer: {
    select: { id: true, userId: true, user: { select: { firstName: true, phone: true } } },
  },
} satisfies Prisma.OrderInclude;

export type OrderWithRelations = Prisma.OrderGetPayload<{ include: typeof ORDER_INCLUDE }>;

export interface CreateOrderData {
  tenantId: string;
  number: string;
  customerId: string;
  storeId: string;
  items: PricedItem[];
  totals: OrderTotals;
  address: FrozenAddress;
  paymentMethod: PaymentMethod;
  comment: string | null;
  vendorComment: string | null;
  substitutionPolicy: SubstitutionPolicy;
  /** The customer's limit for the bill once weighed goods come out heavier. */
  billLimit: number;
  /** The choice the limit was made with, for a repeat of this order. */
  overrunPercent: number;
  scheduledFor: Date | null;
  promisedAt: Date | null;
  addressId: string;
  courierFee: number;
  /** The platform's cut of the goods, fixed now: a later change of rate does not reach back. */
  commissionPercent: number;
  couponId: string | null;
  currency: string;
  recipientName: string | null;
  recipientPhone: string | null;
  groupId: string | null;
  dueAt: Date | null;
}

export class OrdersRepository extends BaseRepository {
  /**
   * Creates the order, its frozen item snapshot and the first history row in
   * one transaction: an order without items, or without a history entry, is a
   * broken record that later code has to defend against forever.
   */
  async create(data: CreateOrderData, tx?: PrismaTransaction): Promise<OrderWithRelations> {
    return this.client(tx).order.create({
      data: {
        tenantId: data.tenantId,
        number: data.number,
        customerId: data.customerId,
        storeId: data.storeId,
        subtotal: data.totals.subtotal.amount,
        deliveryFee: data.totals.deliveryFee.amount,
        serviceFee: data.totals.serviceFee.amount,
        discount: data.totals.discount.amount,
        total: data.totals.total.amount,
        currency: data.currency,
        paymentMethod: data.paymentMethod,
        comment: data.comment,
        vendorComment: data.vendorComment,
        substitutionPolicy: data.substitutionPolicy,
        billLimit: data.billLimit,
        overrunPercent: data.overrunPercent,
        scheduledFor: data.scheduledFor,
        promisedAt: data.promisedAt,
        addressId: data.addressId,
        courierFee: data.courierFee,
        commissionPercent: data.commissionPercent,
        couponId: data.couponId,
        recipientName: data.recipientName,
        recipientPhone: data.recipientPhone,
        groupId: data.groupId,
        dueAt: data.dueAt,
        addressCityId: data.address.cityId,
        addressFormatted: data.address.formatted,
        addressStreet: data.address.street,
        addressHouse: data.address.house,
        addressApartment: data.address.apartment,
        addressEntrance: data.address.entrance,
        addressFloor: data.address.floor,
        addressLandmark: data.address.landmark,
        addressInstructions: data.address.instructions,
        addressLat: data.address.lat,
        addressLng: data.address.lng,
        items: {
          create: data.items.map((item) => ({
            productId: item.productId,
            name: item.name as Prisma.InputJsonValue,
            unit: item.unit,
            quantity: item.quantity,
            unitPrice: item.unitPrice.amount,
            total: item.total.amount,
            currency: item.total.currency,
            comment: item.comment,
          })),
        },
        statusHistory: { create: { status: 'PENDING', actorId: null, comment: null } },
      },
      include: ORDER_INCLUDE,
    });
  }

  async findById(id: string, tx?: PrismaTransaction): Promise<OrderWithRelations | null> {
    return this.client(tx).order.findFirst({
      where: this.scoped({ id }),
      include: ORDER_INCLUDE,
    });
  }

  async findByNumber(number: string): Promise<OrderWithRelations | null> {
    return this.prisma.order.findFirst({
      where: this.scoped({ number }),
      include: ORDER_INCLUDE,
    });
  }

  /**
   * Writes the new status and its history row together, guarded by the status
   * it is moving from. If another request already moved the order, the update
   * matches nothing and returns null instead of overwriting a newer state.
   */
  async applyStatus(
    id: string,
    from: OrderStatus,
    to: OrderStatus,
    actorId: string | null,
    comment: string | null,
    tx?: PrismaTransaction,
  ): Promise<Order | null> {
    const client = this.client(tx);

    const result = await client.order.updateMany({
      where: this.scoped({ id, status: from }),
      data: {
        status: to,
        ...(to === 'CONFIRMED' ? { confirmedAt: new Date() } : {}),
        ...(to === 'DELIVERED' ? { deliveredAt: new Date() } : {}),
        ...(to === 'CANCELLED' ? { cancelledAt: new Date(), cancelReason: comment } : {}),
      },
    });

    if (result.count === 0) return null;

    await client.orderStatusHistory.create({
      data: { orderId: id, status: to, actorId, comment },
    });

    return client.order.findUnique({ where: { id } });
  }

  /**
   * Open B2B credit: invoices not yet paid (`isOpenInvoice`), cancelled orders excluded. One paid
   * and then partly or wholly returned is settled, not debt. An order not yet out of the stall counts
   * at its limit — the scale may still take it there — and one on its way at its bill. The same
   * measure the new order is checked at, so credit is never spent twice over.
   */
  async unpaidInvoiceTotal(customerId: string): Promise<number> {
    // A customer's open invoices are a handful: read them, rather than sum two ways in SQL.
    const open = await this.prisma.order.findMany({
      where: {
        ...this.tenantScope(),
        customerId,
        paymentMethod: 'INVOICE',
        paymentStatus: { notIn: [...SETTLED_INVOICE_STATUSES] },
        status: { notIn: ['CANCELLED', 'FAILED'] },
      },
      select: { status: true, total: true, billLimit: true },
    });
    return open.reduce(
      (sum, order) =>
        sum +
        (BILL_OPEN_STATUSES.includes(order.status)
          ? (order.billLimit ?? order.total)
          : order.total),
      0,
    );
  }

  /**
   * What the customer's wallet is already promised to: BALANCE orders not yet out of the stall,
   * each at its limit — the wallet is charged at pickup for what the scale says, up to that. Once
   * the goods have left the stall the promise is kept or broken: the charge is in the balance, or
   * the order is paid another way.
   */
  async balanceCommitted(customerId: string): Promise<number> {
    const open = await this.prisma.order.findMany({
      where: {
        ...this.tenantScope(),
        customerId,
        paymentMethod: 'BALANCE',
        status: { in: [...BILL_OPEN_STATUSES] },
      },
      select: { total: true, billLimit: true },
    });
    return open.reduce((sum, order) => sum + (order.billLimit ?? order.total), 0);
  }

  /** Sibling orders of a cross-bazaar group. */
  async findGroup(groupId: string): Promise<OrderWithRelations[]> {
    return this.prisma.order.findMany({
      where: { ...this.tenantScope(), groupId },
      include: ORDER_INCLUDE,
      orderBy: { placedAt: 'asc' },
    });
  }

  async list(filters: OrderListFilters): Promise<PaginatedResult<OrderWithRelations>> {
    const where = this.buildWhere(filters);
    return this.page(
      filters,
      (page) =>
        this.prisma.order.findMany({
          where,
          include: ORDER_INCLUDE,
          orderBy: { placedAt: 'desc' },
          ...page,
        }),
      () => this.prisma.order.count({ where }),
    );
  }

  private buildWhere(filters: OrderListFilters): Prisma.OrderWhereInput {
    const status =
      filters.activeOnly === true
        ? { in: [...ACTIVE_ORDER_STATUSES] }
        : Array.isArray(filters.status)
          ? { in: filters.status }
          : filters.status;

    return {
      ...this.tenantScope(),
      ...(status !== undefined ? { status } : {}),
      ...(filters.customerId !== undefined ? { customerId: filters.customerId } : {}),
      ...(filters.courierId !== undefined ? { courierId: filters.courierId } : {}),
      ...(filters.storeId !== undefined ? { storeId: filters.storeId } : {}),
      ...(filters.cityId !== undefined ? { addressCityId: filters.cityId } : {}),
      ...(filters.paymentMethod !== undefined ? { paymentMethod: filters.paymentMethod } : {}),
      ...(filters.paymentStatus !== undefined ? { paymentStatus: filters.paymentStatus } : {}),
      ...(filters.from !== undefined || filters.to !== undefined
        ? {
            placedAt: {
              ...(filters.from !== undefined ? { gte: filters.from } : {}),
              ...(filters.to !== undefined ? { lte: filters.to } : {}),
            },
          }
        : {}),
      // Operators search by the number the customer reads out over the phone.
      ...(filters.search !== undefined
        ? { number: { contains: filters.search, mode: 'insensitive' as const } }
        : {}),
    };
  }

  /** The writes below name the tenant too: an id that is not this tenant's order matches nothing. */
  async assignCourier(id: string, courierId: string, tx?: PrismaTransaction): Promise<void> {
    const result = await this.client(tx).order.updateMany({
      where: this.scoped({ id }),
      data: { courierId },
    });
    if (result.count === 0) throw new NotFoundError('Order', id);
  }

  async releaseCourier(id: string, tx?: PrismaTransaction): Promise<void> {
    const result = await this.client(tx).order.updateMany({
      where: this.scoped({ id }),
      data: { courierId: null },
    });
    if (result.count === 0) throw new NotFoundError('Order', id);
  }

  async setEta(id: string, etaAt: Date | null): Promise<void> {
    await this.prisma.order.updateMany({ where: this.scoped({ id }), data: { etaAt } });
  }

  async setPaymentStatus(
    id: string,
    paymentStatus: NonNullable<Prisma.OrderUpdateInput['paymentStatus']>,
    tx?: PrismaTransaction,
  ): Promise<void> {
    await this.client(tx).order.updateMany({ where: this.scoped({ id }), data: { paymentStatus } });
  }

  /**
   * Writes a weighing. Every rule that depends on the order's state is checked here, on the row as
   * this transaction sees it, not on what the service read before — two reports at once, or a
   * customer answering mid-report, cannot slip past on a stale read:
   *   the order is still this courier's, at the stall (else WEIGHING_CLOSED);
   *   a line the customer took out (or the clock did) is not bought — reported as bought it is
   *     refused (LINE_REMOVED), not reported it is written off by itself;
   *   something is left to deliver — an empty bag is a failed order, not a repriced one;
   *   once the money is held or taken, the bill only goes down (BILL_ONLY_DOWN);
   *   the bill stays within the customer's limit (BILL_LIMIT);
   *   nobody wrote in between: `updatedAt` must still be the one read (ORDER_CHANGED).
   */
  async applyActualQuantities(
    orderId: string,
    actuals: readonly ActualQuantity[],
    tx: PrismaTransaction,
    guard: { courierId: string; statuses: readonly OrderStatus[] },
  ): Promise<{ previousTotal: number; total: number }> {
    const where = this.scoped({
      id: orderId,
      courierId: guard.courierId,
      status: { in: [...guard.statuses] },
    });
    const order = await tx.order.findFirst({
      where,
      include: { items: true, substitutionAsks: true },
    });
    if (order === null)
      throw new ConflictError('The order is no longer being bought', ERROR_CODE.WEIGHING_CLOSED);

    const now = new Date();
    const removed = new Set(
      order.substitutionAsks
        .filter((ask) => effectiveAnswer(ask, now) === SUBSTITUTION_ANSWER.REMOVE)
        .map((ask) => ask.orderItemId),
    );
    const lines = order.items.map((item) => {
      const actual = actuals.find((entry) => entry.orderItemId === item.id);
      if (actual !== undefined && actual.actualQuantity > 0 && removed.has(item.id)) {
        throw new ConflictError(
          'The customer asked to leave this line out',
          ERROR_CODE.LINE_REMOVED,
        );
      }
      // A line reported in an earlier call keeps what was reported then, not what was ordered.
      const quantity = removed.has(item.id) ? 0 : (actual?.actualQuantity ?? boughtSoFar(item));
      // Written when reported, or when a removal has not reached the line yet.
      const write = actual !== undefined || quantity !== boughtSoFar(item);
      return { item, actual, quantity, write, lineTotal: Math.round(item.unitPrice * quantity) };
    });
    if (lines.every((line) => line.quantity === 0)) {
      throw new ConflictError(
        'Nothing is left to deliver: fail the order instead',
        ERROR_CODE.NOTHING_LEFT,
      );
    }
    const subtotal = lines.reduce((sum, line) => sum + line.lineTotal, 0);
    const total = Math.max(0, subtotal + order.deliveryFee + order.serviceFee - order.discount);

    if (BILL_CAPPED_PAYMENT_STATUSES.includes(order.paymentStatus) && total > order.total) {
      throw new ConflictError(
        'The order is paid: its bill can only go down',
        ERROR_CODE.BILL_ONLY_DOWN,
      );
    }
    if (order.billLimit !== null && total > order.billLimit) {
      throw new ConflictError(
        `The bill would be ${total}, above the customer's limit of ${order.billLimit}: buy less`,
        ERROR_CODE.BILL_LIMIT,
      );
    }

    // First, so a lost race writes no line at all.
    const moved = await tx.order.updateMany({
      where: { ...where, updatedAt: order.updatedAt },
      data: { subtotal, total },
    });
    if (moved.count === 0)
      throw new ConflictError('The order changed meanwhile: weigh again', ERROR_CODE.ORDER_CHANGED);

    for (const { item, actual, quantity, write, lineTotal } of lines) {
      if (!write) continue;
      // The photo's time is when it was first reported: sending the same photo again is not a new look.
      const photoUrl = actual?.photoUrl;
      const freshPhoto = photoUrl !== undefined && photoUrl !== item.weighingPhotoUrl;
      await tx.orderItem.update({
        where: { id: item.id },
        data: {
          actualQuantity: quantity,
          actualTotal: lineTotal,
          ...(freshPhoto ? { weighingPhotoUrl: photoUrl, weighedAt: now } : {}),
        },
      });
    }

    return { previousTotal: order.total, total };
  }

  async countActiveForCustomer(customerId: string): Promise<number> {
    return this.prisma.order.count({
      where: { ...this.tenantScope(), customerId, status: { in: [...ACTIVE_ORDER_STATUSES] } },
    });
  }

  /** Orders stuck in a status for too long, for the operator dashboard. */
  async findStale(status: OrderStatus, olderThan: Date): Promise<Order[]> {
    return this.prisma.order.findMany({
      where: { ...this.tenantScope(), status, updatedAt: { lt: olderThan } },
      take: 100,
    });
  }
}
