/**
 * A confirmed order always gets its trip, so the desk has something to assign, release and finish;
 * only the automatic search is the tenant's switch. A cross-bazaar follower rides along with its
 * leader while the leader is still at (or on the way to) its stall, and is left a trip and a
 * search of its own when the leader is cancelled or fails.
 */
import { ORDER_STATUS, type OrderStatus } from '@bazar/constants';
import { describe, expect, it } from 'vitest';
import { runWithContext } from '../../src/common/tenant/tenant-context.js';
import { InProcessEventBus, createEvent } from '../../src/events/event-bus.js';
import { registerCourierSearchHandlers } from '../../src/events/handlers/order-courier-search.handler.js';
import { DELIVERY_EVENT } from '../../src/modules/delivery/domain/delivery.events.js';
import { ORDER_EVENT } from '../../src/modules/orders/domain/order.events.js';
import { platform, silentLogger } from '../support/index.js';

interface Order {
  id: string;
  status: OrderStatus;
  groupId: string | null;
  courierId: string | null;
  scheduledFor: Date | null;
}

const order = (id: string, over: Partial<Order> = {}): Order => ({
  id,
  status: ORDER_STATUS.CONFIRMED,
  groupId: null,
  courierId: null,
  scheduledFor: null,
  ...over,
});

function handlers(orders: Order[], autoAssign = true) {
  const events = new InProcessEventBus(silentLogger);
  const log: string[] = [];
  const jobs: { orderId: string; jobId: string }[] = [];
  registerCourierSearchHandlers(events, {
    queue: {
      async enqueue(
        _q: string,
        _n: string,
        payload: { orderId: string },
        options: { jobId: string },
      ) {
        jobs.push({ orderId: payload.orderId, jobId: options.jobId });
      },
    } as never,
    autoAssign: async () => autoAssign,
    orders: {
      async get(id: string) {
        return orders.find((each) => each.id === id)!;
      },
      async group(groupId: string) {
        return orders.filter((each) => each.groupId === groupId);
      },
    } as never,
    delivery: {
      async createForOrder(id: string) {
        log.push(`open:${id}`);
      },
      async openAlone(id: string) {
        log.push(`alone:${id}`);
      },
      async assignSibling(id: string, courierId: string) {
        log.push(`join:${id}:${courierId}`);
      },
    } as never,
  });
  const ref = (id: string) => ({
    orderId: id,
    number: `BZ-${id}`,
    customerId: 'cust-1',
    storeId: 'st1',
    cityId: 'city',
  });
  const confirm = (id: string) =>
    runWithContext(platform(), () =>
      events.publish(
        createEvent(ORDER_EVENT.CONFIRMED, {
          ...ref(id),
          autoConfirmed: false,
          scheduledFor: null,
          priority: false,
        }),
      ),
    );
  const close = (id: string, to: OrderStatus) =>
    runWithContext(platform(), () =>
      events.publish(
        createEvent(ORDER_EVENT.STATUS_CHANGED, {
          ...ref(id),
          from: ORDER_STATUS.SEARCHING_COURIER,
          to,
          actorId: null,
          comment: null,
        }),
      ),
    );
  const release = (id: string) =>
    runWithContext(platform(), () =>
      events.publish(
        createEvent(DELIVERY_EVENT.COURIER_RELEASED, {
          deliveryId: `d-${id}`,
          orderId: id,
          customerId: 'cust-1',
          courierId: 'courier-1',
          reason: 'Пропал',
        }),
      ),
    );
  return { log, jobs, confirm, close, release };
}

describe('confirming an order', () => {
  it('opens its trip and starts the search', async () => {
    const { log, jobs, confirm } = handlers([order('o1')]);
    await confirm('o1');
    expect(log).toEqual(['open:o1']);
    expect(jobs).toEqual([{ orderId: 'o1', jobId: 'find-courier:o1' }]);
  });

  it('opens the trip where the desk dispatches by hand, and starts no search', async () => {
    const { log, jobs, confirm } = handlers([order('o1')], false);
    await confirm('o1');
    expect(log).toEqual(['open:o1']);
    expect(jobs).toEqual([]);
  });
});

describe('a cross-bazaar follower', () => {
  it('takes the leader’s courier, or waits for one, while the leader has not left its stall', async () => {
    for (const status of [ORDER_STATUS.COURIER_ASSIGNED, ORDER_STATUS.PICKING_UP]) {
      const { log, jobs, confirm } = handlers([
        order('leader', { groupId: 'g1', status, courierId: 'courier-1' }),
        order('follower', { groupId: 'g1' }),
      ]);
      await confirm('follower');
      expect(log).toEqual(['open:follower', 'join:follower:courier-1']);
      expect(jobs).toEqual([]);
    }

    const waiting = handlers([
      order('leader', { groupId: 'g1', status: ORDER_STATUS.SEARCHING_COURIER }),
      order('follower', { groupId: 'g1' }),
    ]);
    await waiting.confirm('follower');
    expect(waiting.log).toEqual(['open:follower']);
    expect(waiting.jobs).toEqual([]);
  });

  it('searches alone once the leader’s goods are on the way to the door, or the leader is closed', async () => {
    for (const status of [
      ORDER_STATUS.PICKED_UP,
      ORDER_STATUS.IN_DELIVERY,
      ORDER_STATUS.CANCELLED,
    ]) {
      const { log, jobs, confirm } = handlers([
        order('leader', { groupId: 'g1', status, courierId: 'courier-1' }),
        order('follower', { groupId: 'g1' }),
      ]);
      await confirm('follower');
      expect(log).toEqual(['open:follower']);
      expect(jobs).toEqual([{ orderId: 'follower', jobId: 'find-courier:follower' }]);
    }
  });
});

describe('a leader that is cancelled or fails', () => {
  const group = () => [
    order('leader', { groupId: 'g1', status: ORDER_STATUS.CANCELLED }),
    order('waiting', { groupId: 'g1', status: ORDER_STATUS.SEARCHING_COURIER }),
    order('confirmed', { groupId: 'g1' }),
    order('carried', { groupId: 'g1', status: ORDER_STATUS.COURIER_ASSIGNED, courierId: 'c9' }),
    order('unconfirmed', { groupId: 'g1', status: ORDER_STATUS.PENDING }),
  ];

  it('leaves each follower still waiting for its courier a trip and a search of its own', async () => {
    for (const to of [ORDER_STATUS.CANCELLED, ORDER_STATUS.FAILED]) {
      const { log, jobs, close } = handlers(group());
      await close('leader', to);
      expect(log).toEqual(['alone:waiting', 'alone:confirmed']);
      expect(jobs.map((job) => job.orderId)).toEqual(['waiting', 'confirmed']);
      // A run of its own, apart from any search queued under the order's first id.
      expect(jobs[0]?.jobId).toMatch(/^find-courier:waiting:.+/);
    }
  });

  it('opens the trips but starts no search where the desk dispatches by hand', async () => {
    const { log, jobs, close } = handlers(group(), false);
    await close('leader', ORDER_STATUS.CANCELLED);
    expect(log).toEqual(['alone:waiting', 'alone:confirmed']);
    expect(jobs).toEqual([]);
  });

  it('is only the leader’s: a follower closing, or an order outside a group, changes nothing', async () => {
    const followerGone = handlers(group());
    await followerGone.close('confirmed', ORDER_STATUS.CANCELLED);
    expect(followerGone.log).toEqual([]);

    const single = handlers([order('o1', { status: ORDER_STATUS.CANCELLED })]);
    await single.close('o1', ORDER_STATUS.CANCELLED);
    expect(single.log).toEqual([]);
    expect(single.jobs).toEqual([]);
  });
});

describe('a courier released from an order', () => {
  it('starts a new search, but only where the platform dispatches', async () => {
    const auto = handlers([order('o1')]);
    await auto.release('o1');
    expect(auto.jobs).toEqual([
      { orderId: 'o1', jobId: expect.stringMatching(/^find-courier:o1:/) },
    ]);

    const byHand = handlers([order('o1')], false);
    await byHand.release('o1');
    expect(byHand.jobs).toEqual([]);
  });
});
