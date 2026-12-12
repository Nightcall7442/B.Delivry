/**
 * What the sockets tell the courier and the desk about a trip: an offer card with the time left as
 * the server counts it (a phone's clock may be minutes off), a substitution answer for the courier
 * carrying the order now (the one who asked may have been taken off it), and the city's desk the
 * moment an automatic search gives up.
 */
import { WS_EVENT } from '@bazar/types';
import { describe, expect, it } from 'vitest';
import { runWithContext } from '../../src/common/tenant/tenant-context.js';
import { InProcessEventBus, createEvent } from '../../src/events/event-bus.js';
import { registerOrderRealtimeHandlers } from '../../src/events/handlers/order-realtime.handler.js';
import { DELIVERY_EVENT } from '../../src/modules/delivery/domain/delivery.events.js';
import { ORDER_EVENT } from '../../src/modules/orders/domain/order.events.js';
import { platform, silentLogger } from '../support/index.js';

function setup() {
  const events = new InProcessEventBus(silentLogger);
  const emitted: { room: string; event: string; data: Record<string, unknown> }[] = [];
  registerOrderRealtimeHandlers(events, {
    async emit(room: string, event: string, data: Record<string, unknown>) {
      emitted.push({ room, event, data });
    },
    async emitToRooms(rooms: readonly string[], event: string, data: Record<string, unknown>) {
      for (const room of rooms) emitted.push({ room, event, data });
    },
  } as never);
  const publish = (event: Parameters<InProcessEventBus['publish']>[0]) =>
    runWithContext(platform(), () => events.publish(event));
  return { emitted, publish };
}

/** Built outside a request: the tenant is named. */
const T1 = { tenantId: 't1' };

const ref = {
  orderId: 'o1',
  number: 'BZ-1',
  customerId: 'cust-1',
  storeId: 'st1',
  cityId: 'urgench',
};

describe('the offer card', () => {
  it('carries the time left by the server’s clock along with the deadline', async () => {
    const { emitted, publish } = setup();
    const expiresAt = new Date(Date.now() + 25_000).toISOString();
    await publish(
      createEvent(
        DELIVERY_EVENT.OFFER_SENT,
        {
          deliveryId: 'd1',
          orderId: 'o1',
          customerId: 'cust-1',
          courierId: 'courier-1',
          expiresAt,
          orderNumber: 'BZ-1',
          storeName: 'Стол',
          pickupAddress: 'Т-1',
          dropoffAddress: 'ул. Навои, 1',
          distanceMeters: 1800,
          payout: 12_000,
          currency: 'UZS',
          itemCount: 3,
          weightGrams: 2500,
        },
        T1,
      ),
    );
    const card = emitted.find((row) => row.event === WS_EVENT.DELIVERY_OFFER);
    expect(card?.room).toBe('courier:courier-1');
    expect(card?.data).toMatchObject({ expiresAt, payout: { amount: 12_000, currency: 'UZS' } });
    expect(card?.data['customerId']).toBeUndefined();
    const msLeft = card?.data['msLeft'] as number;
    expect(msLeft).toBeGreaterThan(24_000);
    expect(msLeft).toBeLessThanOrEqual(25_000);
  });
});

describe('a substitution answer', () => {
  const answered = (currentCourierId: string | null) =>
    createEvent(
      ORDER_EVENT.SUBSTITUTION_ANSWERED,
      {
        ...ref,
        askId: 'a1',
        orderItemId: 'i1',
        courierId: 'courier-1',
        currentCourierId,
        fallback: 'REMOVE',
        answer: 'REPLACE',
        answeredBy: 'customer',
        answeredAt: new Date().toISOString(),
        dueAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
      },
      T1,
    );

  it('goes to the courier carrying the order now, not to the one who asked', async () => {
    const { emitted, publish } = setup();
    await publish(answered('courier-2'));
    expect(emitted.map((row) => row.room)).toEqual([
      'order:o1',
      'customer:cust-1',
      'courier:courier-2',
    ]);
  });

  it('goes to no courier while nobody carries the order', async () => {
    const { emitted, publish } = setup();
    await publish(answered(null));
    expect(emitted.map((row) => row.room)).toEqual(['order:o1', 'customer:cust-1']);
  });
});

describe('a search that found nobody', () => {
  it('is on the city’s desk at once, to assign by hand', async () => {
    const { emitted, publish } = setup();
    await publish(
      createEvent(
        DELIVERY_EVENT.SEARCH_EXHAUSTED,
        {
          deliveryId: 'd1',
          orderId: 'o1',
          customerId: 'cust-1',
          number: 'BZ-1',
          cityId: 'urgench',
          attempts: 20,
          lastRadiusMeters: 10_000,
        },
        T1,
      ),
    );
    expect(emitted).toEqual([
      {
        room: 'operator:urgench',
        event: WS_EVENT.OPERATOR_ATTENTION,
        data: { kind: 'courier.not_found', orderId: 'o1', number: 'BZ-1', cityId: 'urgench' },
      },
    ]);
  });
});
