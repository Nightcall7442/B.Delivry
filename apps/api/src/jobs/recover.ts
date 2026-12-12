/**
 * Start-up recovery for courier searches that never began.
 */
import { SEARCH_RADIUS, type OrderStatus } from '@bazar/constants';
import type { Container } from '../app/container.js';
import { runWithContext } from '../common/tenant/tenant-context.js';
import { systemContext } from '../common/types/request-context.js';
import { canJoinLeader } from '../modules/delivery/domain/group-trip.js';
import { JOB, QUEUE, type FindCourierJob } from './queues.js';

/** An order confirmed longer ago than this is the desk's to look at, not ours to revive. */
const RECENT_HOURS = 3;
/** The courier reaches the stall this long before a slot window opens (as the confirm handler does). */
const SLOT_LEAD_MINUTES = 45;

/**
 * The confirm opens the delivery and queues the courier search. If that never happened (the queue
 * had no runner, an id was refused, the process went down in between) or the job was lost with a
 * restart, the order sits in CONFIRMED with no delivery, or with one no search ever touched
 * (PENDING): no courier hears of it, and without a delivery the desk has no button to move it.
 * For such recent orders the delivery is opened, and the search queued again where the tenant
 * dispatches automatically; the job id is the confirm handler's own, so an order that already has
 * its job in the queue is not searched twice. Returns how many searches were queued.
 */
export async function requeueStalledSearches(container: Container): Promise<number> {
  const now = Date.now();
  const candidates = await container.prisma.order.findMany({
    where: {
      status: 'CONFIRMED',
      AND: [
        {
          OR: [
            { confirmedAt: { gte: new Date(now - RECENT_HOURS * 3600_000) } },
            // A slot confirmed the evening before waits for its window, not for a recent confirm.
            { scheduledFor: { gte: new Date(now) } },
          ],
        },
        { OR: [{ delivery: null }, { delivery: { is: { status: 'PENDING', courierId: null } } }] },
      ],
    },
    select: { id: true, tenantId: true, scheduledFor: true, groupId: true },
  });

  const queued: string[] = [];
  const switches = new Map<string, boolean>();
  for (const order of candidates) {
    try {
      const context = systemContext(order.tenantId, `recover:${order.id}`, 'uz');
      await runWithContext(context, () => container.services.delivery.createForOrder(order.id));
      if (await ridesAlong(container, order)) continue;
      if (!switches.has(order.tenantId)) {
        switches.set(order.tenantId, await container.services.admin.autoAssign(order.tenantId));
      }
      if (switches.get(order.tenantId) !== true) continue;
      await queueSearch(container, order, now);
      queued.push(order.id);
    } catch (error) {
      container.logger.error({ err: error, orderId: order.id }, 'stalled order not recovered');
    }
  }

  if (queued.length > 0) {
    container.logger.warn(
      { orders: queued },
      'courier search re-queued for confirmed orders that had none',
    );
  }
  return queued.length;
}

/**
 * A follower of a cross-bazaar trip joins its leader's courier while the leader can still take it
 * along; it never searches on its own then (the confirm handler makes the same call).
 */
async function ridesAlong(
  container: Container,
  order: { id: string; groupId: string | null },
): Promise<boolean> {
  if (order.groupId === null) return false;
  const [leader] = await container.prisma.order.findMany({
    where: { groupId: order.groupId },
    orderBy: { placedAt: 'asc' },
    take: 1,
    select: { id: true, status: true },
  });
  return (
    leader !== undefined && leader.id !== order.id && canJoinLeader(leader.status as OrderStatus)
  );
}

async function queueSearch(
  container: Container,
  order: { id: string; tenantId: string; scheduledFor: Date | null },
  now: number,
): Promise<void> {
  const payload: FindCourierJob = {
    tenantId: order.tenantId,
    orderId: order.id,
    radiusMeters: SEARCH_RADIUS.COURIER_INITIAL_METERS,
    attempt: 1,
  };
  const startIn =
    order.scheduledFor === null
      ? 0
      : order.scheduledFor.getTime() - SLOT_LEAD_MINUTES * 60_000 - now;
  await container.queue.enqueue(QUEUE.DELIVERY, JOB.FIND_COURIER, payload, {
    jobId: `find-courier:${order.id}`,
    ...(startIn > 0 ? { delayMs: startIn } : {}),
  });
}
