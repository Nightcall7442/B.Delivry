/**
 * Cross-bazaar trips: a follower rides along with its leader only while the leader's courier has
 * not left its stall, and a follower that goes alone is paid as a trip of its own — its own fee is
 * nothing (the customer pays the trip once, on the leader), so the courier is paid as the leader's
 * trip was priced.
 */
import { ORDER_STATUS, type OrderStatus } from '@bazar/constants';
import { money } from '@bazar/payments';
import { describe, expect, it } from 'vitest';
import { runWithContext } from '../../src/common/tenant/tenant-context.js';
import { canJoinLeader, leaderToJoin } from '../../src/modules/delivery/domain/group-trip.js';
import { DeliveryService } from '../../src/modules/delivery/service/delivery.service.js';
import { platform, silentLogger } from '../support/index.js';

describe('who a follower rides along with', () => {
  const group = (status: OrderStatus) => [
    { id: 'leader', status },
    { id: 'follower', status: ORDER_STATUS.CONFIRMED },
  ];

  it('is the leader, until its courier leaves the stall', () => {
    for (const status of [
      ORDER_STATUS.CONFIRMED,
      ORDER_STATUS.SEARCHING_COURIER,
      ORDER_STATUS.COURIER_ASSIGNED,
      ORDER_STATUS.COURIER_ARRIVED_PICKUP,
      ORDER_STATUS.PICKING_UP,
    ]) {
      expect(leaderToJoin('follower', group(status))?.id).toBe('leader');
    }
    for (const status of [
      ORDER_STATUS.PICKED_UP,
      ORDER_STATUS.IN_DELIVERY,
      ORDER_STATUS.COURIER_ARRIVED,
      ORDER_STATUS.DELIVERED,
      ORDER_STATUS.CANCELLED,
      ORDER_STATUS.FAILED,
    ]) {
      expect(canJoinLeader(status)).toBe(false);
      expect(leaderToJoin('follower', group(status))).toBeNull();
    }
  });

  it('is nobody for the leader itself, or outside a group', () => {
    expect(leaderToJoin('leader', group(ORDER_STATUS.CONFIRMED))).toBeNull();
    expect(leaderToJoin('o1', [])).toBeNull();
  });
});

describe('the pay of a follower’s trip', () => {
  const leaderOrder = (status: OrderStatus) => ({
    id: 'leader',
    status,
    groupId: 'g1',
    courierFee: 0,
    deliveryFee: 20_000,
    currency: 'UZS',
  });
  const followerOrder = {
    id: 'follower',
    status: ORDER_STATUS.CONFIRMED,
    groupId: 'g1',
    courierFee: 0,
    deliveryFee: 0,
    currency: 'UZS',
    store: { lat: 41.3, lng: 69.2, standNumber: 'Т-1', address: 'Чорсу' },
    addressLat: 41.31,
    addressLng: 69.28,
    addressFormatted: 'ул. Навои, 1',
  };

  function service(leaderStatus: OrderStatus, existing: { payout: number } | null = null) {
    const created: { payout: number }[] = [];
    const setPayouts: number[] = [];
    const orders = [leaderOrder(leaderStatus), followerOrder];
    const svc = new DeliveryService({
      repository: {
        async findByOrder() {
          return existing === null
            ? null
            : { id: 'd-follower', orderId: 'follower', courierId: null, ...existing };
        },
        async create(data: { payout: number }) {
          created.push(data);
          return { id: 'd-follower', orderId: 'follower', courierId: null, ...data };
        },
        async setPayout(_id: string, payout: number) {
          setPayouts.push(payout);
        },
        async findById() {
          return { id: 'd-follower', payout: setPayouts.at(-1) ?? 0 };
        },
      },
      orders: {
        async get(id: string) {
          return orders.find((each) => each.id === id);
        },
        async group() {
          return orders;
        },
        totalsOf: (order: { deliveryFee: number }) => ({
          deliveryFee: money(order.deliveryFee, 'UZS'),
        }),
      },
      // The courier earns the fee as is, so the test reads the fee it was paid from.
      pricing: { payoutFor: (fee: { amount: number }) => fee },
      lock: {},
      logger: silentLogger,
      events: { async publish() {} },
    } as never);
    return { svc, created, setPayouts };
  }

  it('is nothing while it rides along: the leader’s trip is paid once, on the leader', async () => {
    const { svc, created } = service(ORDER_STATUS.SEARCHING_COURIER);
    await runWithContext(platform(), () => svc.createForOrder('follower'));
    expect(created[0]?.payout).toBe(0);
  });

  it('is the leader’s trip’s, when it goes alone from the start', async () => {
    for (const status of [ORDER_STATUS.IN_DELIVERY, ORDER_STATUS.CANCELLED]) {
      const { svc, created } = service(status);
      await runWithContext(platform(), () => svc.createForOrder('follower'));
      expect(created[0]?.payout).toBe(20_000);
    }
  });

  it('is set again when the leader dies after the follower’s trip was opened for nothing', async () => {
    const { svc, setPayouts } = service(ORDER_STATUS.CANCELLED, { payout: 0 });
    const alone = await runWithContext(platform(), () => svc.openAlone('follower'));
    expect(setPayouts).toEqual([20_000]);
    expect(alone.payout).toBe(20_000);
  });

  it('is left alone when the trip already pays', async () => {
    const { svc, setPayouts } = service(ORDER_STATUS.CANCELLED, { payout: 15_000 });
    await runWithContext(platform(), () => svc.openAlone('follower'));
    expect(setPayouts).toEqual([]);
  });
});
