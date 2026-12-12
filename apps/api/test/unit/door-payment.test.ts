/**
 * What the courier collects at the door becomes the order's payment: cash as a captured cash
 * payment and a debt on the courier's wallet; the courier's terminal as a captured card payment and
 * no debt (the acquirer pays the platform). An online order the customer never paid is paid in cash
 * at the door, and the online charge left open for it is cancelled, so the order is paid once.
 *
 * The real handler and payments service; the repository, Prisma, the order and the gateway are fakes.
 */
import { PAYMENT_METHOD, type DueAtDoor } from '@bazar/constants';
import { money } from '@bazar/payments';
import { describe, expect, it } from 'vitest';
import { toDeliveryDto } from '../../src/common/dto/index.js';
import { ForbiddenError } from '../../src/common/errors/index.js';
import { runWithContext } from '../../src/common/tenant/tenant-context.js';
import { InProcessEventBus, createEvent } from '../../src/events/event-bus.js';
import { registerOrderPaymentHandlers } from '../../src/events/handlers/order-payment.handler.js';
import { DELIVERY_EVENT } from '../../src/modules/delivery/domain/delivery.events.js';
import { PaymentsService } from '../../src/modules/payments/service/payments.service.js';
import { contextAs, platform, silentLogger } from '../support/index.js';

const TOTAL = 50_000;

type Row = {
  id: string;
  orderId: string | null;
  subject: string;
  customerId: string;
  method: string;
  provider: string;
  status: string;
  amount: number;
  currency: string;
  externalId: string | null;
  failureReason: string | null;
  purpose: string;
};

/** `afterRead`: what happens elsewhere between the read of the charges and the write. */
function world(paymentMethod: string, open: Partial<Row>[] = [], afterRead = (_rows: Row[]) => {}) {
  const order = {
    id: 'o1',
    number: 'BZ-1',
    customerId: 'cust-1',
    status: 'COURIER_ARRIVED',
    paymentMethod,
    paymentStatus: 'PENDING',
    currency: 'UZS',
    total: TOTAL,
  };
  let seq = 0;
  const row = (data: Partial<Row>): Row => ({
    id: `pay-${++seq}`,
    orderId: 'o1',
    subject: 'o1',
    customerId: 'cust-1',
    method: PAYMENT_METHOD.ONLINE,
    provider: 'payme',
    status: 'PENDING',
    amount: TOTAL,
    currency: 'UZS',
    externalId: null,
    failureReason: null,
    purpose: 'ORDER',
    ...data,
  });
  const payments: Row[] = open.map(row);
  const ledger: { userId: string; type: string; amount: number }[] = [];
  const published: string[] = [];
  const gateway: string[] = [];

  const repository = {
    async create(data: Partial<Row>) {
      const created = row(data);
      payments.push(created);
      return created;
    },
    async findById(id: string) {
      return payments.find((payment) => payment.id === id) ?? null;
    },
    async findBySubject(subject: string) {
      // Copies: what the caller read, which the guarded write below must not trust.
      const read = payments.filter((payment) => payment.subject === subject).map((p) => ({ ...p }));
      afterRead(payments);
      return read;
    },
    async cancelIfOpen(id: string, reason: string) {
      const found = payments.find((payment) => payment.id === id)!;
      if (found.status !== 'PENDING' && found.status !== 'AUTHORIZED') return null;
      Object.assign(found, { status: 'CANCELLED', failureReason: reason });
      return found;
    },
    async updateStatus(id: string, status: string, extra: Record<string, unknown> = {}) {
      const found = payments.find((payment) => payment.id === id)!;
      Object.assign(found, extra, { status });
      return found;
    },
    async appendWalletEntry(entry: { userId: string; type: string; amount: { amount: number } }) {
      ledger.push({ userId: entry.userId, type: entry.type, amount: entry.amount.amount });
    },
  };
  const orders = {
    async get() {
      return order;
    },
    totalsOf: () => ({ total: money(order.total, 'UZS') }),
    async setPaymentStatus(_id: string, status: string) {
      order.paymentStatus = status;
    },
  };
  const gatewayProvider = {
    id: 'payme',
    async cancel(externalId: string) {
      gateway.push(`cancel:${externalId}`);
      return { status: 'CANCELLED', externalId };
    },
    async capture(externalId: string) {
      gateway.push(`capture:${externalId}`);
      return { status: 'CAPTURED', externalId };
    },
  };

  const events = new InProcessEventBus(silentLogger);
  const bus = {
    async publish(event: Parameters<InProcessEventBus['publish']>[0]) {
      published.push(event.name);
      await events.publish(event);
    },
  };
  const payments_ = new PaymentsService({
    logger: silentLogger,
    events: bus,
    prisma: {
      async $transaction<T>(fn: (tx: unknown) => Promise<T>) {
        return fn({});
      },
    },
    repository,
    orders,
    providers: new Map([['payme', gatewayProvider]]),
    defaultProvider: 'payme',
  } as never);
  registerOrderPaymentHandlers(events, { orders: orders as never, payments: payments_ });

  const deliver = (collected: DueAtDoor | null) =>
    runWithContext(platform(), () =>
      events.publish(
        createEvent(DELIVERY_EVENT.DELIVERED, {
          deliveryId: 'd1',
          orderId: 'o1',
          customerId: 'cust-1',
          courierId: 'courier-1',
          payout: 12_000,
          cashCollected: collected?.method === PAYMENT_METHOD.CASH ? collected.amount : 0,
          collected,
          orderTotal: TOTAL,
          courierUserId: 'user-courier-1',
        }),
      ),
    );
  return { order, payments, ledger, published, gateway, deliver, service: payments_ };
}

describe('the money collected at the door', () => {
  it('cash: a captured cash payment, and the cash on the courier as a debt', async () => {
    const w = world(PAYMENT_METHOD.CASH);
    await w.deliver({ amount: TOTAL, method: PAYMENT_METHOD.CASH });
    expect(w.payments).toEqual([
      expect.objectContaining({ method: 'CASH', provider: 'cash', status: 'CAPTURED' }),
    ]);
    expect(w.ledger).toEqual([
      { userId: 'user-courier-1', type: 'CASH_COLLECTED', amount: -TOTAL },
    ]);
    expect(w.order.paymentStatus).toBe('CAPTURED');
    expect(w.gateway).toEqual([]);
  });

  it('the terminal: a captured card payment, no gateway asked and no debt on the courier', async () => {
    const w = world(PAYMENT_METHOD.CARD);
    await w.deliver({ amount: TOTAL, method: PAYMENT_METHOD.CARD });
    expect(w.payments).toEqual([
      expect.objectContaining({ method: 'CARD', provider: 'terminal', status: 'CAPTURED' }),
    ]);
    expect(w.ledger).toEqual([]);
    expect(w.order.paymentStatus).toBe('CAPTURED');
    expect(w.gateway).toEqual([]);
  });

  it('an online order paid in cash: the open online charge is cancelled, then the cash booked', async () => {
    const w = world(PAYMENT_METHOD.ONLINE, [{ status: 'AUTHORIZED', externalId: 'ext-1' }]);
    await w.deliver({ amount: TOTAL, method: PAYMENT_METHOD.CASH });
    expect(w.payments).toEqual([
      expect.objectContaining({ method: 'ONLINE', status: 'CANCELLED' }),
      expect.objectContaining({ method: 'CASH', status: 'CAPTURED' }),
    ]);
    // The gateway hears the charge is off; nothing is captured through it.
    expect(w.gateway).toEqual(['cancel:ext-1']);
    expect(w.published).toEqual(['payment.cancelled', 'payment.created', 'payment.captured']);
    expect(w.ledger).toEqual([
      { userId: 'user-courier-1', type: 'CASH_COLLECTED', amount: -TOTAL },
    ]);
    expect(w.order.paymentStatus).toBe('CAPTURED');
  });

  it('books nothing when nothing was due at the door', async () => {
    const w = world(PAYMENT_METHOD.ONLINE, [{ status: 'CAPTURED' }]);
    await w.deliver(null);
    expect(w.published).toEqual([]);
    expect(w.payments).toEqual([expect.objectContaining({ status: 'CAPTURED' })]);
  });
});

describe('cancelling the open charges of an order paid at the door', () => {
  it('keeps the method that was paid with, and a charge that is over', async () => {
    const w = world(PAYMENT_METHOD.CASH, [
      { method: 'CASH', provider: 'cash' },
      { status: 'FAILED' },
    ]);
    const cancelled = await runWithContext(platform(), () =>
      w.service.cancelOpenCharges('o1', PAYMENT_METHOD.CASH, 'Paid at the door'),
    );
    expect(cancelled).toBe(0);
    expect(w.payments.map((payment) => payment.status)).toEqual(['PENDING', 'FAILED']);
  });

  it('never overwrites a capture that landed after the charges were read', async () => {
    // The customer's online payment goes through just after the charges were read.
    const w = world(PAYMENT_METHOD.ONLINE, [{ status: 'PENDING', externalId: 'ext-1' }], (rows) => {
      rows[0]!.status = 'CAPTURED';
    });
    const cancelled = await runWithContext(platform(), () =>
      w.service.cancelOpenCharges('o1', PAYMENT_METHOD.CASH, 'Paid at the door'),
    );
    expect(cancelled).toBe(0);
    expect(w.payments[0]!.status).toBe('CAPTURED');
    expect(w.published).toEqual([]);
  });

  it('is the platform’s or the desk’s, never the customer’s', async () => {
    const w = world(PAYMENT_METHOD.ONLINE, [{ status: 'PENDING' }]);
    await expect(
      runWithContext(contextAs(['CUSTOMER'], { customerId: 'cust-1' }), () =>
        w.service.cancelOpenCharges('o1', PAYMENT_METHOD.CASH, 'x'),
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(w.payments[0]!.status).toBe('PENDING');
  });
});

describe('the trip card in the courier app', () => {
  const trip = (order: Record<string, unknown>) =>
    runWithContext(platform(), () =>
      toDeliveryDto({
        id: 'd1',
        tenantId: 't1',
        orderId: 'o1',
        createdAt: new Date(),
        updatedAt: new Date(),
        courierId: 'courier-1',
        status: 'PICKED_UP',
        pickupLat: null,
        pickupLng: null,
        dropoffLat: null,
        dropoffLng: null,
        payout: 12_000,
        currency: 'UZS',
        assignedAt: null,
        pickedUpAt: null,
        deliveredAt: null,
        etaAt: null,
        order: { number: 'BZ-1', store: { name: { ru: 'Стол' } }, ...order },
      } as never),
    );

  it('says what to collect at the door, and how, by the rule the server books', () => {
    expect(
      trip({ paymentMethod: 'CARD', paymentStatus: 'PENDING', total: TOTAL, currency: 'UZS' })
        .dueAtDoor,
    ).toEqual({ amount: { amount: TOTAL, currency: 'UZS' }, method: 'CARD' });
    expect(
      trip({ paymentMethod: 'ONLINE', paymentStatus: 'AUTHORIZED', total: TOTAL, currency: 'UZS' })
        .dueAtDoor,
    ).toEqual({ amount: { amount: TOTAL, currency: 'UZS' }, method: 'CASH' });
    expect(
      trip({ paymentMethod: 'ONLINE', paymentStatus: 'CAPTURED', total: TOTAL, currency: 'UZS' })
        .dueAtDoor,
    ).toBeNull();
  });

  it('says nothing when the trip was read without its order’s money', () => {
    expect(trip({}).dueAtDoor).toBeNull();
  });
});
