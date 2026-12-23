/**
 * The handlers that keep an order's money in step with its payments. A tip names its order, and its
 * capture marked the order itself paid; a refund of a tip marked the order refunded. Money landing
 * after the order was called off stayed taken. A BALANCE order's pickup charge went through a
 * check a job always fails, and the error was swallowed: nobody was charged, nobody was told.
 *
 * Real handlers on a bus that runs them in order; the services are fakes.
 */
import { PAYMENT_METHOD } from '@bazar/constants';
import { describe, expect, it } from 'vitest';
import { requireContext } from '../../src/common/tenant/tenant-context.js';
import type { EventBus, EventHandler } from '../../src/events/event-bus.js';
import type { EventName } from '../../src/events/event-types.js';
import { registerCustomerPerksHandlers } from '../../src/events/handlers/customer-perks.handler.js';
import { registerOrderGuaranteeHandlers } from '../../src/events/handlers/order-guarantee.handler.js';
import { registerOrderPaymentHandlers } from '../../src/events/handlers/order-payment.handler.js';
import { ORDER_EVENT } from '../../src/modules/orders/domain/order.events.js';
import { PAYMENT_EVENT } from '../../src/modules/payments/domain/payment.events.js';

const TENANT = 't1';

function bus() {
  const handlers = new Map<string, EventHandler<EventName>[]>();
  const events: EventBus = {
    on(name, handler) {
      handlers.set(name, [...(handlers.get(name) ?? []), handler as EventHandler<EventName>]);
    },
    async publish(event) {
      for (const handler of handlers.get(event.name) ?? []) await handler(event as never);
    },
  };
  return events;
}

const paymentEvent = (
  name: string,
  purpose: 'ORDER' | 'TIP' | 'PLUS',
  extra: Record<string, unknown> = {},
) =>
  ({
    id: `e-${name}-${purpose}`,
    name,
    tenantId: TENANT,
    at: new Date(),
    payload: {
      paymentId: 'pay-1',
      orderId: purpose === 'PLUS' ? null : 'o1',
      purpose,
      subject: purpose === 'TIP' ? 'tip:o1:200000' : 'o1',
      customerId: 'cust-1',
      amount: 200_000,
      currency: 'UZS',
      method: 'ONLINE',
      provider: 'payme',
      externalId: 'tx-1',
      capturedAt: new Date().toISOString(),
      ...extra,
    },
  }) as never;

// ---------------------------------------------------------------- the order follows its own money

describe('the order’s payment status', () => {
  function sync() {
    const events = bus();
    const marked: string[] = [];
    registerOrderPaymentHandlers(events, {
      orders: {
        async setPaymentStatus(orderId: string, status: string) {
          marked.push(`${orderId}:${status}`);
        },
      },
      payments: {},
    } as never);
    return { events, marked };
  }

  it('follows the order’s own payment', async () => {
    const { events, marked } = sync();
    await events.publish(paymentEvent(PAYMENT_EVENT.CAPTURED, 'ORDER'));
    await events.publish(paymentEvent(PAYMENT_EVENT.REFUNDED, 'ORDER', { full: false }));
    expect(marked).toEqual(['o1:CAPTURED', 'o1:PARTIALLY_REFUNDED']);
  });

  it('never follows a tip, although the tip names the order', async () => {
    const { events, marked } = sync();
    for (const name of [
      PAYMENT_EVENT.AUTHORIZED,
      PAYMENT_EVENT.CAPTURED,
      PAYMENT_EVENT.FAILED,
      PAYMENT_EVENT.CANCELLED,
    ]) {
      await events.publish(paymentEvent(name, 'TIP'));
    }
    await events.publish(paymentEvent(PAYMENT_EVENT.REFUNDED, 'TIP', { full: true }));
    expect(marked).toEqual([]);
  });
});

// ---------------------------------------------------------------- money after the order is over

describe('money that lands after the order was called off', () => {
  function guarantee(status: string) {
    const events = bus();
    const calls: string[] = [];
    registerOrderGuaranteeHandlers(events, {
      orders: {
        async get(orderId: string) {
          // Asked as the platform: a callback's capture has no user to read the order as.
          expect(requireContext().system).toBe(true);
          return { id: orderId, status };
        },
      },
      payments: {
        async refundRemainder(orderId: string, reason: string) {
          calls.push(`${orderId}:${reason}`);
          return null;
        },
        async refundOverpayment(orderId: string) {
          calls.push(`${orderId}:overpayment`);
          return null;
        },
      },
      queue: { async enqueue() {} },
    } as never);
    return { events, calls };
  }

  it.each(['CANCELLED', 'FAILED'])('goes back to the balance when the order is %s', async (to) => {
    const { events, calls } = guarantee(to);
    await events.publish(paymentEvent(PAYMENT_EVENT.CAPTURED, 'ORDER'));
    expect(calls).toEqual([`o1:paid after the order was ${to.toLowerCase()}`]);
  });

  it('stays taken up to the bill for an order that is going ahead, and for a tip', async () => {
    const live = guarantee('IN_DELIVERY');
    await live.events.publish(paymentEvent(PAYMENT_EVENT.CAPTURED, 'ORDER'));
    expect(live.calls).toEqual(['o1:overpayment']);

    const tip = guarantee('CANCELLED');
    await tip.events.publish(paymentEvent(PAYMENT_EVENT.CAPTURED, 'TIP'));
    await tip.events.publish(paymentEvent(PAYMENT_EVENT.CAPTURED, 'PLUS'));
    expect(tip.calls).toEqual([]);
  });
});

// ---------------------------------------------------------------- a BALANCE order at pickup

describe('a BALANCE order picked up from the stall', () => {
  function perks(paymentMethod: string, outcome: 'CAPTURED' | 'FAILED' | null | Error) {
    const events = bus();
    const charged: string[] = [];
    const jobs: Record<string, unknown>[] = [];
    registerCustomerPerksHandlers(events, {
      customers: {},
      couriers: {},
      stores: {},
      orders: {
        async get(orderId: string) {
          return { id: orderId, number: 'BZ-1', customerId: 'cust-1', paymentMethod };
        },
      },
      payments: {
        async chargeOrderFromWallet(orderId: string) {
          expect(requireContext().system).toBe(true);
          charged.push(orderId);
          if (outcome instanceof Error) throw outcome;
          return outcome === null ? null : { id: 'pay-1', status: outcome };
        },
      },
      queue: {
        async enqueue(_queue: string, _job: string, payload: Record<string, unknown>) {
          jobs.push(payload);
        },
      },
    } as never);
    const pickedUp = () =>
      events.publish({
        id: 'e1',
        name: ORDER_EVENT.STATUS_CHANGED,
        tenantId: TENANT,
        at: new Date(),
        payload: { orderId: 'o1', to: 'PICKED_UP' },
      } as never);
    return { pickedUp, charged, jobs };
  }

  it('is charged from the wallet, and nobody is bothered when it is covered', async () => {
    const w = perks(PAYMENT_METHOD.BALANCE, 'CAPTURED');
    await w.pickedUp();
    expect(w.charged).toEqual(['o1']);
    expect(w.jobs).toEqual([]);
  });

  it('tells the customer, once, when the wallet came up short', async () => {
    const w = perks(PAYMENT_METHOD.BALANCE, 'FAILED');
    await w.pickedUp();
    expect(w.jobs).toEqual([
      expect.objectContaining({
        template: 'payment.failed',
        userId: 'cust-1',
        params: { orderNumber: 'BZ-1' },
        deepLink: '/orders/o1',
        idempotencyKey: 'notify:balance-short:o1',
      }),
    ]);
  });

  it('does not swallow a fault: the bus hears of it', async () => {
    const w = perks(PAYMENT_METHOD.BALANCE, new Error('ledger down'));
    await expect(w.pickedUp()).rejects.toThrow('ledger down');
    expect(w.jobs).toEqual([]);
  });

  it('leaves every other way to pay alone', async () => {
    for (const method of [PAYMENT_METHOD.ONLINE, PAYMENT_METHOD.CASH, PAYMENT_METHOD.INVOICE]) {
      const w = perks(method, 'CAPTURED');
      await w.pickedUp();
      expect(w.charged).toEqual([]);
    }
  });
});
