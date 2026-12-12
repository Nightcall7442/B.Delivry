/**
 * A coupon is redeemed when the order is placed. An order that never reaches the door — cancelled,
 * or failed on the way — gives it back; an order on its way or delivered keeps it.
 */
import { describe, expect, it } from 'vitest';
import { InProcessEventBus, createEvent } from '../../src/events/event-bus.js';
import { registerCouponReleaseHandlers } from '../../src/events/handlers/coupon-release.handler.js';
import { ORDER_EVENT } from '../../src/modules/orders/domain/order.events.js';
import { currentTenantId, runWithContext } from '../../src/common/tenant/tenant-context.js';
import { systemContext } from '../../src/common/types/request-context.js';
import { silentLogger } from '../support/index.js';

const ref = { orderId: 'o1', number: 'B-1', customerId: 'c1', storeId: 's1', cityId: 'x' };

function setup() {
  const events = new InProcessEventBus(silentLogger);
  const released: [string, string][] = [];
  registerCouponReleaseHandlers(events, {
    promotions: {
      async release(orderId: string) {
        released.push([currentTenantId(), orderId]);
      },
    },
  });
  const moved = (from: string, to: string) =>
    runWithContext(systemContext('t1', 'r', 'ru'), () =>
      events.publish(
        createEvent(ORDER_EVENT.STATUS_CHANGED, {
          ...ref,
          from,
          to,
          actorId: null,
          comment: null,
        } as never),
      ),
    );
  return { released, moved };
}

describe('giving the coupon back', () => {
  it('happens when the order is cancelled or fails, in the order’s tenant', async () => {
    const { released, moved } = setup();
    await moved('PENDING', 'CANCELLED');
    await moved('IN_DELIVERY', 'FAILED');
    expect(released).toEqual([
      ['t1', 'o1'],
      ['t1', 'o1'],
    ]);
  });

  it('does not happen while the order is on its way, nor once it is delivered', async () => {
    const { released, moved } = setup();
    await moved('PENDING', 'CONFIRMED');
    await moved('PICKED_UP', 'IN_DELIVERY');
    await moved('COURIER_ARRIVED', 'DELIVERED');
    await moved('DELIVERED', 'REFUNDED');
    expect(released).toEqual([]);
  });
});
