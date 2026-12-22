/**
 * Orders business logic. Order lifecycle: creation, state machine, status history, cancellation, repeat order.
 */
import { randomUUID } from 'node:crypto';
import { haversineMeters, type LatLng } from '@bazar/maps';
import {
  type Currency,
  DEFAULT_CURRENCY,
  GUARANTEE,
  LIMITS,
  ORDER_STATUS,
  type OrderStatus,
  PAYMENT_METHOD,
  PERMISSION,
  type PaymentMethod,
  type PaymentStatus,
  SAME_BAZAAR_METERS,
  OVERRUN_PERCENT_DEFAULT,
  isOverrunPercent,
  SUBSTITUTION_POLICY,
  VEHICLE_AVG_SPEED_KMH,
  STORE_TYPE,
  WEIGHING_STATUSES,
  isOpenInvoice,
} from '@bazar/constants';
import { add, money, multiply, sumMoney, zero, type Money } from '@bazar/payments';
import { unitPriceFor } from '@bazar/storefront';
import type { OrderQuoteDto, QuoteOrderDto } from '@bazar/types';
import { orderNumber } from '@bazar/utils';
import type { ChatMessage, PrismaClient } from '@prisma/client';
import type { PrismaTransaction } from '../../../common/base/base.repository.js';
import { BaseService, type ServiceDeps } from '../../../common/base/base.service.js';
import { ERROR_CODE } from '../../../common/errors/error-codes.js';
import {
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../../common/errors/index.js';
import type { PaginatedResult } from '../../../common/pagination/index.js';
import { runInTransaction } from '../../../database/transaction.js';
import { createEvent } from '../../../events/event-bus.js';
import {
  billLimitRejections,
  ordersCreated,
  orderStatusChanges,
} from '../../../infrastructure/telemetry/metrics.js';
import type { AddressesService } from '../../addresses/service/addresses.service.js';
import type { CartService } from '../../cart/service/cart.service.js';
import type { CatalogService } from '../../catalog/service/catalog.service.js';
import type { PricingService } from '../../pricing/service/pricing.service.js';
import type { Quote } from '../../pricing/types/index.js';
import type { PromotionsService } from '../../promotions/service/promotions.service.js';
import type { AppliedCoupon } from '../../promotions/types/index.js';
import type { StoresService } from '../../stores/service/stores.service.js';
import type { OpenStore } from '../../stores/types/index.js';
import type { HaggleService } from '../../haggle/service/haggle.service.js';
import {
  assertActorTransition,
  COURIER_ACTION_STATUS,
  isTerminal,
  type Actor,
  type CourierAction,
} from '../domain/order-state-machine.js';
import { ORDER_EVENT, orderRef, type OrderEventPayloads } from '../domain/order.events.js';
import { standingOn } from '../domain/order-party.js';
import {
  billLimit,
  freshScalePhotos,
  isBuyableQuantity,
  newlyMissing,
  replacedGoods,
  replacedLineIds,
} from '../domain/order-weighing.js';
import type { OrdersRepository, OrderWithRelations } from '../repository/orders.repository.js';
import type {
  ActualQuantity,
  CreateOrderInput,
  OrderItemInput,
  OrderListFilters,
  OrderTotals,
  PricedItem,
} from '../types/index.js';

export interface OrdersServiceDeps extends ServiceDeps {
  prisma: PrismaClient;
  repository: OrdersRepository;
  cart: CartService;
  catalog: CatalogService;
  stores: StoresService;
  addresses: AddressesService;
  pricing: PricingService;
  promotions: PromotionsService;
  /**
   * The desk's autopilot: decides a just-placed order and says whether it confirms itself now. It
   * also starts the desk's clock on the orders it leaves to a person.
   */
  decideOnPlacement: (orderId: string) => Promise<boolean>;
  haggle: HaggleService;
  /**
   * Before a weighing is written: substitution questions whose time is up get the clock's answer,
   * so the bill is checked against what now stands.
   */
  settleOverdueAsks: (orderId: string) => Promise<void>;
  /**
   * Whether a scale photo is a file the upload route wrote into the weighing folder. It is shown to
   * the customer and may answer «Покажите товар» publicly. The container builds it from the same
   * storage config the upload route writes with.
   */
  isWeighingPhoto: (url: string) => boolean;
  /**
   * What the customer's wallet holds now, in minor units. The ledger is the payments module's, and
   * that module is built on this one, so the container hands the reading in.
   */
  walletBalanceOf: (customerId: string) => Promise<number>;
}

export class OrdersService extends BaseService {
  private readonly prisma: PrismaClient;
  private readonly repository: OrdersRepository;
  private readonly cart: CartService;
  private readonly catalog: CatalogService;
  private readonly stores: StoresService;
  private readonly haggle: HaggleService;
  private readonly addresses: AddressesService;
  private readonly pricing: PricingService;
  private readonly promotions: PromotionsService;
  private readonly settleOverdueAsks: (orderId: string) => Promise<void>;
  private readonly isWeighingPhoto: (url: string) => boolean;
  private readonly decideOnPlacement: (orderId: string) => Promise<boolean>;
  private readonly walletBalanceOf: (customerId: string) => Promise<number>;

  constructor(deps: OrdersServiceDeps) {
    super(deps);
    this.prisma = deps.prisma;
    this.repository = deps.repository;
    this.cart = deps.cart;
    this.catalog = deps.catalog;
    this.stores = deps.stores;
    this.haggle = deps.haggle;
    this.addresses = deps.addresses;
    this.pricing = deps.pricing;
    this.promotions = deps.promotions;
    this.decideOnPlacement = deps.decideOnPlacement;
    this.settleOverdueAsks = deps.settleOverdueAsks;
    this.isWeighingPhoto = deps.isWeighingPhoto;
    this.walletBalanceOf = deps.walletBalanceOf;
  }

  /**
   * Creation is the only place prices are decided. Everything is captured now:
   * item prices, the delivery fee, the discount and the address text. Later
   * edits to the catalog, the tariff or the saved address cannot change what
   * this customer agreed to pay.
   */
  async create(input: CreateOrderInput, asCustomerId?: string): Promise<OrderWithRelations> {
    const customerId = this.orderingCustomerId(asCustomerId);
    const byJob = asCustomerId !== undefined && this.context().system === true;
    await this.assertMayOrder(customerId);

    // A window that has already started cannot be promised: a checkout left open overnight has to
    // choose again. The subscription job keeps its own schedule.
    if (!byJob && input.scheduledFor !== undefined && input.scheduledFor.getTime() <= Date.now()) {
      throw new ConflictError(WINDOW_STARTED);
    }
    const store = await this.stores.getOpenStore(input.storeId, input.scheduledFor);
    const address = await this.addresses.getFrozen(input.addressId, customerId);

    const items = await this.priceItems(input, customerId);
    if (items.length === 0) {
      throw new AppError(ERROR_CODE.CART_EMPTY, 422, 'Nothing to order');
    }
    if (items.length > LIMITS.ORDER_MAX_ITEMS) {
      throw new ConflictError(`An order may hold at most ${LIMITS.ORDER_MAX_ITEMS} items`);
    }

    const currency = items[0]!.total.currency;
    const subtotal = sumMoney(
      items.map((item) => item.total),
      currency,
    );

    const coupon =
      input.couponCode === undefined
        ? null
        : await this.promotions.evaluate(input.couponCode, input.storeId, subtotal, customerId);
    const plus = await this.isPlus(customerId);
    const dueAt = await this.invoiceDueAt(input.paymentMethod, customerId);

    if (address.lat === null || address.lng === null) {
      throw new AppError(
        ERROR_CODE.UNDELIVERABLE_ADDRESS,
        422,
        'Address has no map location; pick a point on the map',
      );
    }

    // Priced exactly as the quote the customer was shown.
    const quote = await this.priceTrip({
      from: { lat: store.lat, lng: store.lng },
      to: { lat: address.lat, lng: address.lng },
      cityId: address.cityId,
      at: input.scheduledFor,
      store,
      items,
      subtotal,
      coupon,
      plus,
      group: input,
    });

    if (!quote.deliverable) {
      throw new AppError(
        ERROR_CODE.ORDER_BELOW_MINIMUM,
        422,
        quote.reason ?? 'Order cannot be delivered',
      );
    }

    const totals = quotedTotals(quote);
    // The customer's own limit: the total now, and their chosen share of the weighed goods on top.
    const overrunPercent = input.overrunPercent ?? OVERRUN_PERCENT_DEFAULT;
    const limit = billLimit(
      totals.total.amount,
      items.map((item) => ({ unit: item.unit, total: item.total.amount })),
      overrunPercent,
    );
    // Credit covers what the customer agreed the bill may come to, not just the first figure.
    if (dueAt !== null) await this.assertCredit(customerId, limit);
    // The wallet is held to the same limit: it is charged at pickup, for what the scale says.
    if (input.paymentMethod === PAYMENT_METHOD.BALANCE) {
      await this.assertWalletCovers(customerId, limit);
    }

    const order = await runInTransaction(this.prisma, async (tx) => {
      const created = await this.repository.create(
        {
          tenantId: this.tenantId(),
          number: orderNumber(),
          customerId,
          storeId: input.storeId,
          items,
          totals,
          address,
          paymentMethod: input.paymentMethod,
          comment: input.comment ?? null,
          vendorComment: input.vendorComment ?? null,
          substitutionPolicy: input.substitutionPolicy ?? SUBSTITUTION_POLICY.CALL,
          billLimit: limit,
          overrunPercent,
          scheduledFor: input.scheduledFor ?? null,
          // A slot is promised by the end of its window; ASAP by the ETA shown at checkout.
          promisedAt:
            input.scheduledFor !== undefined
              ? new Date(input.scheduledFor.getTime() + GUARANTEE.SLOT_WINDOW_MINUTES * 60_000)
              : new Date(Date.now() + this.etaMinutesFor(store, quote.distanceMeters) * 60_000),
          couponId: coupon?.couponId ?? null,
          addressId: input.addressId,
          // A group's followers ride on the leader's trip: no second payout.
          courierFee: input.groupFollower === true ? 0 : quote.courierFee.amount,
          // The stall's own rate when the desk set one, else the zone tariff's.
          commissionPercent: store.commissionPercent ?? quote.commissionPercent,
          currency,
          recipientName: input.recipientName ?? null,
          recipientPhone: input.recipientPhone ?? null,
          groupId: input.groupId ?? null,
          dueAt,
        },
        tx,
      );

      if (coupon !== null) {
        await this.promotions.redeem(coupon.couponId, customerId, created.id, coupon.discount, tx);
      }

      // The cart has become an order; leaving it would let the customer
      // check out the same goods twice.
      if (input.items === undefined) {
        await this.cart.clear(customerId, input.storeId, tx);
      }

      return created;
    });

    ordersCreated.labels(address.cityId, input.paymentMethod).inc();

    // Published after commit: handlers send notifications, and there is no
    // recalling an SMS if the transaction had rolled back.
    await this.publish(
      createEvent(ORDER_EVENT.CREATED, {
        ...orderRef(order),
        total: totals.total.amount,
        currency,
        paymentMethod: input.paymentMethod,
        itemCount: items.length,
      }),
    );

    // The autopilot's look: an order its rules pass goes straight to the courier search (whatever
    // the method — all are paid after confirming); the rest wait for the desk, with the reasons.
    if (await this.decideOnPlacement(order.id)) {
      return this.confirm(order.id, true);
    }

    return order;
  }

  /**
   * Cross-bazaar: several stalls of one bazaar in one courier trip. One order
   * per stall (each is confirmed, and its stall paid, on its own), one delivery
   * fee on the first, and a shared group id the dispatch follows.
   */
  async createGroup(input: CreateGroupInput): Promise<OrderWithRelations[]> {
    await this.assertSameBazaar(
      input.stores.map((entry) => entry.storeId),
      input.scheduledFor,
    );
    const groupId = randomUUID();
    const { stores, ...common } = input;
    const groupSubtotal = await this.groupSubtotal(input.addressId, stores);
    const created: OrderWithRelations[] = [];
    for (const [index, entry] of stores.entries()) {
      created.push(
        await this.create({
          ...common,
          storeId: entry.storeId,
          items: entry.items,
          groupId,
          groupFollower: index > 0,
          ...(index === 0 ? { groupSubtotal } : {}),
        }),
      );
    }
    return created;
  }

  async quoteGroup(input: QuoteGroupInput): Promise<OrderQuote[]> {
    await this.assertSameBazaar(
      input.stores.map((entry) => entry.storeId),
      input.scheduledFor === undefined ? undefined : new Date(input.scheduledFor),
    );
    const { stores, ...common } = input;
    const groupSubtotal = await this.groupSubtotal(input.addressId, stores, input.point);
    const quotes: OrderQuote[] = [];
    for (const [index, entry] of stores.entries()) {
      quotes.push(
        await this.quote({
          ...common,
          storeId: entry.storeId,
          items: entry.items,
          groupFollower: index > 0,
          ...(index === 0 ? { groupSubtotal } : {}),
        }),
      );
    }
    return quotes;
  }

  /** Goods of the whole trip: what the free-delivery threshold is measured against. */
  private async groupSubtotal(
    addressId: string | undefined,
    stores: GroupEntry[],
    point?: { lat: number; lng: number },
  ): Promise<number> {
    let total = 0;
    for (const entry of stores) {
      const quote = await this.quote({
        ...(addressId !== undefined ? { addressId } : {}),
        ...(point !== undefined ? { point } : {}),
        storeId: entry.storeId,
        items: entry.items,
        groupFollower: true,
      });
      total += quote.totals.subtotal.amount;
    }
    return total;
  }

  /** Sibling orders of a trip, the leader first. */
  group(groupId: string): Promise<OrderWithRelations[]> {
    return this.repository.findGroup(groupId);
  }

  /** Stalls farther apart than a bazaar's rows are two trips, not one. */
  private async assertSameBazaar(storeIds: string[], at?: Date): Promise<void> {
    if (new Set(storeIds).size < 2) throw new ConflictError('A group needs two different stalls');
    // Followers ride free on the leader's trip: a stall listed twice would split its goods into a free second order.
    if (new Set(storeIds).size !== storeIds.length) {
      throw new ConflictError('Each stall may appear in a group once');
    }
    const stores = await Promise.all(storeIds.map((id) => this.stores.getOpenStore(id, at)));
    // One courier walks one bazaar; a supermarket is a separate trip however close it is.
    if (stores.some((store) => !STALL_TYPES.includes(store.type))) {
      throw new ConflictError('Only bazaar stalls can share one delivery');
    }
    const [first, ...rest] = stores as [OpenStore, ...OpenStore[]];
    for (const store of rest) {
      if (haversineMeters(first, store) > SAME_BAZAAR_METERS) {
        throw new ConflictError('These stalls are not in one bazaar');
      }
    }
  }

  /**
   * What checkout shows before anything is committed: the same pricing path as
   * `create`, minus the store-open check (a quote at 05:50 for a 06:00 slot is
   * fine) and minus the writes. Undeliverable comes back as a reason, not an
   * error, because the screen has to explain it, not crash on it.
   */
  async quote(input: QuoteOrderInput): Promise<OrderQuote> {
    const customerId = this.callerCustomerId();
    await this.assertMayOrder(customerId);

    const store = await this.stores.get(input.storeId);
    if (store.lat === null || store.lng === null) {
      return unquotable('Store has no map location', zero(DEFAULT_CURRENCY));
    }

    let to: { lat: number; lng: number } | null = input.point ?? null;
    let cityId: string | undefined = store.cityId;
    if (input.addressId !== undefined) {
      const address = await this.addresses.getFrozen(input.addressId, customerId);
      to =
        address.lat === null || address.lng === null
          ? null
          : { lat: address.lat, lng: address.lng };
      cityId = address.cityId;
    }
    if (to === null) return unquotable('Address has no map location', zero(DEFAULT_CURRENCY));

    const items = await this.priceItems({ storeId: input.storeId, items: input.items }, customerId);
    if (items.length === 0) return unquotable('Nothing to order', zero(DEFAULT_CURRENCY));

    const currency = items[0]!.total.currency;
    const subtotal = sumMoney(
      items.map((item) => item.total),
      currency,
    );
    const coupon =
      input.couponCode === undefined
        ? null
        : await this.promotions.evaluate(input.couponCode, input.storeId, subtotal, customerId);

    const plus = await this.isPlus(customerId);
    // The slot the customer picked, or this minute for «as soon as possible».
    const openAt = input.scheduledFor === undefined ? new Date() : new Date(input.scheduledFor);
    const quote = await this.priceTrip({
      from: { lat: Number(store.lat), lng: Number(store.lng) },
      to,
      cityId,
      // Surge at the window, as create charges it.
      at: input.scheduledFor !== undefined ? openAt : undefined,
      store,
      items,
      subtotal,
      coupon,
      plus,
      group: input,
    });

    const started = input.scheduledFor !== undefined && openAt.getTime() <= Date.now();
    const open = this.stores.isOpen(store, openAt);
    return {
      deliverable: quote.deliverable && !started && open,
      reason: !quote.deliverable
        ? quote.reason
        : started
          ? WINDOW_STARTED
          : open
            ? null
            : 'Store is closed',
      distanceMeters: quote.distanceMeters,
      etaMinutes: this.etaMinutesFor(store, quote.distanceMeters),
      totals: quotedTotals(quote),
      minOrder: quote.minOrder,
      freeDeliveryThreshold: quote.freeDeliveryThreshold,
      heavy: quote.heavy,
      heavySurcharge: quote.heavySurcharge,
    };
  }

  /**
   * The one pricing call behind both checkout and creation, so an order is charged exactly as it
   * was quoted: the stall's own minimum and free-delivery threshold, the goods' weight for the car
   * surcharge, the coupon, and whatever makes delivery free (Plus, the coupon, a group's trip).
   */
  private priceTrip(trip: {
    from: LatLng;
    to: LatLng;
    cityId: string | undefined;
    at: Date | undefined;
    store: { minOrder: number | null; freeDeliveryThreshold: number | null };
    items: PricedItem[];
    subtotal: Money;
    coupon: AppliedCoupon | null;
    plus: boolean;
    group: Pick<QuoteOrderInput, 'groupFollower' | 'groupSubtotal'>;
  }): Promise<Quote> {
    const { store, coupon, group, subtotal } = trip;
    const currency = subtotal.currency;
    return this.pricing.quote({
      from: trip.from,
      to: trip.to,
      subtotal,
      ...(trip.cityId !== undefined ? { cityId: trip.cityId } : {}),
      ...(trip.at !== undefined ? { at: trip.at } : {}),
      weightGrams: trip.items.reduce(
        (sum, item) => sum + (item.weightGrams ?? 0) * Number(item.quantity),
        0,
      ),
      ...(store.minOrder !== null ? { minOrder: money(store.minOrder, currency) } : {}),
      ...(store.freeDeliveryThreshold !== null
        ? { freeDeliveryThreshold: money(store.freeDeliveryThreshold, currency) }
        : {}),
      ...(coupon !== null ? { discount: coupon.discount } : {}),
      ...(trip.plus || coupon?.freeDelivery === true || group.groupFollower === true
        ? { freeDelivery: true }
        : {}),
      ...(group.groupSubtotal !== undefined
        ? { thresholdSubtotal: money(group.groupSubtotal, currency) }
        : {}),
    });
  }

  private async priceItems(
    input: Pick<CreateOrderInput, 'storeId' | 'items'>,
    customerId: string,
  ): Promise<PricedItem[]> {
    const requested: OrderItemInput[] =
      input.items ?? (await this.cart.itemsFor(customerId, input.storeId));

    const products = await this.catalog.getPurchasable(
      input.storeId,
      requested.map((item) => item.productId),
    );
    // Торг: a price the stall agreed with this customer beats the list price.
    const agreed = await this.haggle.agreedPrices(
      customerId,
      requested.map((item) => item.productId),
    );

    return requested.map((requestedItem) => {
      const product = products.get(requestedItem.productId);
      if (product === undefined) {
        throw new AppError(
          ERROR_CODE.PRODUCT_UNAVAILABLE,
          409,
          `Product ${requestedItem.productId} is unavailable`,
        );
      }

      if (product.stock !== null && requestedItem.quantity > product.stock) {
        throw new AppError(
          ERROR_CODE.INSUFFICIENT_STOCK,
          409,
          `Only ${product.stock} left of ${product.slug}`,
        );
      }

      // A quantity tier prices the whole line («от 10 кг по 16 000»); a price agreed in haggling
      // stands where it is lower still. Weighing later keeps this per-unit price.
      const listOrTier = unitPriceFor(product.price, product.priceTiers, requestedItem.quantity);
      const haggled = agreed.get(product.id);
      const unitPrice = money(
        haggled === undefined ? listOrTier : Math.min(haggled, listOrTier),
        product.currency as Currency,
      );
      return {
        productId: product.id,
        name: product.name,
        unit: product.unit,
        quantity: requestedItem.quantity,
        unitPrice,
        total: multiply(unitPrice, requestedItem.quantity),
        comment: requestedItem.comment ?? null,
        weightGrams: product.weightGrams,
      };
    });
  }

  /**
   * The desk takes the order: it has called the stall (or knows the counter) and the goods will be
   * there. Or the autopilot does, for an order its rules pass (`automatic`).
   */
  async confirm(orderId: string, automatic = false): Promise<OrderWithRelations> {
    if (!automatic) await this.assertDeskOn(orderId, 'Orders are confirmed by the desk');
    const order = await this.changeStatus(
      orderId,
      ORDER_STATUS.CONFIRMED,
      automatic ? 'system' : 'staff',
    );

    await this.publish(
      createEvent(ORDER_EVENT.CONFIRMED, {
        ...orderRef(order),
        autoConfirmed: automatic,
        scheduledFor: order.scheduledFor === null ? null : order.scheduledFor.toISOString(),
        priority: await this.isPlus(order.customerId),
      }),
    );

    return order;
  }

  /**
   * Orders are run by the desk (operators, admins): confirming, declining and every override. So
   * holding `order:update` is never enough on its own — the caller must be the desk of this tenant,
   * asked once the order is known to exist (404 before 403, as for every order).
   */
  private async assertDeskOn(orderId: string, message: string): Promise<void> {
    await this.getOrThrow(orderId);
    this.assertDesk(message);
  }

  /**
   * The operator override behind `PATCH /orders/:id/status`: any legal move, the desk only — with
   * two that are more than a status. Confirming starts the courier search, so it goes through
   * `confirm` like the desk's own button. Delivered books the courier's payout, the cash they hold
   * and what was paid at the door, all of which hang off the trip: the desk marks it on the delivery
   * (`DeliveryService.completeByDesk`), never on the order alone.
   */
  async changeStatusAsStaff(
    orderId: string,
    to: OrderStatus,
    comment?: string,
  ): Promise<OrderWithRelations> {
    await this.assertDeskOn(orderId, 'Only the desk may move an order to any status');
    if (to === ORDER_STATUS.DELIVERED) {
      throw new ConflictError('Finish or fail the trip from the delivery, not from the order');
    }
    if (to === ORDER_STATUS.CONFIRMED) return this.confirm(orderId);
    return this.changeStatus(orderId, to, 'staff', comment);
  }

  /**
   * The single door every status change goes through. It checks the move is
   * legal, that this actor may make it, and that nobody changed the order in
   * between; then it writes the row and publishes.
   */
  async changeStatus(
    orderId: string,
    to: OrderStatus,
    actor: Actor,
    comment?: string,
    /** Move only from this status: a caller that decided on what it read says so. */
    only?: { from: OrderStatus },
  ): Promise<OrderWithRelations> {
    const order = await this.getOrThrow(orderId);
    const from = order.status;
    if (only !== undefined && from !== only.from) {
      throw new ConflictError(`The order is ${from}, no longer ${only.from}`);
    }

    // Before the transition table, so the 409 below never tells a stranger what state the order is in.
    if (actor === 'courier') this.assertCarriedByCaller(order);
    assertActorTransition(actor, from, to);

    const actorId = actor === 'system' ? null : (this.context().user?.id ?? null);
    const updated = await this.repository.applyStatus(orderId, from, to, actorId, comment ?? null);

    // Lost the race: another actor moved the order first. Re-read and let the
    // caller see the current state rather than reporting a false success.
    if (updated === null) {
      throw new ConflictError('Order status changed concurrently, retry');
    }

    orderStatusChanges.labels(from, to).inc();

    await this.publish(
      createEvent(ORDER_EVENT.STATUS_CHANGED, {
        ...orderRef(order),
        from,
        to,
        actorId,
        comment: comment ?? null,
      }),
    );

    return this.getOrThrow(orderId);
  }

  /**
   * A courier's verb on the order they carry, at the stall only. Anything from pickup on is not one
   * of them: it has to go through the delivery, which is where removed lines leave the bill and open
   * questions hold the bag before it leaves, the handover is checked, the payout is booked and the
   * cash the courier collected becomes the courier's debt. An order moved on alone would leave its
   * trip behind at the stall.
   */
  async courierAction(
    orderId: string,
    action: CourierAction,
    comment?: string,
  ): Promise<OrderWithRelations> {
    const to = COURIER_ACTION_STATUS[action];
    if (!AT_THE_STALL.includes(to)) {
      throw new ConflictError('Finish or fail the trip from the delivery, not from the order');
    }
    return this.changeStatus(orderId, to, 'courier', comment);
  }

  /**
   * The courier on the token must be the one the order is assigned to. A courier role alone is
   * every courier's, so on its own it would let any of them move or reprice any order.
   */
  private assertCarriedByCaller(order: OrderWithRelations): void {
    if (this.context().system === true) return;
    const courierId = this.currentUser().courierId;
    if (courierId === undefined || order.courierId === null || order.courierId !== courierId) {
      throw new ForbiddenError('This order is assigned to another courier');
    }
  }

  /**
   * Cancellation, from whichever side asked. A customer may only cancel until
   * the courier reaches the stall (`CUSTOMER_CANCELLABLE_STATUSES`); from there
   * the goods are being bought and paid for, so it goes through support and
   * becomes a refund decision.
   */
  async cancel(orderId: string, reason: string): Promise<OrderWithRelations> {
    const order = await this.getOrThrow(orderId);
    const standing = standingOn(this.currentUser(), order);

    // The permission says the role may cancel; the standing says this order is theirs to cancel —
    // its customer, or the desk (which also declines for a stall that cannot gather the goods).
    this.authorize(PERMISSION.ORDER_CANCEL);
    if (!standing.customer && !standing.staff) throw new ForbiddenError('Not your order');
    const actor: Actor = standing.customer ? 'customer' : 'staff';

    const updated = await this.changeStatus(orderId, ORDER_STATUS.CANCELLED, actor, reason);
    await this.publishCancelled(order, reason, actor === 'customer' ? 'customer' : 'staff');
    return updated;
  }

  /**
   * The platform says no: the desk did not answer in time and the tenant would rather decline than
   * keep the customer waiting. Same event as any cancel, so the customer is told and any money held
   * goes back by itself. Only a still-waiting order: one the desk confirmed in the last second is
   * theirs (the system may otherwise cancel from almost any status).
   */
  async cancelBySystem(orderId: string, reason: string): Promise<OrderWithRelations> {
    this.assertSystem('Only the platform cancels so');
    const order = await this.getOrThrow(orderId);
    const updated = await this.changeStatus(orderId, ORDER_STATUS.CANCELLED, 'system', reason, {
      from: ORDER_STATUS.PENDING,
    });
    await this.publishCancelled(order, reason, 'system');
    return updated;
  }

  /** Told the same way whoever cancelled: the customer hears of it, and held money comes back. */
  private async publishCancelled(
    order: OrderWithRelations,
    reason: string,
    cancelledBy: OrderEventPayloads['order.cancelled']['cancelledBy'],
  ): Promise<void> {
    await this.publish(
      createEvent(ORDER_EVENT.CANCELLED, {
        ...orderRef(order),
        reason,
        cancelledBy,
        // Anything already paid online has to come back.
        refundable: order.paymentStatus === 'CAPTURED' || order.paymentStatus === 'AUTHORIZED',
      }),
    );
  }

  /**
   * What was actually bought. Weighed goods: 2 kg of tomatoes is never exactly 2 kg. And the stall
   * may not have something — six flatbreads ordered and four left, or no dill at all: that line is
   * bought short or not at all (0) and leaves the bill, rather than the whole order failing over it.
   * The order is repriced before handover, so the customer pays for what they receive; money
   * already taken above the new total goes back by itself (the guarantee handler).
   *
   * It changes what the customer owes, so it is the courier carrying this order, at the stall, on
   * lines of this order, with numbers a scale or a count could show — and something must be left
   * to deliver: an empty bag is a failed order (`POST /delivery/:id/fail`), not a repriced one.
   * Lines the customer (or the clock) took out are written off with any report, even an empty one:
   * that is how pickup makes sure none of them leaves the stall on the bill.
   */
  async reprice(orderId: string, actuals: ActualQuantity[]): Promise<OrderWithRelations> {
    const carried = await this.getOrThrow(orderId);
    this.assertCarriedByCaller(carried);
    if (!WEIGHING_STATUSES.includes(carried.status)) {
      throw new ConflictError(
        'The bill can only change while the courier is buying at the stall',
        ERROR_CODE.WEIGHING_CLOSED,
      );
    }
    // Questions the clock should have answered by now are answered first, then read back with the
    // order: the answers below are what stands.
    await this.settleOverdueAsks(orderId);
    const order = await this.getOrThrow(orderId);

    // Ids are matched against this order's own lines, never against the table: an id from another
    // order is simply not a line here.
    const lines = new Map(order.items.map((item) => [item.id, item]));
    if (new Set(actuals.map((actual) => actual.orderItemId)).size !== actuals.length) {
      throw new ConflictError('Each item may be weighed once');
    }
    // The report's own mistakes. The rest — the customer's answers, the money, the limit, something
    // left to deliver — is the order's state, checked on the row the write locks (the repository).
    for (const actual of actuals) {
      const item = lines.get(actual.orderItemId);
      if (item === undefined) throw new ConflictError('Only items of this order can be repriced');
      if (!isBuyableQuantity(item.unit, Number(item.quantity), actual.actualQuantity)) {
        throw new ConflictError(
          'The quantity is out of range for the ordered one',
          ERROR_CODE.QUANTITY_OUT_OF_RANGE,
        );
      }
      if (actual.photoUrl !== undefined && !this.isWeighingPhoto(actual.photoUrl)) {
        throw new ConflictError(
          'The scale photo must be one uploaded through the app',
          ERROR_CODE.PHOTO_NOT_UPLOADED,
        );
      }
    }
    // Read before the write: what is news is measured against what the customer last saw.
    const missing = newlyMissing(order.items, actuals);
    const replaced = replacedLineIds(order.substitutionAsks);
    const photos = freshScalePhotos(order.items, actuals, replaced);
    const replacedProducts = replacedGoods(order.items, actuals, replaced);

    const { previousTotal, total } = await runInTransaction(this.prisma, (tx) =>
      this.repository.applyActualQuantities(orderId, actuals, tx, {
        courierId: order.courierId as string,
        statuses: WEIGHING_STATUSES,
      }),
    ).catch((error: unknown) => {
      if (error instanceof AppError && error.code === ERROR_CODE.BILL_LIMIT) {
        billLimitRejections.inc();
      }
      throw error;
    });
    // An empty report only writes off what the customer took out: news only if that moved the bill.
    if (actuals.length === 0 && total === previousTotal) return this.getOrThrow(orderId);

    await this.publish(
      createEvent(ORDER_EVENT.REPRICED, {
        ...orderRef(order),
        previousTotal,
        total,
        currency: order.currency,
        missing,
        replaced: replacedProducts,
        photos,
      }),
    );

    return this.getOrThrow(orderId);
  }

  // ------------------------------------------------------------------ chat

  /**
   * The thread is the customer's, the courier's carrying the order and the desk's.
   */
  private async chatParty(
    orderId: string,
  ): Promise<{ order: OrderWithRelations; role: 'CUSTOMER' | 'COURIER' | 'STAFF' }> {
    const order = await this.get(orderId);
    const user = this.currentUser();
    const standing = standingOn(user, order);
    if (standing.customer) return { order, role: 'CUSTOMER' };
    if (user.courierId !== undefined && user.courierId === order.courierId) {
      return { order, role: 'COURIER' };
    }
    if (standing.staff) return { order, role: 'STAFF' };
    throw new ForbiddenError('The chat is between the customer, the courier and the desk');
  }

  /** The newest 200, oldest first: a long thread must not hide what was said last. */
  async listMessages(orderId: string): Promise<ChatMessage[]> {
    const { order } = await this.chatParty(orderId);
    const latest = await this.prisma.chatMessage.findMany({
      where: { orderId, tenantId: order.tenantId },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return latest.reverse();
  }

  async postMessage(orderId: string, text: string): Promise<ChatMessage> {
    const { order, role: senderRole } = await this.chatParty(orderId);
    const user = this.currentUser();
    if (isTerminal(order.status)) throw new ConflictError('The order is closed');
    const message = await this.prisma.chatMessage.create({
      data: { tenantId: order.tenantId, orderId, senderUserId: user.id, senderRole, text },
    });
    await this.publish(
      createEvent(ORDER_EVENT.MESSAGE, {
        ...orderRef(order),
        courierId: order.courierId,
        message: {
          id: message.id,
          orderId,
          senderUserId: message.senderUserId,
          senderRole,
          text: message.text,
          createdAt: message.createdAt.toISOString(),
        },
      }),
    );
    return message;
  }

  /** Bazar Plus is active: delivery is free and the courier search starts wider. */
  private async isPlus(customerId: string): Promise<boolean> {
    const row = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: { plusUntil: true },
    });
    return row?.plusUntil !== null && row?.plusUntil !== undefined && row.plusUntil > new Date();
  }

  /** A customer ordering for themselves: `order:create`, and a customer profile to order as. */
  private customerPlacingOrder(): string {
    this.authorize(PERMISSION.ORDER_CREATE);
    return this.callerCustomerId();
  }

  /**
   * Whose order this is. A job placing a subscription's order names the customer; a request orders
   * as itself and as nobody else, whatever the caller passes in.
   */
  private orderingCustomerId(asCustomerId?: string): string {
    if (asCustomerId === undefined) return this.customerPlacingOrder();
    if (this.context().system === true) return asCustomerId;
    if (asCustomerId === this.customerPlacingOrder()) return asCustomerId;
    throw new ForbiddenError('Orders are placed as yourself');
  }

  /** The desk blocks a customer on the Customer row; the token they hold does not know. */
  private async assertMayOrder(customerId: string): Promise<void> {
    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, tenantId: this.tenantId() },
      select: { blockedAt: true },
    });
    if (customer === null) throw new ForbiddenError('Customer profile required');
    if (customer.blockedAt !== null) {
      throw new AppError(ERROR_CODE.ACCOUNT_BLOCKED, 403, 'This account cannot place orders');
    }
  }

  /**
   * B2B credit: an INVOICE order needs an operator-approved company, and the
   * open invoices plus this one must fit the limit. Returns the due date.
   */
  private async invoiceDueAt(method: PaymentMethod, customerId: string): Promise<Date | null> {
    if (method !== PAYMENT_METHOD.INVOICE) return null;
    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: { businessApprovedAt: true, creditDays: true, creditLimit: true },
    });
    if (customer?.businessApprovedAt == null || customer.creditLimit <= 0) {
      throw new AppError(ERROR_CODE.CREDIT_LIMIT, 422, 'Invoice payment is not enabled');
    }
    return new Date(Date.now() + customer.creditDays * 86_400_000);
  }

  private async assertCredit(customerId: string, total: number): Promise<void> {
    const [customer, open] = await Promise.all([
      this.prisma.customer.findUnique({ where: { id: customerId }, select: { creditLimit: true } }),
      this.repository.unpaidInvoiceTotal(customerId),
    ]);
    if (open + total > (customer?.creditLimit ?? 0)) {
      throw new AppError(ERROR_CODE.CREDIT_LIMIT, 422, 'Credit limit exceeded');
    }
  }

  /**
   * The wallet is charged when the goods leave the stall, for what the scale says: it has to cover
   * the most the bill may come to, less what other BALANCE orders still at their stalls are already
   * promised. Short now means short at pickup, so the order is refused here, not failed there.
   */
  private async assertWalletCovers(customerId: string, limit: number): Promise<void> {
    const [balance, committed] = await Promise.all([
      this.walletBalanceOf(customerId),
      this.repository.balanceCommitted(customerId),
    ]);
    if (balance - committed < limit) {
      throw new AppError(
        ERROR_CODE.INSUFFICIENT_BALANCE,
        422,
        'The balance does not cover the bill limit',
      );
    }
  }

  /** An operator saw the bank transfer: the invoice is paid. */
  async markInvoicePaid(orderId: string): Promise<OrderWithRelations> {
    this.authorize(PERMISSION.ORDER_UPDATE);
    const order = await this.get(orderId);
    // `order:update` alone is not the desk's: only staff mark an invoice paid.
    this.assertDesk('Only the desk marks an invoice paid');
    if (order.paymentMethod !== PAYMENT_METHOD.INVOICE) {
      throw new ConflictError('Only invoice orders are marked paid by hand');
    }
    // A cancelled or failed order is owed by nobody (a transfer for it is the desk's to send back),
    // and an invoice paid once is not paid again, even when some or all of it went back since.
    if (!isOpenInvoice(order)) {
      throw new ConflictError('This invoice is not open: the order was called off or is paid');
    }
    return order;
  }

  /** Straight-line ride time at scooter speed plus the store's own preparation. */
  private etaMinutesFor(store: { preparationMinutes: number }, distanceMeters: number): number {
    const rideMinutes = ((distanceMeters / 1000) * 1.3) / (VEHICLE_AVG_SPEED_KMH.SCOOTER / 60);
    return Math.ceil(store.preparationMinutes + rideMinutes + 5);
  }

  async get(orderId: string): Promise<OrderWithRelations> {
    const order = await this.getOrThrow(orderId);
    this.authorize(PERMISSION.ORDER_READ, this.partiesOf(order));
    return order;
  }

  async getByNumber(number: string): Promise<OrderWithRelations> {
    const order = await this.repository.findByNumber(number);
    if (order === null) throw new NotFoundError('Order', number);
    this.authorize(PERMISSION.ORDER_READ, this.partiesOf(order));
    return order;
  }

  /** Who may see this order without staff rights: the customer and the courier carrying it. */
  private partiesOf(order: OrderWithRelations) {
    return {
      tenantId: order.tenantId,
      customerId: order.customerId,
      ...(order.courierId !== null ? { courierId: order.courierId } : {}),
    };
  }

  /**
   * Non-staff callers only ever see their own orders, whatever they asked for:
   * the filter is overwritten rather than validated.
   */
  async list(filters: OrderListFilters): Promise<PaginatedResult<OrderWithRelations>> {
    const user = this.currentUser();
    this.authorize(PERMISSION.ORDER_READ);

    const scoped: OrderListFilters = { ...filters };
    if (!this.isDesk()) {
      // Everyone but the desk — the customer app included, even with a storeId — gets what their
      // own identity owns.
      if (user.customerId !== undefined) scoped.customerId = user.customerId;
      else if (user.courierId !== undefined) scoped.courierId = user.courierId;
      else throw new ForbiddenError('No orders visible to this account');
    }

    return this.repository.list(scoped);
  }

  /** Repeat order: same store, same items, priced fresh at today's rates. */
  async repeat(orderId: string, addressId?: string): Promise<OrderWithRelations> {
    const previous = await this.get(orderId);
    // The desk and the courier that carried it may read the order, not reorder it:
    // a repeat is the customer's own basket again, at their own door.
    if (!standingOn(this.currentUser(), previous).customer) {
      throw new ForbiddenError('Only the customer repeats an order');
    }

    return this.create({
      storeId: previous.storeId,
      addressId: addressId ?? (await this.addresses.defaultFor(previous.customerId)),
      paymentMethod: previous.paymentMethod,
      // The bill limit they chose then («Не дороже» stays «Не дороже»); the default for an order
      // placed before the choice was kept.
      ...(isOverrunPercent(previous.overrunPercent)
        ? { overrunPercent: previous.overrunPercent }
        : {}),
      items: previous.items
        .filter((item) => item.productId !== null)
        .map((item) => ({
          productId: item.productId as string,
          quantity: Number(item.quantity),
          comment: item.comment ?? undefined,
        })),
    });
  }

  async setEta(orderId: string, etaAt: Date | null): Promise<void> {
    await this.repository.setEta(orderId, etaAt);
  }

  /**
   * Follows the payment; called from the payment event handlers, and by a capture inside its own
   * transaction (`tx`), so money taken and an order marked paid are one write.
   */
  async setPaymentStatus(
    orderId: string,
    status: PaymentStatus,
    tx?: PrismaTransaction,
  ): Promise<void> {
    await this.repository.setPaymentStatus(orderId, status, tx);
  }

  async assignCourier(orderId: string, courierId: string): Promise<void> {
    await this.repository.assignCourier(orderId, courierId);
  }

  async releaseCourier(orderId: string): Promise<void> {
    await this.repository.releaseCourier(orderId);
  }

  private async getOrThrow(orderId: string): Promise<OrderWithRelations> {
    const order = await this.repository.findById(orderId);
    if (order === null) throw new NotFoundError('Order', orderId);
    return order;
  }

  /** Totals as Money, for callers that do arithmetic on them. */
  totalsOf(order: OrderWithRelations): OrderTotals {
    const currency = order.currency as Currency;
    return {
      subtotal: money(order.subtotal, currency),
      deliveryFee: money(order.deliveryFee, currency),
      serviceFee: money(order.serviceFee, currency),
      discount: money(order.discount, currency),
      total: money(order.total, currency),
    };
  }

  isFinished(status: OrderStatus): boolean {
    return isTerminal(status);
  }

  /**
   * Total weight, used to filter couriers by vehicle capacity.
   *
   * ponytail: 1 kg per KG/G unit and 500 g per piece, because OrderItem does
   * not snapshot the product weight. Good enough to keep a 20 kg sack off a
   * bicycle; copy weightGrams onto OrderItem if capacity ever has to be exact.
   */
  weightOf(order: OrderWithRelations): number {
    return order.items.reduce((grams, item) => {
      const quantity = Number(item.quantity);
      const perUnit = item.unit === 'KG' ? 1000 : item.unit === 'G' ? 1 : 500;
      return grams + quantity * perUnit;
    }, 0);
  }

  zeroFor(currency: Currency): Money {
    return zero(currency);
  }

  sum(values: Money[], currency: Currency): Money {
    return values.reduce((acc, value) => add(acc, value), zero(currency));
  }
}

/** Local aliases so the service reads like the contract it implements. */
type OrderQuote = OrderQuoteDto;

/** What the customer is charged, as the pricing quoted it. */
const quotedTotals = (quote: Quote): OrderTotals => ({
  subtotal: quote.subtotal,
  deliveryFee: quote.deliveryFee,
  serviceFee: quote.serviceFee,
  discount: quote.discount,
  total: quote.total,
});

/** Stores a customer walks between with one courier: the rows of a bazaar. */
const STALL_TYPES: readonly string[] = [STORE_TYPE.BAZAAR_STALL, STORE_TYPE.ENTREPRENEUR];

/** Where a courier's own verb may move an order: up to the counter, never past it (`courierAction`). */
const AT_THE_STALL: readonly OrderStatus[] = [
  ORDER_STATUS.COURIER_ARRIVED_PICKUP,
  ORDER_STATUS.PICKING_UP,
];
type QuoteOrderInput = Omit<QuoteOrderDto, 'items'> & {
  items?: CreateOrderInput['items'];
  groupFollower?: boolean | undefined;
  groupSubtotal?: number | undefined;
};
type GroupEntry = { storeId: string; items: OrderItemInput[] };
type CreateGroupInput = Omit<
  CreateOrderInput,
  'storeId' | 'items' | 'groupId' | 'groupFollower'
> & {
  stores: GroupEntry[];
};
type QuoteGroupInput = Omit<QuoteOrderInput, 'storeId' | 'items' | 'groupFollower'> & {
  stores: GroupEntry[];
};

/** The refusal for a delivery window that is already under way (the clients translate it). */
const WINDOW_STARTED = 'The delivery window has already started';

function unquotable(reason: string, none: Money): OrderQuote {
  return {
    deliverable: false,
    reason,
    distanceMeters: 0,
    etaMinutes: 0,
    totals: { subtotal: none, deliveryFee: none, serviceFee: none, discount: none, total: none },
    minOrder: none,
    freeDeliveryThreshold: null,
    heavy: false,
    heavySurcharge: none,
  };
}
