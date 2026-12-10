/**
 * A new order waits for the desk to confirm it with the stall, so it has to land on the desk's board
 * the moment it is placed, not at the next poll. The stall's vendor is not told: they do not work in
 * the system, and nothing is queued for anyone on a new order.
 */
import { WS_EVENT } from '@bazar/types';
import { describe, expect, it } from 'vitest';
import { InProcessEventBus, createEvent } from '../../src/events/event-bus.js';
import { registerOrderNotificationHandlers } from '../../src/events/handlers/order-notifications.handler.js';
import { registerOrderRealtimeHandlers } from '../../src/events/handlers/order-realtime.handler.js';
import { runWithContext } from '../../src/common/tenant/tenant-context.js';
import { systemContext } from '../../src/common/types/request-context.js';
import { ORDER_EVENT } from '../../src/modules/orders/domain/order.events.js';

function setup() {
  const logger = { error() {}, warn() {}, info() {}, debug() {} };
  const events = new InProcessEventBus(logger as never);
  const emitted: { room: string; event: string; data: Record<string, unknown> }[] = [];
  const jobs: unknown[] = [];
  registerOrderRealtimeHandlers(events, {
    async emit(room: string, event: string, data: Record<string, unknown>) {
      emitted.push({ room, event, data });
    },
    async emitToRooms(rooms: readonly string[], event: string, data: Record<string, unknown>) {
      for (const room of rooms) emitted.push({ room, event, data });
    },
  } as never);
  registerOrderNotificationHandlers(
    events,
    {
      async enqueue(_queue: string, _name: string, payload: unknown) {
        jobs.push(payload);
      },
    } as never,
    { orders: {}, notifications: {} } as never,
  );
  const place = () =>
    runWithContext(systemContext('t1', 'r1', 'ru'), () =>
      events.publish(
        createEvent(ORDER_EVENT.CREATED, {
          orderId: 'o1',
          number: 'BZ-260930-ABC',
          customerId: 'c1',
          storeId: 'st1',
          cityId: 'city-urgench',
          total: 43_107_00,
          currency: 'UZS',
          paymentMethod: 'CASH',
          itemCount: 3,
        } as never),
      ),
    );
  return { emitted, jobs, place };
}

describe('a new order', () => {
  it('lands on the city’s desk board at once, as a PENDING order with no previous status', async () => {
    const { emitted, place } = setup();
    await place();
    expect(emitted).toEqual([
      {
        room: 'operator:city-urgench',
        event: WS_EVENT.OPERATOR_ORDER_UPSERT,
        data: expect.objectContaining({
          orderId: 'o1',
          number: 'BZ-260930-ABC',
          status: 'PENDING',
          previousStatus: null,
          cityId: 'city-urgench',
        }),
      },
    ]);
  });

  it('is told to nobody in the store room, and queues no notification for the stall', async () => {
    const { emitted, jobs, place } = setup();
    await place();
    expect(emitted.some((row) => row.room.startsWith('store:'))).toBe(false);
    expect(jobs).toEqual([]);
  });
});
