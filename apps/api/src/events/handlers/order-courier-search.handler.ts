/**
 * OrderConfirmed → the order's trip, and the find-courier job where the platform dispatches.
 */
import { ORDER_STATUS, SEARCH_RADIUS, type OrderStatus } from '@bazar/constants';
import { runWithContext } from '../../common/tenant/tenant-context.js';
import { systemContext } from '../../common/types/request-context.js';
import type { JobQueue } from '../../infrastructure/redis/queue.js';
import { JOB, QUEUE, type FindCourierJob } from '../../jobs/queues.js';
import { DELIVERY_EVENT } from '../../modules/delivery/domain/delivery.events.js';
import { leaderToJoin } from '../../modules/delivery/domain/group-trip.js';
import type { DeliveryService } from '../../modules/delivery/service/delivery.service.js';
import { ORDER_EVENT } from '../../modules/orders/domain/order.events.js';
import type { OrdersService } from '../../modules/orders/service/orders.service.js';
import type { EventBus } from '../event-bus.js';

/** How long before a delivery window the search starts. */
const SLOT_LEAD_MINUTES = 45;

/** A follower still waiting for a courier: confirmed, not yet anyone's. */
const AWAITING_COURIER: readonly OrderStatus[] = [
  ORDER_STATUS.CONFIRMED,
  ORDER_STATUS.SEARCHING_COURIER,
];

/** A leader in these takes nobody along any more. */
const LEADER_GONE: readonly OrderStatus[] = [ORDER_STATUS.CANCELLED, ORDER_STATUS.FAILED];

export interface CourierSearchDeps {
  queue: JobQueue;
  /** Off for tenants that dispatch by hand from the operator panel. */
  autoAssign: (tenantId: string) => Promise<boolean>;
  orders: OrdersService;
  delivery: DeliveryService;
}

/** What a search needs to know about its order, whichever event starts it. */
interface SearchStart {
  tenantId: string;
  orderId: string;
  /** Delivery window start, when the customer chose one: the search waits for it. */
  scheduledFor: string | null;
  /** Bazar Plus: the first round goes out wider. */
  priority: boolean;
  /** A run other than the order's first (its retries get ids of their own). */
  run?: string;
}

/**
 * Confirming an order opens its trip and starts the hunt for a courier. The trip is opened whoever
 * dispatches: where the desk assigns couriers by hand, the delivery is what its assign, release and
 * complete buttons act on, and no search job would ever open it. The search is a job rather than a
 * direct call because it takes minutes, widens its radius and retries, none of which belongs
 * inside the HTTP request that confirmed the order — and it is the one step the tenant's
 * auto-assign switch turns off.
 */
export function registerCourierSearchHandlers(events: EventBus, deps: CourierSearchDeps): void {
  const search = async (start: SearchStart): Promise<void> => {
    const payload: FindCourierJob = {
      tenantId: start.tenantId,
      orderId: start.orderId,
      // Plus: skip the first narrow round, so twice the couriers hear about it at once.
      radiusMeters: SEARCH_RADIUS.COURIER_INITIAL_METERS * (start.priority ? 2 : 1),
      attempt: 1,
      ...(start.run !== undefined ? { run: start.run } : {}),
    };

    // A slot order waits: the courier should reach the stall shortly before
    // the window opens, not the moment the desk confirmed it the night before.
    const startAt =
      start.scheduledFor === null
        ? 0
        : Date.parse(start.scheduledFor) - SLOT_LEAD_MINUTES * 60_000 - Date.now();

    await deps.queue.enqueue(QUEUE.DELIVERY, JOB.FIND_COURIER, payload, {
      // One search per order (and run), however many times the event is replayed.
      jobId:
        start.run === undefined
          ? `find-courier:${start.orderId}`
          : `find-courier:${start.orderId}:${start.run}`,
      ...(startAt > 0 ? { delayMs: startAt } : {}),
    });
  };

  events.on(ORDER_EVENT.CONFIRMED, async (event) => {
    const { orderId } = event.payload;
    // Cross-bazaar: only the group's first order searches; the others take its courier — now if it
    // already has one, otherwise the moment it is assigned. A leader that is closed, or whose
    // courier already left its stall, leaves the follower to search alone.
    const joined = await runWithContext(
      systemContext(event.tenantId, `confirm:${event.id}`, 'uz'),
      async () => {
        await deps.delivery.createForOrder(orderId);
        const order = await deps.orders.get(orderId);
        if (order.groupId === null) return false;
        const leader = leaderToJoin(order.id, await deps.orders.group(order.groupId));
        if (leader === null) return false;
        if (leader.courierId !== null)
          await deps.delivery.assignSibling(order.id, leader.courierId);
        return true;
      },
    );
    if (joined || !(await deps.autoAssign(event.tenantId))) return;

    await search({
      tenantId: event.tenantId,
      orderId,
      scheduledFor: event.payload.scheduledFor,
      priority: event.payload.priority,
    });
  });

  // Cross-bazaar: a leader that is cancelled or fails takes nobody along. Every follower still
  // waiting for the leader's courier would wait for good: each gets a trip of its own, paid as one,
  // and its own search where the platform dispatches (where the desk does, the trip is on its
  // board). A follower already on a courier stays with that courier.
  events.on(ORDER_EVENT.STATUS_CHANGED, async (event) => {
    const { orderId, to } = event.payload;
    if (!LEADER_GONE.includes(to)) return;
    const alone = await runWithContext(
      systemContext(event.tenantId, `group-alone:${event.id}`, 'uz'),
      async () => {
        const order = await deps.orders.get(orderId);
        if (order.groupId === null) return [];
        const group = await deps.orders.group(order.groupId);
        if (group[0]?.id !== orderId) return [];
        const waiting = group.filter(
          (follower) =>
            follower.id !== orderId &&
            follower.courierId === null &&
            AWAITING_COURIER.includes(follower.status),
        );
        for (const follower of waiting) await deps.delivery.openAlone(follower.id);
        return waiting;
      },
    );
    if (alone.length === 0 || !(await deps.autoAssign(event.tenantId))) return;

    for (const follower of alone) {
      await search({
        tenantId: event.tenantId,
        orderId: follower.id,
        scheduledFor: follower.scheduledFor === null ? null : follower.scheduledFor.toISOString(),
        // Plus is not known here; the first round is the ordinary one.
        priority: false,
        // Its own run: the follower may have had a search queued under the order's first id.
        run: event.id,
      });
    }
  });

  // A courier who abandons the job puts the order back on the market, starting
  // again from the initial radius: the pickup point has not moved, but the
  // couriers around it have. Where the desk dispatches by hand, the desk picks the next one.
  events.on(DELIVERY_EVENT.COURIER_RELEASED, async (event) => {
    if (!(await deps.autoAssign(event.tenantId))) return;
    const payload: FindCourierJob = {
      tenantId: event.tenantId,
      orderId: event.payload.orderId,
      radiusMeters: SEARCH_RADIUS.COURIER_INITIAL_METERS,
      attempt: 1,
      // Its own run: its retries must not collide with the retries of the search before it.
      run: event.id,
    };

    await deps.queue.enqueue(QUEUE.DELIVERY, JOB.FIND_COURIER, payload, {
      jobId: `find-courier:${event.payload.orderId}:${event.id}`,
    });
  });
}
