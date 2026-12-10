/**
 * «Покажите товар». A customer asks the stall for a photograph of one good as it lies on the counter
 * now, and the customer hears at once, the photo in the push. Who answers, first come:
 *   the scale — a courier weighed this very good minutes ago and photographed it: answered on the spot;
 *   a courier at the stall — buying there right now, they see the ask and shoot it;
 *   the desk — an operator gets it from the stall and uploads it.
 * The photo then shows on the good's page for everyone while it is fresh — one buyer's question
 * answers the next.
 */
import {
  LOOK,
  LOOK_SOURCE,
  ORDER_STATUS,
  PERMISSION,
  type LookSource,
  type OrderStatus,
} from '@bazar/constants';
import { TEMPLATE } from '@bazar/notifications';
import { WS_EVENT, type LivePhotoDto, type SensorsPolicy } from '@bazar/types';
import type { PrismaClient, ProductLook } from '@prisma/client';
import { BaseService, type ServiceDeps } from '../../../common/base/base.service.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../../../common/errors/domain.errors.js';
import type { JobQueue } from '../../../infrastructure/redis/queue.js';
import type { RealtimePublisher } from '../../../infrastructure/redis/realtime-events.js';
import { JOB, QUEUE } from '../../../jobs/queues.js';
import { room } from '../../../websocket/rooms.js';
import {
  currentViewer,
  purchasableStoreWhere,
  visibleProductWhere,
} from '../../catalog/domain/visibility.js';

export interface LooksServiceDeps extends ServiceDeps {
  prisma: PrismaClient;
  queue: JobQueue;
  realtime: RealtimePublisher;
  /** The tenant's courier-as-sensor settings (the automation module's). */
  sensors: () => Promise<SensorsPolicy>;
  /**
   * Whether an answer's photo is a file this platform's upload route wrote into the catalogue or
   * the weighing folder. The container builds it from the same storage config the upload route
   * writes with (`STORAGE_PUBLIC_URL`, else the provider's own address).
   */
  isOwnUpload: (url: string) => boolean;
}

/** The courier at the counter, buying: the same window the bill may be weighed in. */
const AT_THE_STALL: readonly OrderStatus[] = [
  ORDER_STATUS.COURIER_ARRIVED_PICKUP,
  ORDER_STATUS.PICKING_UP,
];

const PUSH_TITLE: Record<LookSource, string> = {
  // The desk uploads what it got from the stall: nobody at the counter «showed» it in the app.
  desk: 'Фото товара с прилавка',
  scale: 'Курьер показал товар',
  courier: 'Курьер показал товар',
};
const PUSH_BODY: Record<LookSource, string> = {
  desk: 'фото с прилавка, только что',
  scale: 'свежее фото с весов на прилавке',
  courier: 'фото с прилавка, только что',
};

export type LookRow = ProductLook & { product: { name: unknown } };

const INCLUDE = { product: { select: { name: true } } };
const ruName = (name: unknown): string => (name as Record<string, string>)['ru'] ?? '';

export class LooksService extends BaseService {
  private readonly prisma: PrismaClient;
  private readonly queue: JobQueue;
  private readonly realtime: RealtimePublisher;
  private readonly sensors: () => Promise<SensorsPolicy>;
  private readonly isOwnUpload: (url: string) => boolean;

  constructor(deps: LooksServiceDeps) {
    super(deps);
    this.prisma = deps.prisma;
    this.queue = deps.queue;
    this.realtime = deps.realtime;
    this.sensors = deps.sensors;
    this.isOwnUpload = deps.isOwnUpload;
  }

  /**
   * Asks the stall for a photo. Asking again for the same good while the first ask waits is the same
   * ask; a customer keeps at most `LOOK.MAX_WAITING` waiting at once.
   */
  async ask(productId: string): Promise<LookRow> {
    const customerId = this.callerCustomerId();
    const now = new Date();
    const product = await this.prisma.product.findFirst({
      // On sale in a stall the public may buy from: the same window the shelf shows.
      where: {
        id: productId,
        tenantId: this.tenantId(),
        deletedAt: null,
        available: true,
        store: purchasableStoreWhere(),
      },
      select: { id: true, storeId: true, store: { select: { cityId: true } } },
    });
    if (product === null) throw new NotFoundError('Product', productId);

    const waiting = { customerId, photoUrl: null, expiresAt: { gt: now } };
    const same = await this.prisma.productLook.findFirst({
      where: { ...waiting, productId },
      include: INCLUDE,
    });
    if (same !== null) return same;
    if ((await this.prisma.productLook.count({ where: waiting })) >= LOOK.MAX_WAITING) {
      throw new ConflictError('Wait for the stalls to answer the photos you asked for');
    }

    const sensors = await this.sensors();
    const expiresAt = new Date(now.getTime() + LOOK.ASK_TTL_MINUTES * 60_000);

    // A courier weighed this very good minutes ago and photographed it: that is the answer, now.
    // The photo keeps the time it was taken, so the good's page never calls it fresher than it is.
    const scale = await this.freshScalePhoto(product.id, sensors, now);
    if (scale !== null) {
      return this.prisma.productLook.create({
        data: {
          tenantId: this.tenantId(),
          customerId,
          storeId: product.storeId,
          productId: product.id,
          expiresAt,
          photoUrl: scale.url,
          answeredAt: scale.takenAt,
          source: LOOK_SOURCE.SCALE,
        },
        include: INCLUDE,
      });
    }

    const row = await this.prisma.productLook.create({
      data: {
        tenantId: this.tenantId(),
        customerId,
        storeId: product.storeId,
        productId: product.id,
        expiresAt,
      },
      include: INCLUDE,
    });

    // The desk answers for the stall: the ask lands on the city's board at once.
    await this.realtime.emit(room.operator(product.store.cityId), WS_EVENT.OPERATOR_REQUEST, {
      kind: 'look',
      id: row.id,
      storeId: row.storeId,
      cityId: product.store.cityId,
    });
    // And whoever is buying at that counter right now sees it too: one photo, ten seconds.
    if (sensors.courierLooks) {
      const there = await this.prisma.order.findMany({
        where: {
          tenantId: this.tenantId(),
          storeId: row.storeId,
          status: { in: [...AT_THE_STALL] },
          courierId: { not: null },
        },
        select: { courierId: true },
      });
      for (const courierId of new Set(there.map((order) => order.courierId as string))) {
        await this.realtime.emit(room.courier(courierId), WS_EVENT.COURIER_LOOK_REQUEST, {
          lookId: row.id,
          storeId: row.storeId,
        });
      }
    }
    return row;
  }

  /** The newest scale photo of the good within the tenant's freshness, or none. */
  private async freshScalePhoto(
    productId: string,
    sensors: SensorsPolicy,
    now: Date,
  ): Promise<{ url: string; takenAt: Date } | null> {
    if (sensors.scalePhotoMinutes === null) return null;
    const item = await this.prisma.orderItem.findFirst({
      where: {
        productId,
        order: { tenantId: this.tenantId() },
        weighingPhotoUrl: { not: null },
        // Weighed, not «not at the stall» (0): a photo of an empty spot shows no good.
        actualQuantity: { gt: 0 },
        weighedAt: { gte: new Date(now.getTime() - sensors.scalePhotoMinutes * 60_000) },
      },
      orderBy: { weighedAt: 'desc' },
      select: { weighingPhotoUrl: true, weighedAt: true },
    });
    return item?.weighingPhotoUrl == null || item.weighedAt === null
      ? null
      : { url: item.weighingPhotoUrl, takenAt: item.weighedAt };
  }

  /**
   * A courier just photographed this good on the scale: every ask for it still waiting is answered
   * with that photo. Called by the platform on the courier's weighing report.
   */
  async answerFromScale(productId: string, photoUrl: string): Promise<number> {
    if (this.context().system !== true) throw new ForbiddenError('Only the platform answers so');
    if ((await this.sensors()).scalePhotoMinutes === null) return 0;
    const waiting = await this.prisma.productLook.findMany({
      where: {
        tenantId: this.tenantId(),
        productId,
        photoUrl: null,
        expiresAt: { gt: new Date() },
      },
      include: INCLUDE,
    });
    let answered = 0;
    for (const row of waiting) {
      if (await this.settle(row, photoUrl, LOOK_SOURCE.SCALE)) answered += 1;
    }
    return answered;
  }

  /**
   * The asks a courier can answer: those waiting at the stalls they are buying at right now. Empty
   * for anyone else, and when the tenant keeps the photos with the desk.
   */
  async atStall(): Promise<LookRow[]> {
    const courierId = this.currentUser().courierId;
    if (courierId === undefined || !(await this.sensors()).courierLooks) return [];
    const stores = await this.stallsOf(courierId);
    if (stores.length === 0) return [];
    return this.prisma.productLook.findMany({
      where: {
        tenantId: this.tenantId(),
        storeId: { in: stores },
        photoUrl: null,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'asc' },
      take: 20,
      include: INCLUDE,
    });
  }

  private async stallsOf(courierId: string): Promise<string[]> {
    const orders = await this.prisma.order.findMany({
      where: { tenantId: this.tenantId(), courierId, status: { in: [...AT_THE_STALL] } },
      select: { storeId: true },
    });
    return [...new Set(orders.map((order) => order.storeId))];
  }

  /** The customer's own asks of the last day, newest first. */
  async mine(productId?: string): Promise<LookRow[]> {
    const customerId = this.callerCustomerId();
    return this.prisma.productLook.findMany({
      where: {
        customerId,
        ...(productId !== undefined ? { productId } : {}),
        createdAt: { gt: new Date(Date.now() - 86_400_000) },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: INCLUDE,
    });
  }

  /** Every photo still waiting, across the stalls: the desk's queue, oldest first. */
  async open(): Promise<LookRow[]> {
    this.assertDesk();
    return this.prisma.productLook.findMany({
      where: { tenantId: this.tenantId(), photoUrl: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'asc' },
      take: 200,
      include: INCLUDE,
    });
  }

  /** What a stall is asked to show: the waiting asks, and its answers of the last day. */
  async forStore(storeId: string): Promise<LookRow[]> {
    await this.assertStoreAccess(storeId);
    const now = new Date();
    return this.prisma.productLook.findMany({
      where: {
        storeId,
        OR: [
          { photoUrl: null, expiresAt: { gt: now } },
          { answeredAt: { gt: new Date(now.getTime() - 86_400_000) } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: INCLUDE,
    });
  }

  /**
   * The photo, uploaded by the desk or by a courier buying at that stall now. Taken late is still
   * taken — the good shows it either way — but an ask is answered once: the first photo stands.
   * The link goes into the customer's push and onto the good's public page, so it has to be a file
   * this platform's upload route wrote, never an address from elsewhere.
   */
  async answer(id: string, photoUrl: string): Promise<LookRow> {
    if (!this.isOwnUpload(photoUrl)) {
      throw new ValidationError(
        { photoUrl: ['Upload the photo first: only its link from /uploads is accepted'] },
        'Not an uploaded photo',
      );
    }
    const row = await this.prisma.productLook.findFirst({
      where: { id, tenantId: this.tenantId() },
      include: INCLUDE,
    });
    if (row === null) throw new NotFoundError('Look', id);
    const source = await this.answererOf(row.storeId);
    const answeredAt = await this.settle(row, photoUrl, source);
    if (answeredAt === null) throw new ConflictError('Already answered');
    return { ...row, photoUrl, answeredAt, source, updatedAt: answeredAt };
  }

  /** The desk, or a courier at that very counter (where the tenant lets couriers answer). */
  private async answererOf(storeId: string): Promise<LookSource> {
    const courierId = this.currentUser().courierId;
    if (courierId !== undefined && !this.isDesk()) {
      if (
        (await this.sensors()).courierLooks &&
        (await this.stallsOf(courierId)).includes(storeId)
      ) {
        return LOOK_SOURCE.COURIER;
      }
      throw new ForbiddenError('Only a courier buying at this stall may answer');
    }
    await this.assertStoreAccess(storeId);
    return LOOK_SOURCE.DESK;
  }

  /** Writes the answer once and tells the customer; null when someone answered first. */
  private async settle(row: LookRow, photoUrl: string, source: LookSource): Promise<Date | null> {
    const answeredAt = new Date();
    const { count } = await this.prisma.productLook.updateMany({
      where: { id: row.id, photoUrl: null },
      data: { photoUrl, answeredAt, source },
    });
    if (count === 0) return null;

    await this.queue.enqueue(QUEUE.NOTIFICATIONS, JOB.SEND_NOTIFICATION, {
      tenantId: row.tenantId,
      userId: row.customerId,
      template: TEMPLATE.PROMO,
      params: {
        title: PUSH_TITLE[source],
        body: `${ruName(row.product.name)} — ${PUSH_BODY[source]}`,
      },
      imageUrl: photoUrl,
      deepLink: `/product/${row.productId}`,
      idempotencyKey: `notify:look-answer:${row.id}`,
    });
    return answeredAt;
  }

  /**
   * The good's fresh photos from the stall, newest first: what anyone who may see the good sees.
   * A hidden good has none — the same NotFound its page gives.
   */
  async livePhotos(productId: string): Promise<LivePhotoDto[]> {
    const product = await this.prisma.product.findFirst({
      where: {
        id: productId,
        tenantId: this.tenantId(),
        deletedAt: null,
        AND: [visibleProductWhere(currentViewer(), { soldOutToo: true })],
      },
      select: { id: true },
    });
    if (product === null) throw new NotFoundError('Product', productId);
    const rows = await this.prisma.productLook.findMany({
      where: {
        productId,
        answeredAt: { gt: new Date(Date.now() - LOOK.FRESH_HOURS * 3_600_000) },
      },
      orderBy: { answeredAt: 'desc' },
      take: 3,
      select: { photoUrl: true, answeredAt: true },
    });
    return rows.flatMap((row) =>
      row.photoUrl === null || row.answeredAt === null
        ? []
        : [{ url: row.photoUrl, takenAt: row.answeredAt.toISOString() }],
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

  private isDesk(): boolean {
    const { permissions } = this.currentUser();
    return (
      permissions.includes(PERMISSION.STORE_WRITE) &&
      permissions.includes(PERMISSION.ORDER_READ_ANY)
    );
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
}
