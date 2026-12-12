/**
 * Stores business logic. Store profiles, schedules, opening state, nearby search.
 */
import { PERMISSION, SEARCH_RADIUS, STORE_STATUS, type StoreStatus } from '@bazar/constants';
import { slugify } from '@bazar/utils';
import { localDateKey, minutesOfDay, tashkentParts } from '@bazar/utils';
import { Prisma } from '@prisma/client';
import { TEMPLATE } from '@bazar/notifications';
import type { PrismaClient } from '@prisma/client';
import type { JobQueue } from '../../../infrastructure/redis/queue.js';
import { JOB, QUEUE } from '../../../jobs/queues.js';
import { BaseService, type ServiceDeps } from '../../../common/base/base.service.js';
import { isDeskContext } from '../../../common/base/desk.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  StoreClosedError,
  ValidationError,
} from '../../../common/errors/domain.errors.js';
import type { PaginatedResult } from '../../../common/pagination/index.js';
import { ANONYMOUS, canSeeStore, currentViewer } from '../../catalog/domain/visibility.js';
import type { StoresRepository, StoreWithSchedule } from '../repository/stores.repository.js';
import type { OpenStore, ScheduleEntry, StoreListFilters } from '../types/index.js';

/** What the desk does with a stall every day: open it in the morning, close it for the day. */
const DAY_TO_DAY_STATUSES: readonly StoreStatus[] = [STORE_STATUS.ACTIVE, STORE_STATUS.CLOSED];

/** Tashkent is UTC+5 all year (no DST): a local calendar date's midnight, as a UTC instant. */
const tashkentMidnight = (date: string): Date => new Date(`${date}T00:00:00+05:00`);

/**
 * The report's window: `from` and `to` are Tashkent calendar days, both whole; with no `from`, the
 * first of the current Tashkent month; with no `to`, up to now. The end is exclusive (the local
 * midnight after `to`), so the last day's evening is in and the next morning is not.
 */
export function reportWindow(
  from: string | undefined,
  to: string | undefined,
  now: Date = new Date(),
): { start: Date; end: Date } {
  const { year, month } = tashkentParts(now);
  const monthStart = `${year}-${String(month).padStart(2, '0')}-01`;
  const start = tashkentMidnight(from ?? monthStart);
  const end = to !== undefined ? new Date(tashkentMidnight(to).getTime() + 86_400_000) : now;
  return { start, end };
}

export interface StoresServiceDeps extends ServiceDeps {
  repository: StoresRepository;
  prisma: PrismaClient;
  queue: JobQueue;
}

export class StoresService extends BaseService {
  private readonly repository: StoresRepository;

  private readonly prisma: PrismaClient;
  private readonly queue: JobQueue;

  constructor(deps: StoresServiceDeps) {
    super(deps);
    this.repository = deps.repository;
    this.prisma = deps.prisma;
    this.queue = deps.queue;
  }

  /** Stalls are run by the desk: their card, hours, shelf and reports are its to change. */
  private authorizeStore(store: { tenantId: string }): void {
    // No resource for can(): there is no store:write_any, and the desk owns no stall. Whose tenant
    // the stall is, is checked here instead.
    this.authorize(PERMISSION.STORE_WRITE);
    if (!isDeskContext(this.context())) throw new ForbiddenError('Stalls are run by the desk');
    if (this.context().system !== true && store.tenantId !== this.tenantId()) {
      throw new ForbiddenError('A stall of another tenant');
    }
  }

  /**
   * What only an admin decides about a stall: whether it trades at all (approval out of review,
   * suspension and lifting it, removal), which chain it belongs to, and the money rules on its
   * orders. The desk runs the stall day to day and touches no settings or money rules (see the
   * OPERATOR role): `vendor:write` is the admins' say over who trades, `pricing:write` over money.
   */
  private authorizeStanding(): void {
    this.authorize(PERMISSION.VENDOR_WRITE);
  }

  /**
   * A status change the desk makes by itself is opening and closing a live stall for the day;
   * every other move (out of review or a draft, into or out of a suspension) is the admins'.
   */
  private authorizeStatus(current: string, next: string): void {
    if (current === next) return;
    const dayToDay = (status: string) =>
      (DAY_TO_DAY_STATUSES as readonly string[]).includes(status);
    if (!dayToDay(current) || !dayToDay(next)) this.authorizeStanding();
  }

  /**
   * "Сегодня привезли": the desk ticks what came in this morning; with
   * `announce`, everyone who ordered from the stall this season hears about
   * it — with a photo of the counter when there is one.
   */
  async markArrivals(
    storeId: string,
    input: { productIds: string[]; announce: boolean; photoUrl?: string | undefined },
  ): Promise<{ marked: number; notified: number }> {
    const store = await this.get(storeId);
    this.authorizeStore(store);
    const now = new Date();
    const products = await this.prisma.product.findMany({
      where: { id: { in: input.productIds }, storeId },
      select: { id: true, name: true },
    });
    await this.prisma.product.updateMany({
      where: { id: { in: products.map((row) => row.id) } },
      data: { arrivedAt: now },
    });
    if (!input.announce || products.length === 0) return { marked: products.length, notified: 0 };

    // The season's customers: anyone who ordered here in the last 60 days.
    const since = new Date(now.getTime() - 60 * 86_400_000);
    const buyers = await this.prisma.order.findMany({
      where: { storeId, placedAt: { gte: since } },
      distinct: ['customerId'],
      select: { customerId: true },
      take: 500,
    });
    const names = products
      .map(
        (row) =>
          (row.name as Record<string, string>)['ru'] ??
          Object.values(row.name as Record<string, string>)[0] ??
          '',
      )
      .filter(Boolean);
    const storeName = (store.name as Record<string, string>)['ru'] ?? '';
    // «Сегодня» is the Tashkent day: a UTC date would let a 04:00 delivery, still yesterday in UTC,
    // collide with yesterday's announcement and stay silent.
    const day = localDateKey(now);
    for (const buyer of buyers) {
      await this.queue.enqueue(
        QUEUE.NOTIFICATIONS,
        JOB.SEND_NOTIFICATION,
        {
          tenantId: store.tenantId,
          userId: buyer.customerId,
          template: TEMPLATE.PROMO,
          params: { title: `Сегодня привезли — ${storeName}`, body: names.slice(0, 5).join(', ') },
          deepLink: `/stores/${storeId}`,
          ...(input.photoUrl !== undefined ? { imageUrl: input.photoUrl } : {}),
          idempotencyKey: `arrivals:${storeId}:${day}:${buyer.customerId}`,
        },
        { jobId: `arrivals:${storeId}:${day}:${buyer.customerId}` },
      );
    }
    return { marked: products.length, notified: buyers.length };
  }

  /**
   * A store is open when its status is ACTIVE and the local clock falls inside
   * today's schedule. A weekday with no schedule row means closed: a bazaar
   * stall that never set hours should not receive orders at 3am.
   */
  isOpen(store: StoreWithSchedule, at: Date = new Date()): boolean {
    if (store.status !== 'ACTIVE') return false;

    const { weekday } = tashkentParts(at);
    const today = store.schedule.find((entry) => entry.weekday === weekday);
    if (today === undefined || today.closed) return false;

    const minute = minutesOfDay(at);
    return minute >= today.opensAt && minute < today.closesAt;
  }

  /**
   * The loader for the platform's own work (orders, reviews, the owner's edits): whatever the
   * status, so those flows can say "closed" or "forbidden" in their own words. What a caller may
   * be shown goes through `getVisible`.
   */
  async get(id: string): Promise<StoreWithSchedule> {
    const store = await this.repository.findById(id);
    if (store === null) throw new NotFoundError('Store', id);
    return store;
  }

  /**
   * The stall as one viewer may see it: a stall in review, suspended or a draft is NotFound to
   * everyone but the desk, so its id cannot even be confirmed.
   */
  async getVisible(id: string): Promise<StoreWithSchedule> {
    const store = await this.get(id);
    const viewer = currentViewer();
    if (!canSeeStore(store, viewer)) throw new NotFoundError('Store', id);
    // A suspended vendor's stalls are shut to the public, but still the desk's to see.
    if (!viewer.staff && (await this.repository.vendorIsShut(store.vendorId))) {
      throw new NotFoundError('Store', id);
    }
    return store;
  }

  /**
   * Whether a customer sees this stall at all — live by its own status, its vendor not shut —
   * whoever is asking. A push about its goods («подешевело», «снова в наличии») goes only then: a
   * link to a stall the public cannot open is a 404 in the customer's hand.
   */
  async isPublic(id: string): Promise<boolean> {
    const store = await this.repository.findById(id);
    if (store === null || !canSeeStore(store, ANONYMOUS)) return false;
    return !(await this.repository.vendorIsShut(store.vendorId));
  }

  /**
   * What the order flow needs: the store exists, is open at the hour the order
   * is for (now, or the slot the customer picked — the rows shut at six and
   * still take orders for the morning), and has a map location a courier can
   * be sent to. Every failure here is a reason the order cannot be placed, so
   * they are all raised as distinct errors.
   */
  async getOpenStore(id: string, at: Date = new Date()): Promise<OpenStore> {
    const store = await this.get(id);

    if (!this.isOpen(store, at)) throw new StoreClosedError(id);
    if (store.lat === null || store.lng === null) {
      throw new StoreClosedError(id);
    }
    // The platform shut this vendor: no new orders, even while the stall's own status says ACTIVE.
    const vendor = await this.repository.vendorTerms(store.vendorId);
    if (vendor.shut) throw new StoreClosedError(id);

    return {
      id: store.id,
      vendorId: store.vendorId,
      type: store.type,
      name: store.name as Record<string, string>,
      cityId: store.cityId,
      lat: Number(store.lat),
      lng: Number(store.lng),
      preparationMinutes: store.preparationMinutes,
      minOrder: store.minOrder,
      freeDeliveryThreshold: store.freeDeliveryThreshold,
      currency: 'UZS',
      commissionPercent: vendor.commissionPercent,
    };
  }

  /** Delivered orders of one store in a window, as CSV — for the desk to send the vendor. */
  async report(storeId: string, from?: string, to?: string): Promise<string> {
    const store = await this.get(storeId);
    this.authorizeStore(store);
    // Days and months are Tashkent's, not the server's clock or UTC: an order delivered at 01:00
    // on the 1st, local time, belongs to the new month's act.
    const { start, end } = reportWindow(from, to);
    const orders = await this.prisma.order.findMany({
      where: { storeId, status: 'DELIVERED', deliveredAt: { gte: start, lt: end } },
      orderBy: { deliveredAt: 'asc' },
      select: {
        number: true,
        deliveredAt: true,
        subtotal: true,
        deliveryFee: true,
        total: true,
        paymentMethod: true,
        items: { select: { quantity: true } },
      },
    });
    const cell = (value: string | number | null | undefined) =>
      `"${String(value ?? '').replace(/"/g, '""')}"`;
    const lines = [
      ['order', 'delivered_at', 'items', 'goods_sum', 'delivery_sum', 'total_sum', 'payment'].join(
        ';',
      ),
      ...orders.map((order) =>
        [
          order.number,
          order.deliveredAt?.toISOString() ?? '',
          order.items.reduce((sum, item) => sum + Number(item.quantity), 0),
          (order.subtotal / 100).toFixed(2),
          (order.deliveryFee / 100).toFixed(2),
          (order.total / 100).toFixed(2),
          order.paymentMethod,
        ]
          .map(cell)
          .join(';'),
      ),
      [
        'TOTAL',
        '',
        orders.length,
        (orders.reduce((sum, o) => sum + o.subtotal, 0) / 100).toFixed(2),
        (orders.reduce((sum, o) => sum + o.deliveryFee, 0) / 100).toFixed(2),
        (orders.reduce((sum, o) => sum + o.total, 0) / 100).toFixed(2),
        '',
      ]
        .map(cell)
        .join(';'),
    ];
    return `\uFEFF${lines.join('\n')}\n`;
  }

  async list(input: StoreListFilters): Promise<PaginatedResult<StoreWithSchedule>> {
    const filters = input;
    // Stalls in any status, and whose stalls these are, are the desk's to ask.
    if ((input.anyStatus === true || input.vendorId !== undefined) && !currentViewer().staff) {
      throw new ForbiddenError('Only staff may list every stall or the stalls of a vendor');
    }
    if (filters.lat !== undefined && filters.lng !== undefined) {
      const radius = filters.radiusMeters ?? SEARCH_RADIUS.STORE_DEFAULT_METERS;
      const nearby = await this.repository.findNearby(filters.lat, filters.lng, radius, filters);
      const visible =
        filters.openNow === true ? nearby.filter((store) => this.isOpen(store)) : nearby;

      return {
        items: visible,
        pagination: {
          page: 1,
          pageSize: visible.length,
          total: visible.length,
          totalPages: 1,
          hasNext: false,
        },
      };
    }

    const result = await this.repository.list(filters);
    if (filters.openNow !== true) return result;

    return { ...result, items: result.items.filter((store) => this.isOpen(store)) };
  }

  async create(input: {
    vendorId: string;
    type: Prisma.StoreUncheckedCreateInput['type'];
    name: Record<string, string>;
    description?: Record<string, string>;
    phone?: string;
    cityId: string;
    address?: string;
    point?: { lat: number; lng: number };
    standNumber?: string;
    preparationMinutes?: number;
    schedule?: ScheduleEntry[];
  }): Promise<StoreWithSchedule> {
    // A new stall is opened by the desk for the vendor it will pay out to — one of this tenant's,
    // with an account that still exists. It starts in review: an admin approves it.
    this.authorizeStore({ tenantId: this.tenantId() });
    if (!(await this.repository.vendorExists(input.vendorId))) {
      throw new ValidationError({ vendorId: ['No such vendor'] }, 'No such vendor');
    }

    // Slug is generated once, from whichever name the stall was given first, and
    // never regenerated: links to a store must not break when it is renamed.
    const base = input.name.uz ?? input.name.ru ?? input.name.en ?? 'store';
    const slug = `${slugify(base)}-${Date.now().toString(36).slice(-4)}`;

    const store = await this.repository.create({
      tenantId: this.tenantId(),
      vendorId: input.vendorId,
      type: input.type,
      name: input.name as Prisma.InputJsonValue,
      // Spread rather than `?? undefined`: Prisma treats an explicitly
      // undefined Json column differently from an absent one.
      ...(input.description !== undefined
        ? { description: input.description as Prisma.InputJsonValue }
        : {}),
      slug,
      phone: input.phone ?? null,
      cityId: input.cityId,
      address: input.address ?? null,
      lat: input.point?.lat ?? null,
      lng: input.point?.lng ?? null,
      standNumber: input.standNumber ?? null,
      preparationMinutes: input.preparationMinutes ?? 15,
      status: 'PENDING_REVIEW',
    });

    if (input.schedule !== undefined) {
      await this.repository.replaceSchedule(store.id, input.schedule);
    }

    return this.get(store.id);
  }

  /** Paid placement: `days` more on top of whatever is left. Called by the payment handler. */
  async promote(id: string, days: number): Promise<Date> {
    const store = await this.get(id);
    const from =
      store.promotedUntil !== null && store.promotedUntil > new Date()
        ? store.promotedUntil
        : new Date();
    const promotedUntil = new Date(from.getTime() + days * 86_400_000);
    await this.repository.update(id, { promotedUntil });
    return promotedUntil;
  }

  /**
   * The desk keeps the card (names, photos, hours, phone, stand, tags) and opens and closes a live
   * stall for the day; the stall's standing, its chain and its money rules are the admins'.
   */
  async update(id: string, input: Record<string, unknown>): Promise<StoreWithSchedule> {
    const store = await this.get(id);
    this.authorizeStore(store);
    // Checked on what actually changes: the cabinet's form posts the chain and the money rules
    // back as they are along with the hours, and an operator saving the hours changes neither.
    const changes = (key: 'chainSlug' | 'minOrder' | 'freeDeliveryThreshold') =>
      input[key] !== undefined && input[key] !== store[key];
    if (input.status !== undefined) this.authorizeStatus(store.status, input.status as string);
    if (changes('chainSlug')) this.authorizeStanding();
    if (changes('minOrder') || changes('freeDeliveryThreshold')) {
      this.authorize(PERMISSION.PRICING_WRITE);
    }

    const data: Prisma.StoreUpdateInput = {
      ...(input.name !== undefined ? { name: input.name as Prisma.InputJsonValue } : {}),
      ...(input.description !== undefined
        ? { description: input.description as Prisma.InputJsonValue }
        : {}),
      ...(input.phone !== undefined ? { phone: input.phone as string } : {}),
      ...(input.address !== undefined ? { address: input.address as string } : {}),
      ...(input.standNumber !== undefined ? { standNumber: input.standNumber as string } : {}),
      ...(input.preparationMinutes !== undefined
        ? { preparationMinutes: input.preparationMinutes as number }
        : {}),
      ...(input.status !== undefined
        ? { status: input.status as NonNullable<Prisma.StoreUpdateInput['status']> }
        : {}),
      ...(input.logoUrl !== undefined ? { logoUrl: input.logoUrl as string | null } : {}),
      ...(input.coverUrl !== undefined ? { coverUrl: input.coverUrl as string | null } : {}),
      ...(input.counterPhotoUrl !== undefined
        ? {
            counterPhotoUrl: input.counterPhotoUrl as string | null,
            counterPhotoAt: input.counterPhotoUrl === null ? null : new Date(),
          }
        : {}),
      ...(input.tags !== undefined ? { tags: input.tags as string[] } : {}),
      ...(input.chainSlug !== undefined ? { chainSlug: input.chainSlug as string | null } : {}),
      ...(input.minOrder !== undefined ? { minOrder: input.minOrder as number | null } : {}),
      ...(input.freeDeliveryThreshold !== undefined
        ? { freeDeliveryThreshold: input.freeDeliveryThreshold as number | null }
        : {}),
      ...(input.ownerName !== undefined ? { ownerName: input.ownerName as string | null } : {}),
      ...(input.ownerSince !== undefined ? { ownerSince: input.ownerSince as number | null } : {}),
      ...(input.ownerPhotoUrl !== undefined
        ? { ownerPhotoUrl: input.ownerPhotoUrl as string | null }
        : {}),
      ...(input.ownerMotto !== undefined
        ? {
            ownerMotto:
              input.ownerMotto === null
                ? Prisma.JsonNull
                : (input.ownerMotto as Prisma.InputJsonValue),
          }
        : {}),
    };

    const point = input.point as { lat: number; lng: number } | undefined;
    if (point !== undefined) {
      data.lat = point.lat;
      data.lng = point.lng;
    }

    // A status change is checked against the status read above, so the write lands only on that
    // status: the desk opening a stall for the day must not lift a suspension made meanwhile.
    const updated =
      input.status !== undefined
        ? await this.repository.updateWhileIn(id, store.status, data)
        : await this.repository.update(id, data);
    if (updated === null) throw new ConflictError('The stall changed meanwhile, refresh and retry');

    if (Array.isArray(input.schedule)) {
      await this.repository.replaceSchedule(id, input.schedule as ScheduleEntry[]);
      return this.get(id);
    }

    return updated;
  }

  async setSchedule(id: string, schedule: ScheduleEntry[]): Promise<StoreWithSchedule> {
    const store = await this.get(id);
    this.authorizeStore(store);
    await this.repository.replaceSchedule(id, schedule);
    return this.get(id);
  }

  /** Removing a stall is a decision about who trades: the admins'. */
  async remove(id: string): Promise<void> {
    const store = await this.get(id);
    this.authorizeStore(store);
    this.authorizeStanding();
    // Soft delete: past orders still reference this store.
    await this.repository.softDelete(id);
  }

  async refreshRating(storeId: string): Promise<void> {
    await this.repository.refreshRating(storeId);
  }
}
